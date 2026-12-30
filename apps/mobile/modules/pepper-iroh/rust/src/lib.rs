//! Synchronous Rust and C interfaces, called on background queues. All requests share the
//! same Tokio runtime so the relay and QUIC session survive between syncs.
mod links;
mod transfer;
#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "android",
    target_os = "linux",
    target_os = "windows"
))]
pub mod voice;
pub use links::link_preview;
use transfer::Attempt;
pub use transfer::{cancel_transfer, transfer_progress, transfer_route};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod desktop_link;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub use desktop_link::desktop_link_request;

use pepper_relays::device::DEVICE_PROTOCOL as ALPN;
pub use pepper_relays::device::MAX_DOWNLOADS;
use pepper_relays::{
    Relays,
    device::{Client, DeviceSessions, MEDIA_LIMIT, NodePath, Transfer},
};
use std::{
    ffi::{CStr, CString, c_char},
    panic::catch_unwind,
    ptr,
    sync::LazyLock,
    time::Duration,
};
use tokio::{
    runtime::{Builder, Runtime},
    sync::Mutex,
    time::timeout,
};

const MAX_REQUEST: usize = 32 * 1024;
const MAX_MEDIA_BASE64: usize = (4_usize * 1024 * 1024).div_ceil(3) * 4;
pub const MAX_MEDIA_REQUEST: usize = MAX_REQUEST + MAX_MEDIA_BASE64;
const UNREACHABLE: &CStr = c"Unable to reach your node.";
const BAD_INPUT: &CStr = c"Invalid endpoint ID or request.";
const BAD_RESPONSE: &CStr = c"Invalid response from your node.";
type Result<T> = std::result::Result<T, &'static CStr>;

static RUNTIME: LazyLock<std::io::Result<Runtime>> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
});

static DEVICE: LazyLock<DeviceSessions> = LazyLock::new(|| DeviceSessions::new(Relays::default()));
static WATCHER: LazyLock<Mutex<Client>> =
    LazyLock::new(|| Mutex::new(DEVICE.wake_client(b"pepper/wake/1")));

/// Called on OS path changes and resume. Never create a runtime for a
/// signed-out app, block the UI, or queue behind a long poll or transfer.
#[unsafe(no_mangle)]
pub extern "C" fn pepper_iroh_network_change() {
    let _ = catch_unwind(|| {
        if let (Some(Ok(runtime)), Some(device)) = (LazyLock::get(&RUNTIME), LazyLock::get(&DEVICE))
        {
            runtime.spawn(device.network_change());
        }
    });
}

// Keep the scanner identity stable from hello through approval and any
// retries. Discard its relay connection when the desktop's QR expires.
const LINK_TTL: Duration = Duration::from_secs(120);
static SCANNER: Mutex<Option<(iroh::EndpointId, Client)>> = Mutex::const_new(None);

async fn scan(id: iroh::EndpointId, json: &[u8]) -> Result<Vec<u8>> {
    let mut session = SCANNER.lock().await;
    if session.as_ref().is_some_and(|(peer, _)| *peer != id) {
        *session = None;
    }
    let (_, client) = session.get_or_insert_with(|| {
        tokio::spawn(async move {
            tokio::time::sleep(LINK_TTL).await;
            let mut session = SCANNER.lock().await;
            if session.as_ref().is_some_and(|(peer, _)| *peer == id) {
                *session = None;
            }
        });
        (id, Client::desktop_link(Relays::default()))
    });
    client.exchange(id, json).await.map_err(|_| UNREACHABLE)
}

enum Channel<'a> {
    Device(Option<&'a Attempt>),
    Wake,
}

enum Direction {
    Desktop,
    Sync,
    Upload(serde_json::Value),
    Download,
    SmallMedia,
    Typing,
    RingReceipt,
}

// Only this advisory action can run out of order. Keep decisions and all
// other authenticated commands on their existing ordered connection.
pub fn ring_receipt(frame: &serde_json::Value) -> bool {
    let body = &frame["body"];
    frame["path"] == "/v1/calls"
        && body["action"] == "ringing"
        && body["id"].is_string()
        && body.as_object().is_some_and(|fields| fields.len() == 2)
}

// A hint stuck behind a control request may already be obsolete by the time
// the lane opens. Bound only queueing, never an exchange already in progress.
pub const TYPING_WAIT: Duration = Duration::from_millis(500);

