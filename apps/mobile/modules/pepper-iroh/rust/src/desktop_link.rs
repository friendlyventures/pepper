//! A short-lived, relay-only endpoint for the phone scanning the desktop QR.
//! Local commands and wire requests are intentionally disjoint protocols.
use super::{ALPN, BAD_INPUT, LINK_TTL as TTL, Result, UNREACHABLE};
use data_encoding::{BASE64URL_NOPAD, HEXLOWER};
use iroh::{Endpoint, EndpointId, RelayMode, endpoint::presets};
use pepper_relays::Relays;
use ring::{
    digest::{SHA256, digest},
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString},
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};

const MAX_FRAME: usize = 512;
const IO_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Deserialize)]
#[serde(tag = "path", content = "body", deny_unknown_fields)]
enum Local {
    #[serde(rename = "/local/link/begin")]
    Begin { platform: String },
    #[serde(rename = "/local/link/poll")]
    Poll { endpoint: String },
    #[serde(rename = "/local/link/cancel")]
    Cancel { endpoint: String },
}

#[derive(Deserialize)]
#[serde(tag = "path", content = "body", deny_unknown_fields)]
enum Phone {
    #[serde(rename = "/v1/link/hello")]
    Hello {},
    #[serde(rename = "/v1/link/approve")]
    Approve {
        #[serde(rename = "accountId")]
        account: String,
        grant: String,
    },
}

struct Session {
    endpoint: Endpoint,
    started: Instant,
    created: SystemTime,
    platform: String,
    code: String,
    secret: [u8; 32],
    phone: Option<EndpointId>,
    approval: Option<(String, String)>,
}

static ACTIVE: Mutex<Option<Session>> = Mutex::const_new(None);
static BEGIN: Mutex<()> = Mutex::const_new(());

impl Session {
    fn expired(&self) -> bool {
        // Some platforms suspend the monotonic clock during sleep.
        self.started.elapsed() >= TTL || !self.created.elapsed().is_ok_and(|age| age < TTL)
    }

    fn poll(&self) -> Value {
        if let Some((account, grant)) = &self.approval {
            json!({"state":"approved", "code":self.code, "accountId":account,
                   "grant":grant, "secret":HEXLOWER.encode(&self.secret)})
        } else if self.phone.is_some() {
            json!({"state":"scanned","code":self.code})
        } else {
            json!({"state":"waiting"})
        }
    }

    fn receive(&mut self, remote: EndpointId, request: Phone) -> Value {
        if self.phone.is_some_and(|id| id != remote) {
            return error(409);
        }
        match request {
            Phone::Hello {} => {
                self.phone = Some(remote);
                ok(json!({"platform":self.platform, "code":self.code,
                    "verifier":HEXLOWER.encode(digest(&SHA256, &self.secret).as_ref())}))
            }
            Phone::Approve { account, grant } => {
                if self.phone.is_none()
                    || !valid_id(&account)
                    || grant.len() != 43
                    || BASE64URL_NOPAD.decode(grant.as_bytes()).is_err()
                {
                    return error(400);
                }
                let incoming = (account, grant);
                // A lost acknowledgment can be retried, never replaced.
                if self
                    .approval
                    .as_ref()
                    .is_some_and(|saved| saved != &incoming)
                {
                    return error(409);
                }
                self.approval = Some(incoming);
                ok(json!({"ok":true}))
            }
        }
    }
}

fn valid_id(value: &str) -> bool {
    value.len() == 64 && HEXLOWER.decode(value.as_bytes()).is_ok()
}

fn ok(body: Value) -> Value {
    json!({"status":200, "body":body})
}

fn error(status: u16) -> Value {
    json!({"status":status, "body":{}})
}

fn stop(session: Option<Session>) {
    if let Some(Session { endpoint, .. }) = session {
        // Revoke immediately without blocking a local poll on QUIC shutdown.
        tokio::spawn(async move { endpoint.close().await });
    }
}

