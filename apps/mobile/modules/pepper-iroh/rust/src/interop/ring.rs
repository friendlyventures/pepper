//! Simulated OS actions around the real native incoming voice engine.
//! The worker never receives a full device token, a caller ID or an offer.
use super::*;
use crate::voice::ring::*;
use serde_json::Value;

fn status(handle: u64) -> Value {
    let raw = pepper_ring_status(handle);
    assert!(!raw.is_null());
    unsafe {
        let page = serde_json::from_slice(CStr::from_ptr(raw).to_bytes()).unwrap();
        pepper_iroh_free(raw);
        page
    }
}

fn wait(handle: u64, wanted: &str) -> Value {
    let start = Instant::now();
    loop {
        let page = status(handle);
        let state = page["state"].as_str().unwrap();
        if state == wanted {
            return page;
        }
        assert!(
            state != "ended" && start.elapsed() < Duration::from_secs(12),
            "expected {wanted}, got {state}"
        );
        thread::sleep(Duration::from_millis(150));
    }
}

#[test]
#[ignore = "test-only wake worker for tests/calling/run.py"]
fn answer() {
    if std::env::var_os("PEPPER_TEST_RING_RELAY").is_none() {
        return;
    }
    let launch: Value = serde_json::from_slice(read().as_bytes()).unwrap();
    let text = |key: &str| CString::new(launch[key].as_str().unwrap()).unwrap();
    let (owner, auth, event) = (text("owner"), text("credential"), text("event"));
    let until = launch["expires"].as_u64().unwrap();
    let open = |expires| unsafe {
        pepper_ring_open(owner.as_ptr(), auth.as_ptr(), event.as_ptr(), expires)
    };
    assert_eq!(open(1), 0, "expired ring accepted");
    let h = open(until);
    assert_ne!(h, 0);
    assert_eq!(open(until), 0, "duplicate ring opened");
    let ringing = wait(h, "ringing");
    assert_eq!(ringing["expiresAt"], until);
    assert_eq!(pepper_ring_audio(h, true, false), 0, "audio before answer");
    assert_eq!(pepper_ring_audio(h, false, false), 0);
    reply(&ringing.to_string());

    let mut command = read();
    if command.as_bytes() == b"presented" {
        assert!(pepper_ring_presented(h));
        assert!(pepper_ring_presented(h));
        reply("presented");
        command = read();
    }
    if matches!(command.as_bytes(), b"lost" | b"expired") {
        if command.as_bytes() == b"expired" {
            assert_eq!(status(h)["state"], "ended");
        } else {
            wait(h, "ended");
        }
        assert!(!pepper_ring_answer(h));
        assert_eq!(pepper_ring_audio(h, true, false), 0);
        pepper_ring_close(h);
        reply("ended");
        return;
    }
    assert_eq!(command.as_bytes(), b"answer");
    assert!(pepper_ring_answer(h));
    let connected = wait(h, "connected");
    assert_eq!(connected["callId"], ringing["callId"]);
    assert_eq!(
        pepper_ring_audio(h, false, false),
        0,
        "audio before activation"
    );
    reply("connected");
    assert_eq!(read().as_bytes(), b"activate");
    let borrowed = pepper_ring_audio(h, true, false);
    assert_ne!(borrowed, 0);
    reply("active");
    for phase in ["duplex", "mute", "resume"] {
        assert_eq!(read().as_bytes(), phase.as_bytes());
        assert_eq!(status(h)["state"], "connected");
        reply(&measure(borrowed, false, phase == "mute", None));
    }
    let mut command = read();
    if command.as_bytes() == b"upgrade" {
        visual::upgrade(borrowed, false);
        assert_eq!(status(h)["state"], "connected");
        command = read();
    }
    if command.as_bytes() == b"recovered" {
        assert_eq!(status(h)["state"], "connected");
        reply(&measure(borrowed, false, false, None));
        command = read();
    }
    assert_eq!(command.as_bytes(), b"deactivate");
    assert_eq!(pepper_ring_audio(h, false, false), 0);
    let pcm = [0i16; SAMPLES];
    assert!(!unsafe { pepper_voice_capture(borrowed, pcm.as_ptr(), SAMPLES) });
    reply("inactive");
    assert_eq!(read().as_bytes(), b"end");
    pepper_ring_close(h);
    reply("closed");
}
