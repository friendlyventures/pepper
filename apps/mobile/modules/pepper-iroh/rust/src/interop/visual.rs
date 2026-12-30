//! Synthetic H.264 over the same handle as continuous generated audio.
use super::*;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};

// x264 baseline, 16x16 solid blue (camera) and red (screen), SEI removed.
fn idr(kind: u8) -> Vec<u8> {
    let mut frame = vec![
        0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0a, 0xd9, 0x1e, 0xc0, 0x44, 0, 0, 3, 0, 4, 0, 0, 3, 0,
        0xf0, 0x3c, 0x48, 0x99, 0x20, 0, 0, 0, 1, 0x68, 0xcb, 0x83, 0xcb, 0x20, 0, 0, 1, 0x65,
        0x88, 0x84, 9, 0xf1, 0x18, 0xa0, 0,
    ];
    frame.extend_from_slice(match kind {
        1 => &[0x26, 0x6f, 0x1c, 0, 4, 0xaa, 0x23, 0x80, 0, 0x82, 0x8e],
        2 => &[0x23, 0x5b, 0x1c, 0, 4, 0x34, 0x63, 0x80, 0, 0x95, 0x46],
        _ => unreachable!(),
    });
    frame
}

fn control(handle: u64, op: Value) -> Value {
    let cmd = CString::new(op.to_string()).unwrap();
    // SAFETY: cmd lives through the call. The reply is owned until freed.
    unsafe {
        let ptr = pepper_voice_video(handle, cmd.as_ptr());
        assert!(!ptr.is_null(), "rejected {op}");
        let value = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).unwrap();
        pepper_iroh_free(ptr);
        value
    }
}

pub(super) fn enable(handle: u64) {
    assert_eq!(control(handle, json!({"op":"enable"}))["ok"], true);
}

// Opposite colors per track, alternating on every sample so a repeated or
// misrouted picture cannot pass just because the right source is advertised.
fn picture(kind: u8, sample: u64) -> Vec<u8> {
    idr(if sample % 2 == 0 { kind } else { 3 - kind })
}

fn send(handle: u64, meta: Metadata, sample: u64) -> bool {
    let bytes = picture(meta.kind, sample);
    // SAFETY: both inputs stay live through the synchronous call.
    unsafe { pepper_voice_video_send(handle, &meta, bytes.as_ptr(), bytes.len()) }
}

const TRACKS: [&str; 2] = ["camera", "screen"];

fn receive(handle: u64, mut expected: [bool; 2], sample: u64) {
    let start = Instant::now();
    let mut frame = vec![0; 512 * 1024];
    let mut meta = Metadata::default();
    while expected.contains(&true) {
        // SAFETY: meta and the byte buffer are disjoint, writable and live.
        let len =
            unsafe { pepper_voice_video_read(handle, &mut meta, frame.as_mut_ptr(), frame.len()) };
        if len > 0 {
            assert!(matches!(meta.kind, 1 | 2));
            let slot = usize::from(meta.kind - 1);
            assert!(expected[slot], "unexpected picture on {}", TRACKS[slot]);
            expected[slot] = false;
            assert_eq!(&frame[..len], picture(meta.kind, sample));
            assert_eq!((meta.keyframe, meta.generation), (1, 1));
            assert_eq!((meta.width, meta.height), (16, 16));
            let mut status = json!({"op":"status"});
            if sample > 0 {
                assert_eq!(meta.timestamp_us, sample * 50_000);
                status["track"] = json!(TRACKS[slot]);
            }
            assert_eq!(control(handle, status)["remoteEpoch"], meta.epoch);
            continue;
        }
        assert!(start.elapsed() < Duration::from_secs(2), "missing frame");
        thread::sleep(STEP);
    }
}

#[derive(serde::Deserialize)]
struct Sample {
    local: [bool; 2],
    remote: [bool; 2],
    sample: u64,
}