async fn begin(relays: &Relays, platform: String) -> Result<Value> {
    let _guard = BEGIN.lock().await;
    stop(ACTIVE.lock().await.take());
    let random = SystemRandom::new();
    let mut secret = [0; 32];
    let mut code = [0; 4];
    random.fill(&mut secret).map_err(|_| UNREACHABLE)?;
    random.fill(&mut code).map_err(|_| UNREACHABLE)?;
    let endpoint = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .relay_mode(RelayMode::custom(relays.urls().iter().cloned()))
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await
        .map_err(|_| UNREACHABLE)?;
    if timeout(IO_TIMEOUT, endpoint.online()).await.is_err() {
        endpoint.close().await;
        return Err(UNREACHABLE);
    }
    let id = endpoint.id();
    *ACTIVE.lock().await = Some(Session {
        endpoint: endpoint.clone(),
        started: Instant::now(),
        created: SystemTime::now(),
        platform,
        code: format!("{:06}", u32::from_be_bytes(code) % 1_000_000),
        secret,
        phone: None,
        approval: None,
    });
    tokio::spawn(async move {
        let _ = timeout(TTL, listen(endpoint)).await;
        let mut active = ACTIVE.lock().await;
        if active.as_ref().is_some_and(|s| s.endpoint.id() == id) {
            stop(active.take());
        }
    });
    Ok(ok(json!({"endpoint":id.to_string()})))
}

/// Local control plane. Caller chooses the same relay set as ordinary device requests.
pub async fn desktop_link_request(relays: &Relays, frame: &CStr) -> Result<CString> {
    let bytes = frame.to_bytes();
    if bytes.len() > MAX_FRAME {
        return Err(BAD_INPUT);
    }
    let command: Local = serde_json::from_slice(bytes).map_err(|_| BAD_INPUT)?;
    let reply = match command {
        Local::Begin { platform } if matches!(platform.as_str(), "macos" | "windows" | "linux") => {
            begin(relays, platform).await?
        }
        Local::Poll { endpoint } if valid_id(&endpoint) => {
            let mut active = ACTIVE.lock().await;
            if active.as_ref().is_some_and(Session::expired) {
                stop(active.take());
            }
            ok(
                match active
                    .as_ref()
                    .filter(|s| s.endpoint.id().to_string() == endpoint)
                {
                    Some(session) => session.poll(),
                    None => json!({"state":"expired"}),
                },
            )
        }
        Local::Cancel { endpoint } if valid_id(&endpoint) => {
            let mut active = ACTIVE.lock().await;
            if active
                .as_ref()
                .is_some_and(|s| s.endpoint.id().to_string() == endpoint)
            {
                stop(active.take());
            }
            ok(json!({"ok":true}))
        }
        _ => return Err(BAD_INPUT),
    };
    CString::new(reply.to_string()).map_err(|_| BAD_INPUT)
}

async fn receive(id: EndpointId, remote: EndpointId, request: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice::<Phone>(request) else {
        return error(400);
    };
    let mut active = ACTIVE.lock().await;
    match active.as_mut() {
        Some(s) if s.endpoint.id() == id && !s.expired() => s.receive(remote, request),
        _ => error(410),
    }
}

async fn listen(endpoint: Endpoint) {
    let slots = Arc::new(Semaphore::new(4));
    let id = endpoint.id();
    while let Some(incoming) = endpoint.accept().await {
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        tokio::spawn(async move {
            let _slot = slot;
            let Ok(Ok(conn)) = timeout(IO_TIMEOUT, incoming).await else {
                return;
            };
            while let Ok(Ok((mut send, mut recv))) = timeout(IO_TIMEOUT, conn.accept_bi()).await {
                let Ok(Ok(bytes)) = timeout(IO_TIMEOUT, recv.read_to_end(MAX_FRAME)).await else {
                    break;
                };
                let reply = receive(id, conn.remote_id(), &bytes).await.to_string();
                if !matches!(
                    timeout(IO_TIMEOUT, send.write_all(reply.as_bytes())).await,
                    Ok(Ok(()))
                ) || send.finish().is_err()
                {
                    break;
                }
            }
        });
    }
}
