use super::*;
use pepper_relays::voice::home::{DeviceIds, Grant, HomeListener};
use serde_json::{Value, json};
use tokio::sync::oneshot;

struct Trial {
    _listener: HomeListener,
    _stop: oneshot::Sender<()>,
    commands: [Value; 2],
}

fn command(handle: u64, request: Value) -> Option<Value> {
    let s = CString::new(request.to_string()).unwrap();
    let raw = unsafe { pepper_voice_home(handle, s.as_ptr()) };
    if raw.is_null() {
        return None;
    }
    let reply = unsafe { CStr::from_ptr(raw) }.to_owned();
    unsafe { crate::pepper_iroh_free(raw) };
    Some(serde_json::from_slice(reply.as_bytes()).unwrap())
}

fn status(handle: u64) -> Value {
    command(handle, json!({"op":"status"})).unwrap()["route"].clone()
}

fn wait(mut check: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(3);
    while !check() {
        assert!(Instant::now() < end, "timed out waiting for route");
        thread::sleep(Duration::from_millis(10));
    }
}

fn trial(handles: [u64; 2], slot: u8, generation: u64) -> Trial {
    let rt = RUNTIME.as_ref().unwrap();
    let (listener, addr) = rt.block_on(async {
        HomeListener::bind_loopback(iroh::SecretKey::generate())
            .await
            .unwrap()
    });
    let id = listener.id().to_string();
    let keys = handles.map(|h| {
        let prepare = json!({"op":"prepare","slot":slot,"generation":generation,"listener":id});
        let ids = command(h, prepare.clone()).unwrap();
        assert_eq!(command(h, prepare), Some(ids.clone()));
        ids
    });
    let peers = keys.each_ref().map(|key| DeviceIds {
        leg: endpoint_id(key["leg"].as_str().unwrap()).unwrap(),
        media: endpoint_id(key["media"].as_str().unwrap()).unwrap(),
    });
    let grant = Grant::new(
        listener.id(),
        ID.to_str().unwrap(),
        generation,
        peers,
        tokio::time::Instant::now() + Duration::from_secs(20),
        128 * 1024,
    )
    .unwrap();
    let admitted = listener.admit(grant).unwrap();
    let (stop, rx) = oneshot::channel();
    rt.spawn(admitted.run(rx));
    let commands = [0, 1].map(|i| {
        let cmd = json!({
            "op":"allow", "slot":slot, "generation":generation, "listener":id,
            "peer":keys[1-i], "addresses":addr.ip_addrs().collect::<Vec<_>>(), "ttlMs":10000
        });
        assert_eq!(command(handles[i], cmd.clone()), Some(json!({"ok":true})));
        cmd
    });
    Trial {
        _listener: listener,
        _stop: stop,
        commands,
    }
}

fn block_direct(caller: &Device, answerer: &Device) {
    let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let (peer, _) = Offer::parse(answerer.1.as_bytes()).unwrap();
    let remote =
        Offer::encode(&EndpointAddr::new(peer).with_ip_addr(socket.local_addr().unwrap())).unwrap();
    thread::scope(|s| {
        let answer = s.spawn(|| answerer.connect(caller));
        assert!(connect(caller.0, &remote));
        assert!(answer.join().unwrap());
    });
}

fn audio(a: &Device, b: &Device) {
    let input = tone(600.);
    let mut matches = 0;
    // Follow the device pump cadence. Capture blocks are 20 ms, playout
    // polls every 5 ms so callback phase cannot hide a decoded block.
    let start = Instant::now();
    let mut amplitudes = Vec::new();
    for tick in 0..100 {
        thread::sleep(
            (start + Duration::from_millis(tick * 5)).saturating_duration_since(Instant::now()),
        );
        if tick % 4 == 0 {
            a.exchange(&input);
        }
        if let Some(frame) = playout(b.0) {
            let amp = amplitude(&frame, 600.);
            amplitudes.push(amp as usize);
            if amp > 1000. {
                matches += 1;
            }
        }
    }
    assert!(
        matches > 14,
        "decoded {matches}/25 remote tone frames: {amplitudes:?}"
    );
}

