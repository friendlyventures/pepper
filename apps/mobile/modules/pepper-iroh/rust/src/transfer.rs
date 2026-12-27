//! Keep cancellation and progress off the serialized device I/O lane.
use super::{BAD_INPUT, DeviceSessions, Result, Transfer, UNREACHABLE};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::{
    EndpointId,
    endpoint::{Connection, WeakConnectionHandle},
};
use ring::digest;
use serde_json::Value;
use std::{
    collections::{BTreeMap, btree_map::Entry},
    ffi::CString,
    sync::{Arc, Mutex as StdMutex},
};
use tokio::sync::Notify;

// This lock protects only counters and state, never I/O. No attachment
// data or credentials are retained by this table.
static TRANSFERS: StdMutex<BTreeMap<u64, Live>> = StdMutex::new(BTreeMap::new());

#[derive(PartialEq, Eq)]
enum Gate {
    Pending,
    Open,
    Probing,
    CancelPending,
    Cancelled,
    Committed,
}

struct Live {
    progress: f64,
    connection: Option<WeakConnectionHandle>,
    gate: Gate,
    abort: Arc<Notify>,
}

pub(super) struct Attempt {
    token: u64,
    abort: Arc<Notify>,
}

fn live() -> std::sync::MutexGuard<'static, BTreeMap<u64, Live>> {
    TRANSFERS.lock().unwrap_or_else(|e| e.into_inner())
}

/// -1 means queued or inactive, 0 connecting, -2 transferring without a
/// measurement. Even at 1 the node must confirm storage before "Sent".
pub fn transfer_progress(token: u64) -> f64 {
    live().get(&token).map_or(-1.0, |a| a.progress)
}

/// Selected path RTT in microseconds: positive for direct, negative for relay,
/// zero when unavailable. Sample on demand, even when byte progress is stalled.
pub fn transfer_route(token: u64) -> f64 {
    let handle = live().get(&token).and_then(|a| a.connection.clone());
    let Some(conn) = handle.and_then(|h| h.upgrade()) else {
        return 0.0;
    };
    if conn.close_reason().is_some() {
        return 0.0;
    }
    let paths = conn.paths();
    let Some(path) = paths.iter().find(|p| p.is_selected()) else {
        return 0.0;
    };
    let micros = path.rtt().as_micros().max(1) as f64;
    if path.is_ip() {
        micros
    } else if path.is_relay() {
        -micros
    } else {
        0.0
    }
}

/// Only true if neither the reference nor the bytes can be accepted.
/// A reference already at the node may still succeed, so suppress fallback
/// on a miss but wait for the original result before removing the message.
pub fn cancel_transfer(token: u64) -> bool {
    let mut attempts = live();
    let Some(a) = attempts.get_mut(&token) else {
        return false;
    };
    match a.gate {
        Gate::Open => {
            a.gate = Gate::Cancelled;
            a.abort.notify_one();
            true
        }
        Gate::Pending | Gate::Probing => {
            // The caller can race JSON parsing, before the direction is
            // known. Only an upload will observe this deferred request.
            a.gate = Gate::CancelPending;
            false
        }
        Gate::Cancelled => true,
        _ => false,
    }
}

impl Attempt {
    pub(super) fn begin(token: u64) -> Result<Self> {
        if token == 0 || token >= (1 << 53) {
            return Err(BAD_INPUT);
        }
        let mut attempts = live();
        let Entry::Vacant(slot) = attempts.entry(token) else {
            return Err(BAD_INPUT);
        };
        let abort = Arc::new(Notify::new());
        slot.insert(Live {
            progress: -1.0,
            connection: None,
            gate: Gate::Pending,
            abort: abort.clone(),
        });
        Ok(Self { token, abort })
    }

    pub(super) fn connected(&self, conn: &Connection) {
        live().get_mut(&self.token).unwrap().connection = Some(conn.weak_handle());
    }

    pub(super) fn report(&self, fraction: f64) {
        live().get_mut(&self.token).unwrap().progress = fraction;
    }