pub fn typing_only(frame: &serde_json::Value) -> bool {
    let body = &frame["body"];
    // Match the full shape so receipts or other work never expire with a hint.
    match (frame["path"].as_str(), body.as_object().map(|b| b.len())) {
        (Some("/v1/activity"), Some(2)) => body["peer"].is_string() && body["typing"].is_boolean(),
        (Some("/v1/groups"), Some(3)) => {
            body["action"] == "typing" && body["group"].is_string() && body["active"].is_boolean()
        }
        _ => false,
    }
}

// Also used before dispatch to the Windows helper's blocking workers.
pub fn small_media_read(frame: &serde_json::Value) -> bool {
    frame["path"] == "/v1/photo"
        || frame["path"] == "/v1/file-preview"
        || (frame["path"] == "/v1/groups" && frame["body"]["action"] == "photo")
}

fn request_options(json: &str) -> Result<(Duration, Option<Direction>)> {
    if json.len() > MAX_MEDIA_REQUEST {
        return Err(BAD_INPUT);
    }
    let frame: serde_json::Value = serde_json::from_str(json).map_err(|_| BAD_INPUT)?;
    let group = frame["path"] == "/v1/groups";
    let body = &frame["body"];
    let upload = frame["path"] == "/v1/messages/image" || (group && body["action"] == "send");
    let large = frame["path"] == "/v1/messages/image" && body["largeFile"].is_object();
    let put = large && body["largeFile"]["action"] == "put";
    let download = (large && body["largeFile"]["action"] == "get")
        || frame["path"] == "/v1/image"
        || (group && body["action"] == "image");
    let image = &body["image"];
    let large_media = matches!(
        image["kind"].as_str(),
        Some("gif" | "video" | "file" | "voice")
    );
    if json.len() > MAX_REQUEST {
        let data = if put {
            &body["largeFile"]["data"]
        } else {
            &image["jpeg"]
        }
        .as_str()
        .ok_or(BAD_INPUT)?;
        let max = if put {
            (1024_usize * 1024).div_ceil(3) * 4
        } else if large_media
            || (image.get("kind").is_none()
                && image["size"].as_u64().is_some_and(|size| {
                    let padding = u64::from(data.ends_with('=')) + u64::from(data.ends_with("=="));
                    size <= 4 * 1024 * 1024
                        && size.div_ceil(3) * 4 == data.len() as u64
                        && size + padding == data.len() as u64 / 4 * 3
                }))
        {
            MAX_MEDIA_BASE64
        } else {
            512 * 1024
        };
        if !upload || data.len() > max || json.len() - data.len() > MAX_REQUEST {
            return Err(BAD_INPUT);
        }
    }
    let direction = if matches!(
        frame["path"].as_str(),
        Some("/v1/link/hello" | "/v1/link/approve")
    ) {
        Some(Direction::Desktop)
    } else if frame["path"]
        .as_str()
        .is_some_and(|p| p.starts_with("/v1/sync?"))
    {
        Some(Direction::Sync)
    } else if small_media_read(&frame) {
        Some(Direction::SmallMedia)
    } else if download {
        Some(Direction::Download)
    } else if put || (upload && !image.is_null()) {
        Some(Direction::Upload(frame))
    } else if typing_only(&frame) {
        Some(Direction::Typing)
    } else if ring_receipt(&frame) {
        Some(Direction::RingReceipt)
    } else {
        None
    };
    let deadline = if matches!(direction, Some(Direction::Download | Direction::Upload(_))) {
        MEDIA_LIMIT
    } else if matches!(direction, Some(Direction::RingReceipt)) {
        Duration::from_secs(3)
    } else {
        Duration::from_secs(12)
    };
    Ok((deadline, direction))
}

#[cfg(all(test, target_os = "macos"))]
mod interop;

