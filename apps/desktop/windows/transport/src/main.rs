//! Electron keeps one process alive for its entire session. Only the host's
//! stdin/stdout pipes carry credentials, messages and URLs.

// The Windows PR checks run without the optional Media Foundation features.
#[cfg(all(test, windows, not(feature = "visual")))]
#[path = "visual/annex_b.rs"]
mod annex_b;
#[cfg(any(
    test,
    all(windows, feature = "voice"),
    all(target_os = "linux", feature = "linux-audio")
))]
mod frames;
#[cfg(all(windows, feature = "visual"))]
pub mod visual;
#[cfg(any(
    all(windows, feature = "voice"),
    all(target_os = "linux", feature = "linux-audio")
))]
mod voice;

use pepper_iroh_native::{
    TYPING_WAIT, cancel_transfer, device_request, device_transfer, link_preview,
    pepper_iroh_network_change, ring_receipt, small_media_read, transfer_progress, transfer_route,
    typing_only, wait_for_changes,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::BTreeMap,
    ffi::CString,
    io::{self, BufRead, Read, Write},
    panic,
    sync::{Arc, Mutex, mpsc::sync_channel},
    thread,
    time::Instant,
};

// Allow a full image submission plus JSON string escaping and the envelope.
// The shared client enforces the smaller route-specific request limits.
// Base64 never needs escaping. Only the frame metadata can double in size.
const MAX_LINE: usize = pepper_iroh_native::MAX_MEDIA_REQUEST + 33 * 1024;
const MAX_ID: u64 = (1 << 53) - 1;
const INVALID: &str = "Invalid transport request.";
type Response = Result<String, &'static str>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Command {
    #[serde(skip, default = "Instant::now")]
    queued_at: Instant,
    id: u64,
    op: String,
    #[serde(default)]
    endpoint: String,
    payload: String,
    #[serde(rename = "transferId")]
    transfer_id: Option<u64>,
}

fn execute(command: Command) -> Response {
    if command.op == "preview" {
        if !command.endpoint.is_empty() {
            return Err(INVALID);
        }
        return Ok(link_preview(&command.payload)
            .and_then(|page| page.into_string().ok())
            .unwrap_or_else(|| "null".into()));
    }

    let local = command.op == "request" && command.endpoint == "desktop-link";
    if (!local && command.endpoint.len() != 64)
        || ((local || command.op == "wake") && command.payload.len() > 512)
    {
        return Err(INVALID);
    }
    let frame: serde_json::Value = serde_json::from_str(&command.payload).map_err(|_| INVALID)?;
    // Normal requests share one FIFO worker on Windows. An old
    // hint could otherwise reach the native client with no lock wait at all.
    if command.op == "request"
        && command.transfer_id.is_none()
        && command.queued_at.elapsed() >= TYPING_WAIT
        && typing_only(&frame)
    {
        return Err("Typing update expired.");
    }
    let endpoint = CString::new(command.endpoint).map_err(|_| INVALID)?;
    let payload = CString::new(command.payload).map_err(|_| INVALID)?;
    let result = match command.op.as_str() {
        "request" | "upload" if frame["path"].is_string() => match command.transfer_id {
            Some(id) => device_transfer(&endpoint, &payload, id),
            None => device_request(&endpoint, &payload),
        }
        .map(|reply| reply.into_string().expect("validated UTF-8")),
        "wake" if frame["token"].is_string() && frame["revision"].is_u64() => {
            wait_for_changes(&endpoint, &payload).map(|_| "ok".to_owned())
        }
        _ => return Err(INVALID),
    };
    result.map_err(|error| error.to_str().unwrap_or("Transport failed."))
}

#[test]
fn old_typing_hint_expires_in_the_worker_queue() {
    let mut command: Command = serde_json::from_value(json!({
        "id": 1, "op": "request", "endpoint": "0".repeat(64),
        "payload": r#"{"path":"/v1/activity","body":{"peer":"p","typing":true}}"#
    }))
    .unwrap();
    command.queued_at -= TYPING_WAIT;
    assert_eq!(execute(command), Err("Typing update expired."));
}

fn respond(id: Option<u64>, response: Response) -> io::Result<()> {
    let line = match response {
        Ok(value) => json!({"id": id, "value": value}),
        Err(error) => json!({"id": id, "error": error}),
    };
    // Never interleave the bytes from concurrent responses.
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &line)?;
    out.write_all(b"\n")?;
    out.flush()
}

// Keep queued uploads out of the worker channel. Cancellation frees the
// payload immediately, even when another request holds the lane for seconds.
type Uploads = Mutex<BTreeMap<u64, Command>>;
enum Work {
    Request(Command),
    Upload { token: u64, id: u64 },
}