    fn commit(&self, gate: Gate) -> bool {
        let mut attempts = live();
        let a = attempts.get_mut(&self.token).unwrap();
        if a.gate != Gate::Open {
            return false;
        }
        a.gate = gate;
        true
    }

    fn allow_upload(&self) -> bool {
        let mut attempts = live();
        let a = attempts.get_mut(&self.token).unwrap();
        match a.gate {
            Gate::Pending | Gate::Probing => {
                a.gate = Gate::Open;
                true
            }
            Gate::CancelPending => {
                a.gate = Gate::Cancelled;
                false
            }
            _ => false,
        }
    }

    pub(super) fn complete(self, result: Result<CString>) -> Result<CString> {
        // Settle cancellation under the same lock as FIN, even if the
        // cancellation raced a timeout or an ordinary transport error.
        let mut attempts = live();
        let a = attempts.get_mut(&self.token).unwrap();
        let cancelled = a.gate == Gate::Cancelled;
        a.gate = Gate::Committed;
        if cancelled {
            Ok(c"{\"status\":499,\"body\":{\"cancelled\":true}}".to_owned())
        } else {
            result
        }
    }

    pub(super) async fn upload(
        &self,
        device: &DeviceSessions,
        id: EndpointId,
        frame: Value,
        original: &[u8],
    ) -> Result<Vec<u8>> {
        if !self.allow_upload() {
            return Err(UNREACHABLE);
        }
        // A chunk or a commit with a staged upload ID has no inline image to
        // replace. Send once and keep the normal cancellation/commit gate.
        let body = &frame["body"];
        let staged = body["largeFile"]["action"] == "put" || body["image"]["uploadId"].is_string();
        let reference = if staged {
            None
        } else {
            Some(reference_request(frame)?)
        };
        let send = async {
            let mut lane = device.upload_lane().await;
            let client = lane.client();
            self.report(0.0);
            // The probe is itself a submission. A hit is already the final
            // answer, and only explicit rejection permits sending the bytes.
            if let Some(reference) = reference {
                let probe = Transfer::Upload {
                    report: &|_| {},
                    commit: &|| self.commit(Gate::Probing),
                };
                let reply = client
                    .exchange_with_progress(id, &reference, Some(probe), &|c| self.connected(c))
                    .await
                    .map_err(|_| UNREACHABLE)?;
                if !requires_upload(&reply) {
                    return Ok(reply);
                }
                if !self.allow_upload() {
                    return Err(UNREACHABLE);
                }
            }
            let upload = Transfer::Upload {
                report: &|n| self.report(n.unwrap_or(-2.0)),
                commit: &|| self.commit(Gate::Committed),
            };
            client
                .exchange_with_progress(id, original, Some(upload), &|c| self.connected(c))
                .await
                .map_err(|_| UNREACHABLE)
        };
        tokio::select! {
            biased;
            _ = self.abort.notified() => Err(UNREACHABLE),
            result = send => result,
        }
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        live().remove(&self.token);
    }
}

fn reference_request(mut frame: Value) -> Result<Vec<u8>> {
    let image = frame["body"]["image"].as_object_mut().ok_or(BAD_INPUT)?;
    let Some(Value::String(encoded)) = image.remove("jpeg") else {
        return Err(BAD_INPUT);
    };
    let bytes = STANDARD.decode(encoded).map_err(|_| BAD_INPUT)?;
    let hash = digest::digest(&digest::SHA256, &bytes);
    let hex = data_encoding::HEXLOWER.encode(hash.as_ref());
    image.insert("sha256".into(), Value::String(hex));
    serde_json::to_vec(&frame).map_err(|_| BAD_INPUT)
}