#[test]
fn single_codec_moves_between_two_approved_homes_expires_and_recovers() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let handles = [a.0, b.0];
    let trials = [trial(handles, 1, 1), trial(handles, 2, 1)];
    assert_eq!(status(a.0), Value::Null);
    let start = Instant::now();
    block_direct(&a, &b);
    let first = status(a.0).as_u64().unwrap() as usize;
    eprintln!("Home {first} connected in {:?}", start.elapsed());
    assert!(matches!(first, 1 | 2));
    audio(&a, &b);
    let switch = Instant::now();
    for (i, h) in handles.into_iter().enumerate() {
        let cmd = json!({"op":"revoke","slot":first,"generation":1});
        assert!(command(h, cmd).is_some());
        assert!(command(h, trials[first - 1].commands[i].clone()).is_none());
    }
    let other = 3 - first;
    wait(|| handles.iter().all(|&h| status(h) == other));
    eprintln!("Home switch {:?}", switch.elapsed());
    audio(&a, &b);
    for (i, h) in handles.into_iter().enumerate() {
        let mut cmd = trials[other - 1].commands[i].clone();
        cmd["ttlMs"] = json!(15001);
        assert!(command(h, cmd.clone()).is_none());
        cmd["ttlMs"] = json!(80);
        assert!(command(h, cmd).is_some());
    }
    wait(|| handles.iter().all(|&h| status(h).is_null() && !alive(h)));
    assert!(command(a.0, trials[other - 1].commands[0].clone()).is_none());
    // The codec stays alive, advancing timestamps while consent is absent.
    thread::sleep(Duration::from_millis(2100));
    let _recovered = trial(handles, 1, 2);
    wait(|| handles.iter().all(|&h| status(h) == 1 && alive(h)));
    audio(&a, &b);
    close(a.0);
    assert!(command(a.0, json!({"op":"status"})).is_none());
}

#[test]
fn direct_wins_with_a_home_ready_and_survives_its_revocation() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let handles = [a.0, b.0];
    let trial = trial(handles, 1, 1);
    wait(|| {
        handles.iter().all(|h| {
            lookup(*h).unwrap().homes.leases()[0]
                .as_ref()
                .is_some_and(|l| l.ready())
        })
    });
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    assert_eq!(status(a.0), 0);
    audio(&a, &b);
    drop(trial);
    audio(&a, &b);
    assert_eq!(status(a.0), 0);
}

#[test]
fn home_negotiation_can_follow_an_early_direct_refusal() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let (refuser, _, _) = observer();
    let (peer, _) = Offer::parse(b.1.as_bytes()).unwrap();
    let remote = Offer::encode(
        &EndpointAddr::new(peer).with_ip_addr(*refuser.addr().ip_addrs().next().unwrap()),
    )
    .unwrap();
    let _active = thread::scope(|s| {
        let caller = s.spawn(|| connect(a.0, &remote));
        let answer = s.spawn(|| b.connect(&a));
        RUNTIME.as_ref().unwrap().block_on(async {
            timeout(Duration::from_secs(2), refuser.accept())
                .await
                .unwrap()
                .unwrap()
                .refuse();
        });
        thread::sleep(Duration::from_millis(100));
        assert!(!caller.is_finished());
        let active = trial([a.0, b.0], 1, 1);
        assert!(caller.join().unwrap() && answer.join().unwrap());
        active
    });
    assert_eq!(status(a.0), 1);
    audio(&a, &b);
}

#[test]
fn late_direct_handshake_replaces_the_home_without_restarting_audio() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let _trial = trial([a.0, b.0], 1, 1);
    let rt = RUNTIME.as_ref().unwrap();
    // Isolated, closed pair of loopback sockets. Hold the direct handshake
    // packets until the call is playing, then release them on the same path.
    let socket = rt.block_on(async { tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap() });
    let (_, caller) = Offer::parse(a.1.as_bytes()).unwrap();
    let (peer, answer) = Offer::parse(b.1.as_bytes()).unwrap();
    let src = *caller.ip_addrs().next().unwrap();
    let dst = *answer.ip_addrs().next().unwrap();
    let remote =
        Offer::encode(&EndpointAddr::new(peer).with_ip_addr(socket.local_addr().unwrap())).unwrap();
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(connect(a.0, &remote));
        assert!(answer.join().unwrap());
    });
    assert_eq!(status(a.0), 1);
    audio(&a, &b);
    let pipe = rt.spawn(async move {
        let mut buf = [0; 65536];
        while let Ok((n, from)) = socket.recv_from(&mut buf).await {
            let to = if from == src {
                dst
            } else if from == dst {
                src
            } else {
                continue;
            };
            if socket.send_to(&buf[..n], to).await.is_err() {
                break;
            }
        }
    });
    let start = Instant::now();
    wait(|| status(a.0) == 0 && status(b.0) == 0);
    eprintln!("Return to direct {:?}", start.elapsed());
    audio(&a, &b);
    pipe.abort();
}

fn direct(handle: u64) -> Value {
    let info = command(handle, json!({"op":"status"})).unwrap();
    assert_eq!(info["retry"], 1);
    info["direct"].clone()
}