#[test]
fn typing_expires_behind_a_control_request_without_dropping_mixed_activity() {
    let _upload = DEVICE.requests.blocking_lock();
    let id = c"0101010101010101010101010101010101010101010101010101010101010101";
    for json in [
        cr#"{"path":"/v1/activity","body":{"peer":"p","typing":true}}"#,
        cr#"{"path":"/v1/groups","body":{"action":"typing","group":"g","active":false}}"#,
    ] {
        assert_eq!(
            device_request(id, json).unwrap_err(),
            c"Typing update expired."
        );
    }
    for json in [
        r#"{"path":"/v1/activity","body":{"peer":"p","typing":false,"receipts":[{"id":"m","read":true}]}}"#,
        r#"{"path":"/v1/groups","body":{"group":"g","action":"typing","active":true,"extra":1}}"#,
        r#"{"path":"/v1/presence","body":{"active":true}}"#,
    ] {
        assert!(matches!(request_options(json), Ok((_, None))));
    }
}

#[test]
fn only_the_qr_peer_uses_the_isolated_scanner() {
    for action in ["hello", "approve", "start", "finish", "redeem"] {
        let frame = format!(r#"{{"path":"/v1/link/{action}"}}"#);
        let (_, route) = request_options(&frame).unwrap();
        assert_eq!(
            matches!(route, Some(Direction::Desktop)),
            matches!(action, "hello" | "approve")
        );
    }
}

#[test]
fn large_payloads_require_a_media_submission() {
    let request_timeout = |json: &str| request_options(json).map(|o| o.0);
    let jpeg = "a".repeat(512 * 1024);
    let frame = |action: &str, value: &str| {
        serde_json::json!({
            "path": "/v1/groups",
            "body": { "action": action, "image": { "jpeg": value } }
        })
        .to_string()
    };
    assert!(request_timeout(&frame("send", &jpeg)).is_ok());
    assert!(request_timeout(&frame("sync", &jpeg)).is_err());
    let clip = "a".repeat(MAX_MEDIA_BASE64 - 4) + "AA==";
    let send = frame("send", &clip);
    assert!(request_timeout(&send).is_err());
    let photo = send.replace("\"jpeg\":", "\"size\":4194304,\"jpeg\":");
    assert_eq!(request_timeout(&photo).unwrap(), MEDIA_LIMIT);
    assert!(request_timeout(&photo.replace("4194304", "4194305")).is_err());
    assert!(request_timeout(&photo.replace("AA==", "AAA=")).is_err());
    assert!(request_timeout(&photo.replace("send", "sync")).is_err());
    for kind in ["gif", "video", "file", "voice"] {
        let media = send.replace("\"jpeg\":", &format!("\"kind\":\"{kind}\",\"jpeg\":"));
        assert_eq!(request_timeout(&media).unwrap(), MEDIA_LIMIT);
        assert!(request_timeout(&media.replace("send", "sync")).is_err());
    }
    assert!(
        request_timeout(
            &serde_json::json!({
                "path":"/v1/groups", "body": {"action":"send", "body":jpeg}
            })
            .to_string()
        )
        .is_err()
    );
}

#[test]
fn progress_is_scoped_to_one_live_attempt_and_removed_on_failure() {
    assert!(Attempt::begin(0).is_err());
    assert!(Attempt::begin(1 << 53).is_err());
    let upload = Attempt::begin(101).unwrap();
    let download = Attempt::begin(102).unwrap();
    assert_eq!(transfer_progress(101), -1.0);
    upload.report(0.25);
    download.report(-2.0);
    assert!(Attempt::begin(101).is_err());
    assert_eq!(pepper_iroh_transfer_progress(101), 0.25);
    drop(upload);
    assert_eq!(transfer_progress(101), -1.0);
    assert_eq!(transfer_progress(102), -2.0);
    assert!(device_transfer(c"invalid", c"{}", 101).is_err());
    assert_eq!(transfer_progress(101), -1.0);
}

#[test]
fn large_files_use_bounded_chunks_and_the_media_deadline() {
    let put = |size| {
        serde_json::json!({
            "path": "/v1/messages/image", "body": { "largeFile": {
                "action": "put", "data": "A".repeat(size)
            }}
        })
        .to_string()
    };
    let limit = (1024_usize * 1024).div_ceil(3) * 4;
    assert!(matches!(
        request_options(&put(limit)),
        Ok((_, Some(Direction::Upload(_))))
    ));
    assert!(request_options(&put(limit + 4)).is_err());
    assert!(request_options(&put(limit).replace("put", "status")).is_err());
    assert!(
        matches!(request_options(r#"{"path":"/v1/messages/image","body":{"largeFile":{"action":"get"}}}"#),
        Ok((duration, Some(Direction::Download))) if duration == MEDIA_LIMIT)
    );
}

#[test]
fn small_media_reads_leave_the_control_lane_and_keep_the_short_deadline() {
    for json in [
        r#"{"path":"/v1/photo"}"#,
        r#"{"path":"/v1/file-preview"}"#,
        r#"{"path":"/v1/groups","body":{"action":"photo"}}"#,
    ] {
        assert!(
            matches!(request_options(json), Ok((d, Some(Direction::SmallMedia))) if d.as_secs() == 12)
        );
    }
    assert!(matches!(
        request_options(r#"{"path":"/v1/groups","body":{"action":"setPhoto"}}"#),
        Ok((_, None))
    ));
}

#[test]
fn only_direct_and_group_media_requests_get_transfer_progress() {
    for json in [
        r#"{"path":"/v1/image"}"#,
        r#"{"path":"/v1/groups","body":{"action":"image"}}"#,
    ] {
        assert!(matches!(
            request_options(json),
            Ok((_, Some(Direction::Download)))
        ));
    }
    for json in [
        r#"{"path":"/v1/messages/image","body":{"image":{"jpeg":"photo"}}}"#,
        r#"{"path":"/v1/groups","body":{"action":"send","image":{"kind":"video","jpeg":"clip"}}}"#,
    ] {
        assert!(matches!(
            request_options(json),
            Ok((duration, Some(Direction::Upload(_)))) if duration == MEDIA_LIMIT
        ));
    }
    assert!(matches!(
        request_options(r#"{"path":"/v1/groups","body":{"action":"send","body":"hi"}}"#),
        Ok((duration, None)) if duration == Duration::from_secs(12)
    ));
}

// Append local metadata to the sync envelope only. Keep the potentially
// large body verbatim, avoiding a second parse and re-encoding every sync.
// Older JS consumes just status and body. Always override a wire field.
fn annotate_sync(reply: &mut String, path: Option<NodePath>) -> Result<()> {
    use std::fmt::Write;
    let end = reply
        .trim_end()
        .strip_suffix('}')
        .ok_or(BAD_RESPONSE)?
        .len();
    reply.truncate(end);
    reply.push_str(r#","nativeNodePath":"#);
    reply.push_str(match path {
        Some(NodePath::Direct) => r#""direct""#,
        Some(NodePath::Relay { .. }) => r#""relay""#,
        None => "null",
    });
    match path {
        Some(NodePath::Relay { age: Some(age) }) => {
            write!(reply, r#","nativeRelayAgeMs":{}}}"#, age.as_millis())
                .map_err(|_| BAD_RESPONSE)?
        }
        _ => reply.push_str(r#","nativeRelayAgeMs":null}"#),
    }
    Ok(())
}

#[test]
fn sync_reports_only_local_relay_time_and_preserves_the_page() {
    assert!(matches!(
        request_options(r#"{"path":"/v1/sync?after=12&unreadRevision=3"}"#),
        Ok((_, Some(Direction::Sync)))
    ));
    let age = Some(Duration::from_millis(91_234));
    for (path, name, millis) in [
        (Some(NodePath::Relay { age }), Some("relay"), Some(91_234)),
        (Some(NodePath::Relay { age: None }), Some("relay"), None),
        (Some(NodePath::Direct), Some("direct"), None),
        (None, None, None),
    ] {
        let mut reply = String::from(
            r#"{"nativeNodePath":"spoof","nativeRelayAgeMs":1,"status":200,"body":{"text":"} 🍉"}} "#,
        );
        annotate_sync(&mut reply, path).unwrap();
        let envelope: serde_json::Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(
            envelope.get("nativeNodePath"),
            Some(&serde_json::json!(name))
        );
        assert_eq!(
            envelope.get("nativeRelayAgeMs"),
            Some(&serde_json::json!(millis))
        );
        assert_eq!(envelope["body"], serde_json::json!({"text":"} 🍉"}));
        assert_eq!(envelope["status"], 200);
    }
}

async fn with_control<T>(
    lane: Channel<'_>,
    route: Option<Direction>,
    exchange: impl AsyncFnOnce(&mut Client) -> Result<T>,
) -> Result<T> {
    let mut client = match (lane, route) {
        (Channel::Wake, _) => WATCHER.lock().await,
        (_, Some(Direction::Typing)) => timeout(TYPING_WAIT, DEVICE.requests.lock())
            .await
            .map_err(|_| c"Typing update expired.")?,
        (Channel::Device(None), Some(Direction::RingReceipt)) => {
            // A lost reply must not occupy the Answer connection. Allow a
            // redial to overlap one stale receipt, never queue a backlog.
            static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let _slot = SLOTS.try_acquire().map_err(|_| UNREACHABLE)?;
            return exchange(&mut DEVICE.wake_client(ALPN)).await;
        }
        _ => DEVICE.requests.lock().await,
    };
    exchange(&mut client).await
}

#[test]
fn unanswered_ring_receipt_cannot_queue_an_answer() {
    RUNTIME.as_ref().unwrap().block_on(async {
        let send = |action: &str| {
            let json = serde_json::json!({"path":"/v1/calls","body":{"action":action,"id":"call"}});
            request_options(&json.to_string()).unwrap().1
        };
        let (sent, waiting) = tokio::sync::oneshot::channel();
        let lost = with_control(Channel::Device(None), send("ringing"), async move |_| {
            sent.send(()).unwrap();
            std::future::pending::<Result<()>>().await
        });
        tokio::select! {
            result = lost => panic!("unexpected receipt response: {result:?}"),
            result = async {
                waiting.await.unwrap();
                timeout(Duration::from_secs(2), with_control(
                    Channel::Device(None), send("accept"), async |_| Ok(())
                )).await
            } => result.expect("Answer waited on the lost response").unwrap(),
        }
    });
}

fn request(channel: Channel<'_>, endpoint: &CStr, payload: &CStr) -> Result<CString> {
    let endpoint = endpoint.to_str().map_err(|_| BAD_INPUT)?;
    let json = payload.to_str().map_err(|_| BAD_INPUT)?;
    if endpoint.len() != 64 || !endpoint.bytes().all(|b| b.is_ascii_hexdigit()) || json.is_empty() {
        return Err(BAD_INPUT);
    }
    let (duration, direction) = request_options(json)?;
    let sync = matches!(
        (&channel, &direction),
        (Channel::Device(None), Some(Direction::Sync))
    );
    let id = endpoint
        .to_ascii_lowercase()
        .parse()
        .map_err(|_| BAD_INPUT)?;
    RUNTIME.as_ref().map_err(|_| UNREACHABLE)?.block_on(async {
        timeout(duration, async {
            let reply = match (channel, direction) {
                (Channel::Device(None), Some(Direction::Desktop)) => {
                    scan(id, json.as_bytes()).await?
                }
                (_, Some(Direction::Desktop)) => return Err(BAD_INPUT),
                (Channel::Device(Some(a)), Some(Direction::Upload(frame))) => {
                    a.upload(&DEVICE, id, frame, json.as_bytes()).await?
                }
                (Channel::Device(None), Some(Direction::Upload(_))) => DEVICE
                    .upload_lane()
                    .await
                    .client()
                    .exchange_with_progress(
                        id,
                        json.as_bytes(),
                        Some(Transfer::Upload {
                            report: &|_| {},
                            commit: &|| true,
                        }),
                        &|_| {},
                    )
                    .await
                    .map_err(|_| UNREACHABLE)?,
                (Channel::Device(None), Some(Direction::SmallMedia)) => DEVICE
                    .download(id, json.as_bytes(), &|_| {}, &|_| {})
                    .await
                    .map_err(|_| UNREACHABLE)?,
                (Channel::Device(attempt), Some(Direction::Download)) => DEVICE
                    .download(
                        id,
                        json.as_bytes(),
                        &|n| {
                            if let Some(a) = attempt {
                                a.report(n.unwrap_or(-2.0));
                            }
                        },
                        &|c| {
                            if let Some(a) = attempt {
                                a.connected(c);
                            }
                        },
                    )
                    .await
                    .map_err(|_| UNREACHABLE)?,
                (Channel::Device(Some(_)), _) => return Err(BAD_INPUT),
                (lane, route) => {
                    with_control(lane, route, async |client| {
                        client
                            .exchange(id, json.as_bytes())
                            .await
                            .map_err(|_| UNREACHABLE)
                    })
                    .await?
                }
            };
            let mut text = String::from_utf8(reply).map_err(|_| BAD_RESPONSE)?;
            if sync {
                annotate_sync(&mut text, DEVICE.node_path(id))?;
            }
            CString::new(text).map_err(|_| BAD_RESPONSE)
        })
        .await
        .map_err(|_| c"Connection to your node timed out.")?
    })
}

pub fn device_request(endpoint: &CStr, json: &CStr) -> Result<CString> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    if endpoint == c"desktop-link" {
        return RUNTIME
            .as_ref()
            .map_err(|_| UNREACHABLE)?
            .block_on(desktop_link_request(&Relays::default(), json));
    }
    request(Channel::Device(None), endpoint, json)
}

pub fn device_transfer(endpoint: &CStr, json: &CStr, token: u64) -> Result<CString> {
    let attempt = Attempt::begin(token)?;
    let result = request(Channel::Device(Some(&attempt)), endpoint, json);
    attempt.complete(result)
}

/// A sleeping waiter must never own the mutex used by sends, receipts or sync.
pub fn wait_for_changes(endpoint: &CStr, json: &CStr) -> Result<()> {
    if json.to_bytes().len() > 512 {
        return Err(BAD_INPUT);
    }
    match request(Channel::Wake, endpoint, json)?.as_bytes() {
        b"ok" => Ok(()),
        _ => Err(BAD_RESPONSE),
    }
}

#[repr(C)]
pub struct Reply {
    json: *mut c_char,
    error: *const c_char,
}

/// # Safety
/// Both pointers must reference valid null-terminated strings for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_iroh_request(
    endpoint: *const c_char,
    json: *const c_char,
) -> Reply {
    reply(
        catch_unwind(|| {
            // SAFETY: the Swift caller borrows both C strings for the complete call.
            unsafe { device_request(CStr::from_ptr(endpoint), CStr::from_ptr(json)) }
        })
        .unwrap_or(Err(UNREACHABLE)),
    )
}

/// # Safety
/// Both pointers must reference valid null-terminated strings for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_iroh_transfer(
    endpoint: *const c_char,
    json: *const c_char,
    token: u64,
) -> Reply {
    reply(
        catch_unwind(|| {
            // SAFETY: The native bridge holds both strings until this returns.
            unsafe { device_transfer(CStr::from_ptr(endpoint), CStr::from_ptr(json), token) }
        })
        .unwrap_or(Err(UNREACHABLE)),
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_iroh_cancel_transfer(token: u64) -> bool {
    cancel_transfer(token)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_iroh_transfer_progress(token: u64) -> f64 {
    transfer_progress(token)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_iroh_transfer_route(token: u64) -> f64 {
    catch_unwind(|| transfer_route(token)).unwrap_or(0.0)
}

fn reply(result: Result<CString>) -> Reply {
    match result {
        Ok(json) => Reply {
            json: json.into_raw(),
            error: ptr::null(),
        },
        Err(error) => Reply {
            json: ptr::null_mut(),
            error: error.as_ptr(),
        },
    }
}

/// The Mac parks a request on its own connection. A sleeping waiter must
/// never own the mutex used by sends, receipts or ordinary sync.
///
/// # Safety
/// Both pointers must reference valid null-terminated strings for this call.
#[cfg(any(target_os = "macos", target_os = "windows"))]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_iroh_wait(
    endpoint: *const c_char,
    token: *const c_char,
    revision: u64,
) -> bool {
    catch_unwind(|| {
        // SAFETY: Swift keeps both arguments alive until this call returns.
        let (endpoint, token) = unsafe { (CStr::from_ptr(endpoint), CStr::from_ptr(token)) };
        let Ok(token) = token.to_str() else {
            return false;
        };
        let request_json = serde_json::json!({ "token": token, "revision": revision });
        let Ok(payload) = CString::new(request_json.to_string()) else {
            return false;
        };
        wait_for_changes(endpoint, &payload).is_ok()
    })
    .unwrap_or(false)
}

/// # Safety
/// Pass a non-null `Reply.json`, `pepper_link_preview` or `pepper_voice_offer` result exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_iroh_free(json: *mut c_char) {
    // SAFETY: sole ownership is transferred back by the caller.
    unsafe { drop(CString::from_raw(json)) }
}
