//! One isolated media device for the node's opt-in calling test. Never touches
//! audio hardware. The test build of the native bridge binds only loopback.
use crate::{pepper_iroh_free, voice::*};
use std::{
    f64::consts::TAU,
    ffi::{CStr, CString},
    io::{self, Write},
    thread,
    time::{Duration, Instant},
};

mod ring;
mod visual;

const SAMPLES: usize = 960;
const STEP: Duration = Duration::from_millis(20);

fn read() -> CString {
    let mut line = String::new();
    assert!(io::stdin().read_line(&mut line).unwrap() > 0);
    CString::new(line.trim()).unwrap()
}

fn reply(value: &str) {
    // Libtest also writes stdout. Only lines with this prefix are replies.
    println!("\nVOICE {value}");
    io::stdout().flush().unwrap();
}

fn amplitude(samples: &[i16], frequency: f64) -> f64 {
    let mut x = 0.;
    let mut y = 0.;
    for (n, &sample) in samples.iter().enumerate() {
        let (sin, cos) = (TAU * frequency * n as f64 / 48000.).sin_cos();
        x += cos * f64::from(sample);
        y += sin * f64::from(sample);
    }
    x.hypot(y) * 2. / SAMPLES as f64
}

fn exchange(handle: u64, caller: bool, mute_caller: bool) {
    tones(handle, caller, mute_caller, None);
}

fn tones(
    handle: u64,
    caller: bool,
    mute_caller: bool,
    stop: Option<&std::sync::atomic::AtomicBool>,
) {
    assert!(pepper_voice_mute(handle, mute_caller && caller));
    let result = measure(handle, caller, mute_caller, stop);
    assert!(pepper_voice_alive(handle));
    reply(&result);
}

// A native ring session lends an audio handle only for capture and playout.
// The ring engine retains sole control of mute, liveness and teardown.
fn measure(
    handle: u64,
    caller: bool,
    mute_caller: bool,
    stop: Option<&std::sync::atomic::AtomicBool>,
) -> String {
    let (local, remote) = if caller { (600., 1100.) } else { (1100., 600.) };
    let tone: [i16; SAMPLES] =
        std::array::from_fn(|n| (10000. * (TAU * local * n as f64 / 48000.).sin()) as i16);
    let mut output = [0; SAMPLES];
    let mut first = None;
    let mut frames = 0;
    let mut hits = 0;
    let silent = mute_caller && !caller;
    let start = Instant::now();
    let mut misses = 0;
    let mut worst = 0;
    let mut measured = 0;
    for n in 0.. {
        if n >= 50 && stop.is_none_or(|flag| flag.load(std::sync::atomic::Ordering::Relaxed)) {
            break;
        }
        assert!(n < 1500, "video sequence exceeded 30 seconds");
        if n >= 10 {
            measured += 1;
        }
        thread::sleep((start + STEP * n).saturating_duration_since(Instant::now()));
        // Feed non-silent PCM even when muted. The native layer must drop it.
        // SAFETY: the arrays are live for both synchronous ABI calls.
        unsafe {
            assert!(pepper_voice_capture(handle, tone.as_ptr(), SAMPLES));
        }
        // SAFETY: output is a writable SAMPLES-length buffer.
        let played = unsafe { pepper_voice_playout(handle, output.as_mut_ptr(), SAMPLES) };
        let received = amplitude(&output, remote);
        let heard = played && received > 1000. && received > 4. * amplitude(&output, local);
        if !silent && heard && first.is_none() {
            first = Some(start.elapsed().as_millis());
        }
        // Drain any previous phase, including the jitter and codec buffers.
        if n >= 10 {
            misses = if heard { 0 } else { misses + 1 };
            worst = worst.max(misses);
            if !played {
                continue;
            }
            frames += 1;
            if silent {
                let energy =
                    output.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>() / SAMPLES as f64;
                assert!(
                    received < 100. && energy.sqrt() < 100.,
                    "muted audio leaked"
                );
            } else if heard {
                hits += 1;
            }
        }
    }
    assert!(frames >= 30, "only {frames} playout frames after settling");
    assert!(silent || hits >= 30, "only {hits}/40 remote tone frames");
    if stop.is_some() {
        assert!(
            hits * 10 >= measured * 9 && worst <= 5,
            "{hits}/{measured} remote hits, worst gap {worst}"
        );
        format!("remote_hits={hits}/{measured} max_missing_frames={worst}")
    } else if silent {
        format!("frames={frames} silent={frames}")
    } else {
        format!(
            "frames={frames} remote_hits={hits} first_tone_ms={}",
            first.unwrap()
        )
    }
}

// Probe and confirm before passing the peer's offer to the same handle.
// The paired owner ID is supplied independently of both JSON replies.
fn discover(handle: u64) {
    let paired = read();
    let home = read();
    let mut other: serde_json::Value = serde_json::from_slice(home.as_bytes()).unwrap();
    other["id"] = serde_json::json!(iroh::SecretKey::generate().public());
    let other = CString::new(other.to_string()).unwrap();
    // SAFETY: all strings are owned here and remain valid until return.
    unsafe {
        assert!(!pepper_voice_probe(handle, paired.as_ptr(), other.as_ptr()));
        assert!(pepper_voice_probe(handle, paired.as_ptr(), home.as_ptr()));
        reply("probed");
        let report = read();
        let confirmed = pepper_voice_confirm(handle, paired.as_ptr(), report.as_ptr());
        assert!(!confirmed.is_null());
        assert!(pepper_voice_confirm(handle, paired.as_ptr(), report.as_ptr()).is_null());
        reply(CStr::from_ptr(confirmed).to_str().unwrap());
        pepper_iroh_free(confirmed);
    }
}

