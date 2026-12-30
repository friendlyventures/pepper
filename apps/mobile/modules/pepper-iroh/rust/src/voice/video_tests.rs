use super::*;

// Synthetic 16x16 solid-blue x264 baseline, one IDR with parameter sets
// followed by one P picture. Decoder independently verified with FFmpeg.
const IDR: &[u8] = &[
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0a, 0xd9, 0x1e, 0xc0, 0x44, 0, 0, 3, 0, 4, 0, 0, 3, 0, 0xf2,
    0x3c, 0x48, 0x99, 0x20, 0, 0, 0, 1, 0x68, 0xcb, 0x83, 0xcb, 0x20, 0, 0, 1, 0x65, 0x88, 0x84, 4,
    0xbc, 0x46, 0x28, 0, 0x0c, 0xc4, 0xc7, 0, 1, 0x7d, 0x68, 0xe0, 0, 0x22, 0x43, 0x80,
];
const DELTA: &[u8] = &[0, 0, 0, 1, 0x41, 0x9a, 0x38, 9, 0x7a, 0x80];

fn info(h: u64) -> Value {
    serde_json::from_str(&video(h, r#"{"op":"status"}"#).unwrap()).unwrap()
}

fn select(h: u64, generation: u64, source: &str) -> Option<u64> {
    let json = json!({"op":"source","generation":generation,"source":source});
    serde_json::from_str::<Value>(&video(h, &json.to_string())?).ok()?["epoch"].as_u64()
}

#[test]
fn early_owner_acknowledges_a_late_peer_in_both_directions() {
    let _guard = DEVICES.lock().unwrap();
    for caller in [true, false] {
        let late = Device::new(caller);
        let early = Device::open(!caller, true);
        thread::scope(|s| {
            let other = s.spawn(|| early.connect(&late));
            assert!(late.connect(&early));
            assert!(other.join().unwrap());
        });
        assert_eq!(info(early.0)["ready"], false);
        assert!(select(early.0, 1, "camera").is_none());
        assert!(video(late.0, r#"{"op":"upgrade"}"#).is_some());
        wait(|| info(late.0)["ready"] == true && info(early.0)["ready"] == true);
        assert_eq!(info(late.0)["local"], "off");
        assert_eq!(info(early.0)["local"], "off");
        assert!(select(late.0, 1, "screen").is_some());
        wait(|| info(early.0)["remote"] == "screen");
        assert!(video(late.0, r#"{"op":"detach"}"#).is_some());
        assert!(select(late.0, 1, "camera").is_none());
        audio(&late, &early);
    }
}

#[test]
fn late_video_requires_both_owners_and_keeps_audio() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let upgrade = r#"{"op":"upgrade"}"#;
    assert!(video(a.0, upgrade).is_none());
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    assert!(video(a.0, upgrade).is_some());
    audio(&a, &b);
    assert_eq!(info(a.0)["ready"], false);
    assert!(select(a.0, 1, "camera").is_none());
    assert!(video(b.0, upgrade).is_some());
    wait(|| info(a.0)["ready"] == true && info(b.0)["ready"] == true);
    for (from, to, kind, source) in [(a.0, b.0, 1, "camera"), (b.0, a.0, 2, "screen")] {
        assert_eq!(info(from)["local"], "off");
        let frame = Metadata {
            generation: 1,
            epoch: select(from, 1, source).unwrap(),
            timestamp_us: 1,
            width: 16,
            height: 16,
            kind,
            keyframe: 1,
        };
        assert!(video_send(from, frame, IDR));
        wait(|| video_read(to).is_some_and(|(m, bytes)| m.kind == kind && bytes == IDR));
        assert!(video(from, upgrade).is_some());
        assert_eq!(info(from)["local"], source);
        assert!(select(from, 1, "off").is_some());
        wait(|| info(to)["remote"] == "off");
        assert!(!video_send(from, frame, IDR));
    }
    let _approved = trial([a.0, b.0], 1, 1);
    replace([a.0, b.0], 2);
    wait(|| {
        [a.0, b.0]
            .iter()
            .all(|&h| info(h)["generation"] == 2 && info(h)["ready"] == true)
    });
    assert!(select(b.0, 2, "screen").is_some());
    command(a.0, json!({"op":"directRevoke","generation":2})).unwrap();
    wait(|| {
        status(a.0) == 1
            && status(b.0) == 1
            && info(a.0)["ready"] == false
            && info(b.0)["ready"] == false
    });
    assert!(select(a.0, 2, "camera").is_none());
    audio(&a, &b);
    replace([a.0, b.0], 3);
    wait(|| info(a.0)["ready"] == true && info(b.0)["ready"] == true);
    assert_eq!(info(b.0)["local"], "off");
    assert!(select(a.0, 3, "camera").is_some());
    assert!(video(a.0, r#"{"op":"detach"}"#).is_some());
    assert_eq!(info(a.0)["ready"], false);
    assert!(select(a.0, 3, "screen").is_none());
    audio(&a, &b);
}

#[test]
fn video_is_opt_in_and_retires_before_voice_fallback() {
    let _guard = DEVICES.lock().unwrap();
    let legacy = Device::new(true);
    assert!(video(legacy.0, r#"{"op":"enable"}"#).is_none());
    assert!(select(legacy.0, 1, "camera").is_none());
    drop(legacy);

    let a = Device::open(true, true);
    let b = Device::open(false, true);
    let handles = [a.0, b.0];
    assert!(select(a.0, 1, "screen").is_none());
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    wait(|| handles.iter().all(|&h| info(h)["ready"] == true));
    assert_eq!(info(b.0)["remote"], "off");
    let camera = Metadata {
        generation: 1,
        epoch: select(a.0, 1, "camera").unwrap(),
        timestamp_us: 1,
        width: 16,
        height: 16,
        kind: 1,
        keyframe: 1,
    };
    wait(|| info(b.0)["remote"] == "camera");
    assert!(!video_send(
        a.0,
        Metadata {
            keyframe: 0,
            ..camera
        },
        DELTA
    ));
    assert!(!video_send(a.0, camera, DELTA));
    assert!(unsafe { pepper_voice_video_send(a.0, &camera, IDR.as_ptr(), IDR.len()) });
    let mut out = vec![0; 512 * 1024];
    let mut received = Metadata::default();
    wait(|| {
        let len =
            unsafe { pepper_voice_video_read(b.0, &mut received, out.as_mut_ptr(), out.len()) };
        len == IDR.len()
    });
    assert_eq!(&out[..IDR.len()], IDR);
    assert_eq!(received.epoch, info(b.0)["remoteEpoch"]);
    assert_eq!(
        (received.generation, received.kind, received.timestamp_us),
        (1, 1, 1)
    );
    let delta = Metadata {
        keyframe: 0,
        timestamp_us: 33_334,
        ..camera
    };
    assert!(video_send(a.0, delta, DELTA));
    wait(|| video_read(b.0).is_some_and(|(_, bytes)| bytes == DELTA));
    assert!(video(b.0, r#"{"op":"keyframe","generation":1}"#).is_some());
    wait(|| info(a.0)["keyframe"] == true);
    // Stalling the decoder cannot grow a backlog or hand off stale deltas.
    assert!(video_send(
        a.0,
        Metadata {
            timestamp_us: 66_667,
            ..camera
        },
        IDR
    ));
    wait(|| visual::pending(b.0) == 1);
    assert!(video_send(
        a.0,
        Metadata {
            timestamp_us: 100_000,
            ..delta
        },
        DELTA
    ));
    wait(|| visual::pending(b.0) == 2);
    for i in 2..=3 {
        assert!(video_send(
            a.0,
            Metadata {
                timestamp_us: 66_667 + i * 33_333,
                ..delta
            },
            DELTA
        ));
    }
    wait(|| visual::pending(b.0) == 4);
    assert!(video_send(
        a.0,
        Metadata {
            timestamp_us: 200_000,
            ..delta
        },
        DELTA
    ));
    wait(|| visual::pending(b.0) == 0 && info(a.0)["keyframe"] == true);
    assert!(select(a.0, 1, "paused").is_some());
    wait(|| info(b.0)["remote"] == "paused");
    assert!(!video_send(a.0, camera, IDR));
    let screen = Metadata {
        kind: 2,
        epoch: select(a.0, 1, "screen").unwrap(),
        ..camera
    };
    assert!(!video_send(a.0, Metadata { kind: 2, ..camera }, IDR));
    assert!(video_send(a.0, screen, IDR));
    wait(|| visual::pending(b.0) == 1);
    assert!(select(a.0, 1, "off").is_some());
    wait(|| info(b.0)["remote"] == "off");
    assert!(video_read(b.0).is_none());

    let _approved = trial(handles, 1, 1);
    replace(handles, 2);
    wait(|| {
        handles
            .iter()
            .all(|&h| info(h)["generation"] == 2 && info(h)["ready"] == true)
    });
    assert!(select(a.0, 1, "screen").is_none());
    let active = Metadata {
        generation: 2,
        epoch: select(a.0, 2, "screen").unwrap(),
        ..screen
    };
    assert!(video_send(a.0, active, IDR));
    wait(|| video_read(b.0).is_some_and(|(m, _)| m.generation == 2 && m.kind == 2));
    audio(&a, &b);
    command(a.0, json!({"op":"directRevoke","generation":2})).unwrap();
    wait(|| {
        handles
            .iter()
            .all(|&h| status(h) == 1 && info(h)["ready"] == false)
    });
    assert!(!video_send(a.0, active, IDR));
    assert!(select(a.0, 2, "camera").is_none());
    audio(&a, &b);
    replace(handles, 3);
    wait(|| {
        handles
            .iter()
            .all(|&h| info(h)["generation"] == 3 && info(h)["ready"] == true)
    });
    assert_eq!(info(a.0)["local"], "off");
    assert_eq!(info(b.0)["remote"], "off");
    assert!(!video_send(a.0, active, IDR));
}

#[test]
fn retired_screen_requests_fresh_direct_without_dropping_audio_or_republishing() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::open(true, true);
    let b = Device::open(false, true);
    let handles = [a.0, b.0];
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    wait(|| handles.iter().all(|&h| info(h)["ready"] == true));
    let screen = Metadata {
        generation: 1,
        epoch: select(a.0, 1, "screen").unwrap(),
        timestamp_us: 1,
        width: 16,
        height: 16,
        kind: 2,
        keyframe: 1,
    };
    wait(|| info(b.0)["remote"] == "screen");
    assert!(video_send(a.0, screen, IDR));
    wait(|| video_read(b.0).is_some_and(|(_, data)| data == IDR));

    // Only the receiver retires its track. The caller must still learn to
    // renegotiate even when both devices continue to exchange direct audio.
    visual::retire(b.0);
    wait(|| handles.iter().all(|&h| info(h)["ready"] == false));
    audio(&a, &b);
    for h in handles {
        assert!(alive(h));
        assert_eq!(status(h), 0);
        assert_eq!(direct(h), "lost");
    }

    replace(handles, 2);
    wait(|| handles.iter().all(|&h| info(h)["ready"] == true));
    for h in handles {
        let state = info(h);
        assert_eq!(state["generation"], 2);
        assert_eq!(state["local"], "off");
        assert_eq!(state["remote"], "off");
    }
    assert!(!video_send(a.0, screen, IDR));
    let fresh = Metadata {
        generation: 2,
        epoch: select(a.0, 2, "screen").unwrap(),
        ..screen
    };
    wait(|| info(b.0)["remote"] == "screen");
    assert!(video_send(a.0, fresh, IDR));
    wait(|| video_read(b.0).is_some_and(|(m, data)| m.generation == 2 && data == IDR));
    audio(&a, &b);
}

#[test]
fn static_share_keeps_the_first_picture_across_decoder_attach_but_not_reshare() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::open(true, true);
    let b = Device::open(false, true);
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    wait(|| info(a.0)["ready"] == true && info(b.0)["ready"] == true);
    let first = Metadata {
        generation: 1,
        epoch: select(a.0, 1, "screen").unwrap(),
        timestamp_us: 1,
        width: 16,
        height: 16,
        kind: 2,
        keyframe: 1,
    };
    assert!(video_send(a.0, first, IDR));
    wait(|| visual::pending(b.0) == 1);
    let previous = info(b.0)["remoteEpoch"].clone();
    // A newly attached decoder asks for an IDR before its first pull.
    assert!(video(b.0, r#"{"op":"keyframe","generation":1}"#).is_some());
    assert!(video_read(b.0).is_some_and(|(meta, bytes)| meta.epoch == previous && bytes == IDR));
    assert!(video_send(
        a.0,
        Metadata {
            timestamp_us: 2,
            ..first
        },
        IDR
    ));
    wait(|| visual::pending(b.0) == 1);
    assert!(select(a.0, 1, "off").is_some());
    let next = select(a.0, 1, "screen").unwrap();
    wait(|| info(b.0)["remoteEpoch"] != previous && info(b.0)["remote"] == "screen");
    assert!(video_read(b.0).is_none());
    assert!(!video_send(
        a.0,
        Metadata {
            timestamp_us: 3,
            ..first
        },
        IDR
    ));
    assert!(video_send(
        a.0,
        Metadata {
            epoch: next,
            ..first
        },
        IDR
    ));
    wait(|| video_read(b.0).is_some_and(|(meta, data)| meta.epoch != previous && data == IDR));
}

#[test]
fn pulling_a_stalled_screen_retries_an_unanswered_repair() {
    use pepper_relays::voice::video::{Event, Frame as Picture, Kind, Source};
    let _guard = DEVICES.lock().unwrap();
    let receiver = Device::open(false, true);
    RUNTIME.as_ref().unwrap().block_on(async {
        let source =
            VoiceEndpoint::bind_video_loopback(ID.to_str().unwrap(), 1, Duration::from_secs(5))
                .await
                .unwrap();
        let offer = Offer::encode(&source.addr()).unwrap();
        let (peer, addr) = Offer::parse(receiver.1.as_bytes()).unwrap();
        let call = lookup(receiver.0).unwrap();
        let (connection, connected) = tokio::join!(
            source.connect(Role::Caller, peer, addr),
            call.connect(offer.as_bytes(), false)
        );
        connected.unwrap();
        let connection = connection.unwrap();
        let mut camera = connection.start_video().unwrap();
        let mut track = camera.take_screen().unwrap();
        assert_eq!(camera.recv().await.unwrap(), Event::Ready);
        assert_eq!(track.recv().await.unwrap(), Event::Ready);
        track.set_source(Source::Live(Kind::Screen)).unwrap();
        wait(|| info(receiver.0)["remote"] == "screen");
        assert!(video(receiver.0, r#"{"op":"keyframe","generation":1}"#).is_some());
        assert_eq!(track.recv().await.unwrap(), Event::KeyframeRequested);
        // The encoder missed the first request and the screen no longer changes.
        let repair = timeout(Duration::from_millis(1500), async {
            loop {
                assert!(video_read(receiver.0).is_none());
                tokio::select! {
                    result = track.recv() => return result.unwrap(),
                    _ = sleep(Duration::from_millis(15)) => {},
                }
            }
        })
        .await
        .expect("no second request while the decoder waited");
        assert_eq!(repair, Event::KeyframeRequested);
        track
            .send(Picture {
                kind: Kind::Screen,
                width: 16,
                height: 16,
                timestamp_us: 1,
                keyframe: true,
                data: IDR.to_vec(),
            })
            .unwrap();
        wait(|| video_read(receiver.0).is_some_and(|(m, bytes)| m.keyframe == 1 && bytes == IDR));

        // The restored still must not become a periodic screen grab.
        let quiet = timeout(Duration::from_millis(750), async {
            loop {
                assert!(video_read(receiver.0).is_none());
                tokio::select! {
                    result = track.recv() => return result,
                    audio = connection.recv() => connection.send(&audio.unwrap()).unwrap(),
                    _ = sleep(Duration::from_millis(15)) => {},
                }
            }
        })
        .await;
        assert!(quiet.is_err(), "unexpected video feedback: {quiet:?}");
    });
}

// Exercise real authenticated control datagrams without changing the source,
// echoing input into a local preview or requiring hardware frames.
#[test]
fn receiver_saver_reaches_only_the_live_camera_generation() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::open(true, true);
    let b = Device::open(false, true);
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    wait(|| [a.0, b.0].iter().all(|&h| info(h)["ready"] == true));
    let request = |h, generation, mode, send| -> Option<Value> {
        let request = json!({"op":"quality", "generation":generation, "mode":mode, "send":send,
            "receive":31, "pressure":false, "presented":0});
        serde_json::from_str(&video(h, &request.to_string())?).ok()
    };
    assert!(request(a.0, 2, "hd", 31).is_none());
    assert!(request(a.0, 1, "hd", 32).is_none());
    assert_eq!(request(a.0, 1, "hd", 31).unwrap()["tier"], 1);
    assert_eq!(info(a.0)["local"], "off");
    let epoch = select(a.0, 1, "camera").unwrap();
    wait(|| info(b.0)["remote"] == "camera");
    wait(|| {
        request(b.0, 1, "save", 0).unwrap();
        request(a.0, 1, "hd", 31).unwrap()["bitrate"] == 500_000
    });
    assert_eq!(info(a.0)["epoch"], epoch);
    assert_eq!(info(b.0)["local"], "off");
    audio(&a, &b);
}

// Two live senders in both directions. Separate timestamps and distinct
// audio frequencies catch crossed streams and accidental local echo.
#[test]
fn camera_and_screen_are_independent_through_duplex_audio() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::open(true, true);
    let b = Device::open(false, true);
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    let peers = [a.0, b.0];
    wait(|| peers.iter().all(|&h| info(h)["ready"] == true));
    let lane = |h, track: &str| -> Value {
        let req = json!({"op":"status","track":track});
        serde_json::from_str(&video(h, &req.to_string()).unwrap()).unwrap()
    };
    let set = |h, track: &str, source: &str| -> Option<u64> {
        let req = json!({"op":"source","generation":1,"track":track,"source":source});
        serde_json::from_str::<Value>(&video(h, &req.to_string())?).ok()?["epoch"].as_u64()
    };
    let epochs = peers.map(|h| {
        assert_eq!(info(h)["dual"], true);
        let camera = set(h, "camera", "camera").unwrap();
        let screen = set(h, "screen", "screen").unwrap();
        assert_ne!(camera, screen);
        assert!(set(h, "screen", "camera").is_none());
        assert_eq!(info(h)["local"], "screen");
        assert_eq!(info(h)["localCamera"], true);
        [camera, screen]
    });
    wait(|| {
        peers
            .iter()
            .all(|&h| info(h)["remote"] == "screen" && info(h)["remoteCamera"] == true)
    });
    let remote =
        peers.map(|h| ["camera", "screen"].map(|k| lane(h, k)["remoteEpoch"].as_u64().unwrap()));
    let frame = |kind, epoch, timestamp_us| Metadata {
        generation: 1,
        epoch,
        timestamp_us,
        width: 16,
        height: 16,
        kind,
        keyframe: 1,
    };
    assert!(!video_send(a.0, frame(2, epochs[0][0], 1), IDR));

    let frequencies = [600., 900.];
    let inputs = frequencies.map(tone);
    let mut speech = [0; 2];
    let mut frames = [[0; 2]; 2];
    let start = Instant::now();
    for tick in 0..100 {
        thread::sleep(
            (start + Duration::from_millis(tick * 5)).saturating_duration_since(Instant::now()),
        );
        for (i, h) in peers.into_iter().enumerate() {
            if tick % 4 == 0 {
                capture(h, &inputs[i]);
            }
            if tick % 8 == 0 {
                for (k, epoch) in epochs[i].into_iter().enumerate() {
                    let timestamp = tick * 5000 + 10 * i as u64 + k as u64 + 1;
                    assert!(video_send(h, frame(k as u8 + 1, epoch, timestamp), IDR));
                }
            }
            if playout(h).is_some_and(|samples| amplitude(&samples, frequencies[1 - i]) > 1000.) {
                speech[i] += 1;
            }
            while let Some((meta, data)) = video_read(h) {
                let k = usize::from(meta.kind - 1);
                assert_eq!(meta.epoch, remote[i][k]);
                assert_eq!(meta.timestamp_us % 100, 10 * (1 - i) as u64 + k as u64 + 1);
                assert_eq!(data, IDR);
                frames[i][k] += 1;
            }
        }
    }
    eprintln!("duplex Opus tones /25 {speech:?}, camera+screen IDRs /13 {frames:?}");
    assert!(speech.into_iter().all(|n| n > 14));
    assert!(frames.into_iter().flatten().all(|n| n >= 8));

    // A selective stop must keep the sibling's epoch, decoder and delta
    // chain. The other side makes the opposite choice.
    set(a.0, "screen", "off").unwrap();
    set(b.0, "camera", "off").unwrap();
    wait(|| info(b.0)["remote"] == "camera" && info(a.0)["remoteCamera"] == false);
    for (i, h) in peers.into_iter().enumerate() {
        let k = ["camera", "screen"][i];
        assert_eq!(info(h)["local"], k);
        assert_eq!(lane(h, k)["epoch"], epochs[i][i]);
        assert!(!video_send(
            h,
            frame(2 - i as u8, epochs[i][1 - i], 600000),
            IDR
        ));
        let mut delta = frame(i as u8 + 1, epochs[i][i], 600000);
        delta.keyframe = 0;
        assert!(video_send(h, delta, DELTA));
        wait(|| {
            video_read(peers[1 - i])
                .is_some_and(|(m, data)| m.epoch == remote[1 - i][i] && data == DELTA)
        });
    }
    // Restart a camera only by a fresh explicit command. Legacy Off must
    // tear down both, including all queued pictures.
    let next = set(b.0, "camera", "camera").unwrap();
    assert_ne!(next, epochs[1][0]);
    assert!(!video_send(b.0, frame(1, epochs[1][0], 700000), IDR));
    wait(|| info(a.0)["remoteCamera"] == true);
    let repair = json!({"op":"keyframe","generation":1,"track":"screen"});
    assert!(video(a.0, &repair.to_string()).is_some());
    wait(|| lane(b.0, "screen")["keyframe"] == true);
    set(b.0, "screen", "paused").unwrap();
    wait(|| info(a.0)["remote"] == "camera");
    assert_eq!(lane(b.0, "camera")["epoch"], next);
    assert!(video(a.0, &repair.to_string()).is_none());
    select(b.0, 1, "off").unwrap();
    wait(|| info(a.0)["remote"] == "off");
    assert!(video_read(a.0).is_none());
}