pub(super) fn sequence(handle: u64, caller: bool) {
    let done = AtomicBool::new(false);
    thread::scope(|scope| {
        scope.spawn(|| tones(handle, caller, false, Some(&done)));
        let mut live: [Option<Metadata>; 2] = [None, None];
        loop {
            let request = read();
            let source = request.to_str().unwrap();
            assert!(pepper_voice_alive(handle));
            match source {
                "status" => {
                    reply(&control(handle, json!({"op":"status"})).to_string());
                    continue;
                }
                "source" => {
                    let op: Value = serde_json::from_slice(read().as_bytes()).unwrap();
                    let selected = op["track"].as_str();
                    let name = op["source"].as_str().unwrap();
                    let slot = TRACKS
                        .iter()
                        .position(|&t| t == selected.unwrap_or(name))
                        .unwrap_or_else(|| live.iter().position(Option::is_some).unwrap());
                    let result = control(handle, op.clone());
                    if name == "off" {
                        let prev = live[slot].take().unwrap();
                        assert!(!send(
                            handle,
                            Metadata {
                                timestamp_us: prev.timestamp_us + 1,
                                ..prev
                            },
                            0
                        ));
                    } else {
                        assert!(live[slot].is_none());
                        let meta = Metadata {
                            generation: 1,
                            epoch: result["epoch"].as_u64().unwrap(),
                            timestamp_us: result["epoch"].as_u64().unwrap() * 33_333,
                            width: 16,
                            height: 16,
                            kind: slot as u8 + 1,
                            keyframe: 1,
                        };
                        if selected.is_none() {
                            assert!(send(handle, meta, 0));
                        }
                        live[slot] = Some(meta);
                    }
                }
                "sample" => {
                    let Sample {
                        local,
                        remote,
                        sample,
                    } = serde_json::from_slice(read().as_bytes()).unwrap();
                    assert_eq!(live.map(|track| track.is_some()), local);
                    for meta in live.iter_mut().flatten() {
                        meta.timestamp_us = sample * 50_000;
                        assert!(send(handle, *meta, sample));
                    }
                    receive(handle, remote, sample);
                }
                "readCamera" => receive(handle, [true, false], 0),
                "readScreen" => receive(handle, [false, true], 0),
                "done" => {
                    assert!(live.iter().all(Option::is_none));
                    done.store(true, Ordering::Relaxed);
                    break;
                }
                _ => panic!("unknown visual request"),
            }
            reply("true");
        }
    });
}

// Both workers are already carrying audio on handles created for voice.
// Start capture only after the operator verifies the winner's foreground grant.
pub(super) fn upgrade(handle: u64, caller: bool) {
    assert_eq!(control(handle, json!({"op":"upgrade"}))["ok"], true);
    let started = Instant::now();
    while control(handle, json!({"op":"status"}))["ready"] != true {
        assert!(started.elapsed() < Duration::from_secs(5));
        thread::sleep(STEP);
    }
    let state = control(handle, json!({"op":"status"}));
    assert_eq!(state["local"], "off");
    let select = |source| {
        control(
            handle,
            json!({"op":"source","generation":1,"source":source}),
        )
    };
    let epoch = select("camera")["epoch"].as_u64().unwrap();
    let mut packet = vec![0u8; 512 * 1024];
    thread::scope(|scope| {
        let sound = scope.spawn(|| measure(handle, caller, false, None));
        for n in 1..=10 {
            let meta = Metadata {
                generation: 1,
                epoch,
                timestamp_us: n * 100_000,
                width: 16,
                height: 16,
                kind: 1,
                keyframe: 1,
            };
            // Alternate red and blue in opposite order. Each picture is an IDR.
            let color = if caller == (n % 2 == 0) { 1 } else { 2 };
            let bytes = idr(color);
            // SAFETY: buffers remain live throughout both synchronous ABI operations.
            assert!(unsafe { pepper_voice_video_send(handle, &meta, bytes.as_ptr(), bytes.len()) });
            let mut rx = Metadata::default();
            loop {
                let count = unsafe {
                    pepper_voice_video_read(handle, &mut rx, packet.as_mut_ptr(), packet.len())
                };
                if count > 0 {
                    assert_eq!(rx.timestamp_us, meta.timestamp_us);
                    assert_eq!(rx.kind, 1);
                    assert_eq!(&packet[..count], idr(3 - color));
                    break;
                }
                assert!(started.elapsed() < Duration::from_secs(8));
                thread::sleep(Duration::from_millis(2));
            }
            thread::sleep(Duration::from_millis(80));
        }
        let _ = select("off");
        reply(&sound.join().unwrap());
    });
}