fn home_control(handle: u64, request: &CStr) -> Option<String> {
    // SAFETY: the request is live for the synchronous ABI call and the reply
    // belongs to the caller. Free each successful result exactly once.
    unsafe {
        let result = pepper_voice_home(handle, request.as_ptr());
        if result.is_null() {
            return None;
        }
        let text = CStr::from_ptr(result).to_str().unwrap().to_owned();
        pepper_iroh_free(result);
        Some(text)
    }
}

fn next(handle: u64) -> CString {
    loop {
        let command = read();
        if command.as_bytes() == b"alive" {
            reply(if pepper_voice_alive(handle) {
                "true"
            } else {
                "false"
            });
            continue;
        }
        if command.as_bytes() != b"home" {
            return command;
        }
        let request = read();
        let mut op: serde_json::Value = serde_json::from_slice(request.as_bytes()).unwrap();
        if op["op"] == "allow" {
            op["listener"] = serde_json::json!(iroh::SecretKey::generate().public());
            let wrong = CString::new(op.to_string()).unwrap();
            assert!(home_control(handle, &wrong).is_none());
        }
        reply(&home_control(handle, &request).expect("home control refused"));
    }
}

#[test]
#[ignore = "worker for tests/calling/run.py"]
fn device() {
    let Ok(role) = std::env::var("PEPPER_TEST_VOICE_ROLE") else {
        return;
    };
    let caller = role == "caller";
    assert!(caller || role == "answerer");
    let mut id = read();
    let visual = id.as_bytes() == b"video";
    if visual {
        id = read();
    }
    // SAFETY: both inputs are owned, nul-terminated C strings. The offer
    // returned by Rust belongs to this client and is freed exactly once.
    let handle = unsafe { pepper_voice_create(id.as_ptr(), caller) };
    assert_ne!(handle, 0);
    if visual {
        visual::enable(handle);
    }
    let offer = pepper_voice_offer(handle);
    assert!(!offer.is_null());
    unsafe {
        reply(CStr::from_ptr(offer).to_str().unwrap());
        pepper_iroh_free(offer);
    }
    let mut remote = next(handle);
    let fallback = remote.as_bytes() == b"fallback";
    // Keep the real peer key, but give direct dialing only a bound local
    // socket that never replies. It stays reserved until the call closes.
    let _sink = if fallback {
        let sink = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let mut offer: serde_json::Value = serde_json::from_slice(read().as_bytes()).unwrap();
        offer["ips"] = serde_json::json!([sink.local_addr().unwrap()]);
        remote = CString::new(offer.to_string()).unwrap();
        Some(sink)
    } else {
        None
    };
    let observed = remote.as_bytes() == b"probe";
    if observed {
        discover(handle);
        remote = read();
    }
    if caller {
        // Retain the authenticated peer ID but remove every direct route.
        // No candidate means no call, even with signaling still reachable.
        let mut missing: serde_json::Value = serde_json::from_slice(remote.as_bytes()).unwrap();
        missing["ips"] = serde_json::json!([]);
        let missing = CString::new(missing.to_string()).unwrap();
        assert!(!unsafe { pepper_voice_connect(handle, missing.as_ptr()) });
        assert!(!pepper_voice_alive(handle));
    }
    let connect = if observed {
        pepper_voice_connect_observed
    } else {
        pepper_voice_connect
    };
    if observed || fallback || visual {
        assert!(pepper_voice_mute(handle, true));
    }
    assert!(unsafe { connect(handle, remote.as_ptr()) });
    reply("connected");
    if observed || fallback || visual {
        assert_eq!(read().as_bytes(), b"unmute");
        assert!(pepper_voice_mute(handle, false));
        reply("unmuted");
    }
    if visual {
        visual::sequence(handle, caller);
    } else {
        for phase in ["duplex", "mute", "resume"] {
            assert_eq!(next(handle).as_bytes(), phase.as_bytes());
            exchange(handle, caller, phase == "mute");
        }
    }
    if fallback {
        let command = next(handle);
        if command.as_bytes() == b"recovered" {
            // The operator already withdrew the helper. Check actual media
            // on this original handle, including live direct status after it.
            exchange(handle, caller, false);
            let status = home_control(handle, c"{\"op\":\"status\"}").unwrap();
            let status: serde_json::Value = serde_json::from_str(&status).unwrap();
            assert_eq!(status["route"], 0);
            assert_eq!(status["direct"], "up");
        } else {
            assert_eq!(command.as_bytes(), b"withdrawn");
            let start = Instant::now();
            while pepper_voice_alive(handle) && start.elapsed() < Duration::from_secs(3) {
                thread::sleep(STEP);
            }
            assert!(!pepper_voice_alive(handle), "withdrawn route still alive");
            let status = home_control(handle, c"{\"op\":\"status\"}").unwrap();
            let status: serde_json::Value = serde_json::from_str(&status).unwrap();
            assert_eq!(status.get("route"), Some(&serde_json::Value::Null));
            let mut output = [0; SAMPLES];
            assert!(!unsafe { pepper_voice_playout(handle, output.as_mut_ptr(), SAMPLES) });
            reply("false");
        }
    }
    let mut last = next(handle);
    if last.as_bytes() == b"upgrade" {
        visual::upgrade(handle, caller);
        last = next(handle);
    }
    assert_eq!(last.as_bytes(), b"end");
    pepper_voice_close(handle);
    assert!(!pepper_voice_alive(handle));
    assert!(!pepper_voice_mute(handle, false));
    reply("closed");
}