fn replace(handles: [u64; 2], generation: u64) {
    let offers = handles.map(|handle| {
        command(
            handle,
            json!({"op":"directPrepare","generation":generation}),
        )
        .unwrap()
    });
    assert_ne!(offers[0]["id"], offers[1]["id"]);
    for (i, h) in handles.into_iter().enumerate() {
        assert_eq!(
            command(
                h,
                json!({"op":"directAllow","generation":generation,"remote":offers[1-i]})
            ),
            Some(json!({"ok":true}))
        );
    }
    wait(|| {
        handles
            .iter()
            .all(|h| status(*h) == 0 && direct(*h) == "up" && alive(*h))
    });
}

#[test]
fn fresh_direct_generation_recovers_hard_close_without_a_home() {
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let handles = [a.0, b.0];
    assert_eq!(direct(a.0), "pending");
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    replace(handles, 2);
    audio(&a, &b);
    // Drop one end only. The remote must see the hard QUIC close, remain
    // reachable by the controller, and reject stale prepare and allow calls.
    let revoke = json!({"op":"directRevoke","generation":2});
    assert!(command(a.0, revoke.clone()).is_some());
    wait(|| {
        handles
            .iter()
            .all(|h| status(*h).is_null() && direct(*h) == "lost" && !alive(*h))
    });
    for generation in [1, 2, 10001] {
        assert!(command(a.0, json!({"op":"directPrepare","generation":generation})).is_none());
    }
    thread::sleep(Duration::from_millis(2100));
    let start = Instant::now();
    replace(handles, 3);
    eprintln!("Direct generation 3 after hard loss {:?}", start.elapsed());
    assert!(command(a.0, revoke).is_none());
    audio(&a, &b);
}

#[test]
fn pending_retry_proof_and_revoke_leave_home_audio_running() {
    use pepper_relays::voice::observation::Permit;
    let _guard = DEVICES.lock().unwrap();
    let a = Device::new(true);
    let b = Device::new(false);
    let handles = [a.0, b.0];
    let _home = trial(handles, 1, 1);
    block_direct(&a, &b);
    let prepare = json!({"op":"directPrepare","generation":2});
    let offer = command(a.0, prepare.clone()).unwrap();
    let (listener, paired, addr) = observer();
    let id = endpoint_id(offer["id"].as_str().unwrap()).unwrap();
    let permit = Permit::new(id, tokio::time::Instant::now() + Duration::from_secs(5));
    let rt = RUNTIME.as_ref().unwrap();
    let server = rt.spawn(async move {
        let session = listener.accept().await.unwrap().await.unwrap();
        let report = permit.observe(&session).unwrap();
        (listener, session, Offer::encode(&report).unwrap())
    });
    let probe = json!({"op":"directProbe","generation":2,"paired":paired.to_str().unwrap(),"home":serde_json::from_slice::<Value>(addr.as_bytes()).unwrap()});
    assert!(command(a.0, probe.clone()).is_some());
    let (_l, _s, report) = rt.block_on(server).unwrap();
    let confirm = json!({"op":"directConfirm","generation":2,"paired":paired.to_str().unwrap(),"report":serde_json::from_str::<Value>(&report).unwrap()});
    assert_eq!(command(a.0, confirm.clone()), Some(offer));
    assert!(command(a.0, confirm).is_none());
    assert!(command(a.0, json!({"op":"directRevoke","generation":2})).is_some());
    assert!(command(a.0, prepare).is_none());
    assert_eq!(status(a.0), 1);
    audio(&a, &b);
    // Replacing a pending generation must interrupt the stale probe
    // without touching the active media route or the new offer.
    let (silent, paired, addr) = observer();
    command(a.0, json!({"op":"directPrepare","generation":3})).unwrap();
    let pending = json!({"op":"directProbe","generation":3,"paired":paired.to_str().unwrap(),"home":serde_json::from_slice::<Value>(addr.as_bytes()).unwrap()});
    thread::scope(|s| {
        let probe = s.spawn(|| command(a.0, pending));
        let _held = rt.block_on(async {
            timeout(Duration::from_secs(1), silent.accept())
                .await
                .unwrap()
                .unwrap()
        });
        let start = Instant::now();
        command(a.0, json!({"op":"directPrepare","generation":4})).unwrap();
        assert!(probe.join().unwrap().is_none());
        assert!(start.elapsed() < Duration::from_millis(400));
        assert!(command(a.0, json!({"op":"directRevoke","generation":3})).is_none());
        assert_eq!(status(a.0), 1);
    });
    // Expire the fourth generation with no peer answer. The worker
    // polls via try_lock, so allow a missed tick under contention.
    let call = lookup(a.0).unwrap();
    wait(|| {
        call.retry.take(Instant::now() + Duration::from_secs(16));
        command(a.0, json!({"op":"directPrepare","generation":4})).is_none()
    });
    assert_eq!(status(a.0), 1);
    let start = Instant::now();
    replace(handles, 5);
    eprintln!("New direct generation while on home {:?}", start.elapsed());
    audio(&a, &b);
}

#[path = "video_tests.rs"]
mod video_tests;