fn requires_upload(reply: &[u8]) -> bool {
    let Ok(response) = serde_json::from_slice::<Value>(reply) else {
        return false;
    };
    // Older nodes require jpeg and reject a hash-only body at deserialization.
    response["status"] == 428
        || (response["status"] == 400
            && matches!(
                response["body"]["error"].as_str(),
                Some("Invalid message or attachment" | "Invalid group request")
            ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn route_is_scoped_to_the_live_attempt_even_if_the_connection_stays_open() {
        use super::super::{ALPN, pepper_iroh_transfer_route};
        use iroh::{Endpoint, RelayMode, endpoint::presets};

        let endpoint = || {
            Endpoint::builder(presets::Minimal)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .unwrap()
                .relay_mode(RelayMode::Disabled)
        };
        let node = endpoint().alpns(vec![ALPN.to_vec()]).bind().await.unwrap();
        let phone = endpoint().bind().await.unwrap();
        let (_server, client) = tokio::join!(
            async { node.accept().await.unwrap().await.unwrap() },
            phone.connect(node.addr(), ALPN)
        );
        let conn = client.unwrap();
        let attempt = Attempt::begin(704).unwrap();
        assert_eq!(transfer_route(704), 0.0);
        attempt.connected(&conn);
        // Native progress polling also runs on threads outside the Tokio runtime.
        let route = std::thread::spawn(|| pepper_iroh_transfer_route(704))
            .join()
            .unwrap();
        assert!(route >= 1.0);
        drop(attempt);
        assert_eq!(transfer_route(704), 0.0);
        assert!(conn.close_reason().is_none());
    }

    #[test]
    fn only_the_bytes_are_replaced_and_only_a_rejection_allows_fallback() {
        let mut frame = json!({
            "path":"/v1/groups","token":"test", "body": {
                "action":"send","submissionId":"a","body":"caption",
                "image":{"kind":"file","size":3,"name":"a.txt","jpeg":"YWJj"}
            }
        });
        let probe = reference_request(frame.clone()).unwrap();
        let image = frame["body"]["image"].as_object_mut().unwrap();
        image.remove("jpeg");
        image.insert(
            "sha256".into(),
            json!("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
        );
        assert_eq!(serde_json::from_slice::<Value>(&probe).unwrap(), frame);
        assert!(requires_upload(br#"{"status":428}"#));
        assert!(requires_upload(
            br#"{"status":400,"body":{"error":"Invalid group request"}}"#
        ));
        for status in [200, 400, 401, 403, 409, 500] {
            assert!(!requires_upload(
                json!({"status":status}).to_string().as_bytes()
            ));
        }
    }

    #[test]
    fn cancellation_during_reference_submission_stops_only_a_miss() {
        let sent = c"{\"status\":200}".to_owned();
        for hit in [false, true] {
            let attempt = Attempt::begin(700).unwrap();
            assert!(attempt.allow_upload());
            assert!(attempt.commit(Gate::Probing));
            assert!(!cancel_transfer(700));
            if hit {
                assert_eq!(attempt.complete(Ok(sent.clone())).unwrap(), sent);
            } else {
                assert!(!attempt.allow_upload());
                let reply = attempt.complete(Err(UNREACHABLE)).unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(reply.as_bytes()).unwrap()["status"],
                    499
                );
            }
        }
    }

    #[test]
    fn cancellation_and_final_send_are_mutually_exclusive() {
        let attempt = Attempt::begin(701).unwrap();
        assert!(attempt.allow_upload());
        assert!(cancel_transfer(701));
        assert!(!attempt.commit(Gate::Committed));
        drop(attempt);
        let next = Attempt::begin(702).unwrap();
        assert!(next.allow_upload());
        assert!(next.commit(Gate::Committed));
        assert!(!cancel_transfer(702));
        assert!(next.complete(Err(UNREACHABLE)).is_err());
    }

    #[tokio::test]
    async fn cancelling_an_upload_waiting_for_the_client_releases_it_immediately() {
        let attempt = Attempt::begin(703).unwrap();
        let client = DeviceSessions::new(super::super::Relays::default());
        let _busy = client.upload_lane().await;
        let endpoint = iroh::SecretKey::from_bytes(&[1; 32]).public();
        let frame = json!({"body":{"image":{"jpeg":"YWJj"}}});
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                biased;
                attempt.upload(&client, endpoint, frame, b""),
                async { assert!(cancel_transfer(703)); }
            )
        })
        .await
        .unwrap();
        assert!(result.is_err());
        let reply = attempt.complete(Err(UNREACHABLE)).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(reply.as_bytes()).unwrap()["body"]["cancelled"],
            true
        );
    }
}