// Control requests must bypass the lane holding the upload.
fn control(command: Command, uploads: &Uploads) -> io::Result<()> {
    let id = Some(command.id);
    let Some(token @ 1..=MAX_ID) = command.transfer_id else {
        return respond(id, Err(INVALID));
    };
    if !command.endpoint.is_empty() || !command.payload.is_empty() {
        return respond(id, Err(INVALID));
    }
    match command.op.as_str() {
        "progress" => return respond(id, Ok(transfer_progress(token).to_string())),
        "route" => return respond(id, Ok(transfer_route(token).to_string())),
        "cancel" => {}
        _ => return respond(id, Err(INVALID)),
    }
    let queued = uploads.lock().unwrap().remove(&token);
    let cancelled = if let Some(upload) = queued {
        respond(
            Some(upload.id),
            Ok(r#"{"status":499,"body":{"cancelled":true}}"#.into()),
        )?;
        true
    } else {
        cancel_transfer(token)
    };
    respond(id, Ok(cancelled.to_string()))
}

fn worker(receiver: impl IntoIterator<Item = Work>, uploads: &Uploads) {
    for work in receiver {
        let command = match work {
            Work::Request(command) => command,
            Work::Upload { token, id } => {
                let mut queued = uploads.lock().unwrap();
                if queued.get(&token).is_none_or(|command| command.id != id) {
                    continue; // Already settled by cancellation.
                }
                queued.remove(&token).unwrap()
            }
        };
        let id = command.id;
        let response = panic::catch_unwind(|| execute(command)).unwrap_or(Err("Transport failed."));
        if respond(Some(id), response).is_err() {
            break;
        }
    }
}

fn run(mut input: impl BufRead) -> io::Result<()> {
    // A seven-second notification wait or a slow website must never block
    // sends and receipts. Preserve FIFO ordering within each bounded lane.
    let uploads = Uploads::default();
    thread::scope(|scope| {
        let (requests, request_rx) = sync_channel(8);
        // A delayed presentation acknowledgement must not hold the FIFO
        // worker that submits Answer. Keep at most one redial waiting.
        let (ringing, ringing_rx) = sync_channel(1);
        let (upload_lane, upload_rx) = sync_channel(1);
        // A short avatar or file preview cannot wait in a FIFO behind three long
        // downloads. It still shares the same three native download slots.
        let (small_media, small_media_rx) = sync_channel(3);
        let (downloads, download_rx) = sync_channel(8);
        let download_rx = Arc::new(Mutex::new(download_rx));
        let (wakes, wake_rx) = sync_channel(1);
        let (previews, preview_rx) = sync_channel(3);
        scope.spawn(|| worker(request_rx, &uploads));
        scope.spawn(|| worker(ringing_rx, &uploads));
        scope.spawn(|| worker(small_media_rx, &uploads));
        scope.spawn(|| worker(upload_rx, &uploads));
        scope.spawn(|| worker(wake_rx, &uploads));
        scope.spawn(|| worker(preview_rx, &uploads));
        for _ in 0..pepper_iroh_native::MAX_DOWNLOADS {
            let rx = download_rx.clone();
            let uploads = &uploads;
            scope.spawn(move || {
                // Release the queue lock before executing a blocking transfer.
                worker(
                    std::iter::from_fn(|| rx.lock().unwrap().recv().ok()),
                    uploads,
                )
            });
        }
        let mut line = Vec::new();
        loop {
            line.clear();
            let size = input
                .by_ref()
                .take(MAX_LINE as u64 + 1)
                .read_until(b'\n', &mut line)?;
            if size == 0 {
                return Ok(());
            }
            if size > MAX_LINE {
                if !line.ends_with(b"\n") {
                    input.skip_until(b'\n')?;
                }
                respond(None, Err(INVALID))?;
                continue;
            }
            let Ok(command) = serde_json::from_slice::<Command>(&line) else {
                respond(None, Err(INVALID))?;
                continue;
            };
            let id = command.id;
            if id > MAX_ID {
                respond(None, Err(INVALID))?;
                continue;
            }
            // Handle path hints immediately even when sync and wake are parked.
            if command.op == "networkChange" {
                if command.endpoint.is_empty()
                    && command.payload.is_empty()
                    && command.transfer_id.is_none()
                {
                    pepper_iroh_network_change();
                    respond(Some(id), Ok("ok".into()))?;
                } else {
                    respond(Some(id), Err(INVALID))?;
                }
                continue;
            }
            if matches!(command.op.as_str(), "progress" | "route" | "cancel") {
                control(command, &uploads)?;
                continue;
            }
            if command.op == "upload" {
                let Some(token @ 1..=MAX_ID) = command.transfer_id else {
                    respond(Some(id), Err(INVALID))?;
                    continue;
                };
                let mut queued = uploads.lock().unwrap();
                if queued.contains_key(&token)
                    || upload_lane.try_send(Work::Upload { token, id }).is_err()
                {
                    drop(queued);
                    respond(Some(id), Err("Transport busy."))?;
                } else {
                    queued.insert(token, command);
                }
                continue;
            }
            let lane = match command.op.as_str() {
                "request" if command.transfer_id.is_some() => &downloads,
                "request" if command.payload.len() <= 32 * 1024 => {
                    match serde_json::from_str(&command.payload) {
                        Ok(frame) if ring_receipt(&frame) => &ringing,
                        Ok(frame) if small_media_read(&frame) => &small_media,
                        _ => &requests,
                    }
                }
                "request" => &requests,
                "wake" => &wakes,
                "preview" => &previews,
                _ => {
                    respond(Some(id), Err(INVALID))?;
                    continue;
                }
            };
            if lane.try_send(Work::Request(command)).is_err() {
                respond(Some(id), Err("Transport busy."))?;
            }
        }
    })
}

fn main() {
    // A dependency panic could otherwise put sensitive input on stderr.
    panic::set_hook(Box::new(|_| {}));
    // A voice process never receives credentials, mailbox traffic or media
    // paths. Its only control channel is inherited from the desktop shell.
    if let Some(mode) = std::env::args_os().nth(1) {
        #[cfg(all(windows, feature = "visual-present"))]
        if mode == "--visual-present-worker" {
            visual::present::run_worker()
        } else if mode == "--visual-profile" {
            visual::present::serve()
        } else if mode == "--visual-self-test" {
            match visual::present::self_test() {
                Ok(()) => println!("pepper-presenter/1"),
                Err(stage) => {
                    eprintln!("Restricted presenter test failed at {stage}");
                    std::process::exit(2);
                }
            }
            return;
        }
        // The Linux build advertises the protocol, not hardware. The
        // broker must additionally prove the sandbox and both codecs.
        #[cfg(all(target_os = "linux", feature = "linux-visual"))]
        if mode == "--visual-version" {
            println!("pepper-visual/1");
            return;
        }
        #[cfg(all(windows, feature = "visual-call"))]
        if mode == "--camera-options" {
            if let Some(choices) = visual::capture::camera_options() {
                println!("{choices}");
                return;
            }
            std::process::exit(2);
        } else if mode == "--camera-present" {
            if visual::capture::camera_present() {
                println!("pepper-camera/1");
                return;
            }
            std::process::exit(2);
        } else if mode == "--visual-version" {
            if voice::visual::available() {
                println!("pepper-visual/1");
                return;
            }
            std::process::exit(2);
        }
        #[cfg(any(
            all(windows, feature = "voice"),
            all(target_os = "linux", feature = "linux-audio")
        ))]
        if mode == "--group-voice-version" {
            println!("pepper-group-voice/1");
            return;
        } else if mode == "--voice-version" {
            if std::env::args_os()
                .nth(2)
                .is_some_and(|a| a == "--observation")
            {
                if std::env::args_os().nth(3).is_some_and(|a| a == "--home") {
                    if std::env::args_os().nth(4).is_some_and(|a| a == "--audio") {
                        // This identifies a compiled candidate only. Electron
                        // must still obtain a successful --visual-version.
                        #[cfg(any(
                            all(windows, feature = "visual-call"),
                            all(target_os = "linux", feature = "linux-visual")
                        ))]
                        if std::env::args_os().nth(5).is_some_and(|a| a == "--visual") {
                            println!("pepper-voice/1+observation+home+audio+visual");
                            return;
                        }
                        println!("pepper-voice/1+observation+home+audio");
                    } else {
                        println!("pepper-voice/1+observation+home");
                    }
                } else {
                    println!("pepper-voice/1+observation");
                }
            } else {
                println!("pepper-voice/1");
            }
            return;
        } else if mode == "--voice-tone" {
            if let Some(cue) = std::env::args_os()
                .nth(2)
                .and_then(|s| s.into_string().ok())
            {
                voice::tones::play(&cue);
            }
            return;
        } else if mode == "--voice-input" {
            if voice::ready() {
                println!("ready");
            }
            return;
        } else if mode == "--voice" {
            voice::run();
            return;
        }
        let _ = mode;
        std::process::exit(2);
    }
    if run(io::stdin().lock()).is_err() {
        std::process::exit(1);
    }
}
