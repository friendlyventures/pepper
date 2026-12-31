use super::super::tests::DEVICES;
use super::*;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

const ID: &str = "aa07905b-d3b8-47e4-a991-a5172212058c";
const EVENT: &str = "ffc6418c-7178-4c76-9bd0-5467d8d39686";

struct Node {
    requests: mpsc::UnboundedReceiver<(Value, oneshot::Sender<Value>)>,
    deadline: u64,
    event: String,
    h: u64,
}
impl Drop for Node {
    fn drop(&mut self) {
        close(self.h);
    }
}

impl Node {
    fn open(ttl: u64) -> Self {
        Self::try_open(ttl, EVENT).unwrap()
    }

    fn try_open(ttl: u64, event: &str) -> Option<Self> {
        let (tx, requests) = mpsc::unbounded_channel();
        let paired = iroh::SecretKey::from_bytes(&[7; 32]).public().to_string();
        let relays =
            pepper_relays::Relays::configured(vec!["http://127.0.0.1:1".parse().unwrap()]).unwrap();
        let mut owner =
            Owner::with_relays(&paired, &format!("ring1.{}", "f".repeat(64)), event, relays)
                .unwrap();
        owner.mock = Some(tx);
        let deadline = unix_ms() + ttl;
        let h = start(owner, deadline)?;
        Some(Self {
            event: event.to_owned(),
            requests,
            deadline,
            h,
        })
    }

    async fn expect(&mut self, action: &str) -> (Value, oneshot::Sender<Value>) {
        let (v, reply) = timeout(Duration::from_secs(3), self.requests.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(v["action"], action);
        if action != "resolve" {
            assert_eq!(v["id"], ID);
        }
        (v, reply)
    }

    fn snapshot(&self, connected: bool) -> Value {
        let peer = iroh::SecretKey::from_bytes(&[9; 32]).public().to_string();
        json!({"status":200,"body":{"version":1,"active":{
            "id":ID,"peer":peer,"direction":"incoming","mode":"voice","ringEvent":self.event,
            "state":if connected{"connected"}else{"ringing"},"startedAt":self.deadline-RING_MS,
            "answeredAt":connected.then(unix_ms),"expiresAt":if connected{unix_ms()+LEASE_MS}else{self.deadline},"signal":null
        }}})
    }
    fn video_offer(&self, connected: bool) -> Value {
        let mut page = self.snapshot(connected);
        page["body"]["active"]["mode"] = json!("video");
        page["body"]["callsRingVideo"] = json!(1);
        page
    }

    async fn wait(&self, phase: &str) {
        timeout(Duration::from_secs(2), async {
            loop {
                let raw = pepper_ring_status(self.h);
                assert!(!raw.is_null());
                let status: Value =
                    unsafe { serde_json::from_slice(CStr::from_ptr(raw).to_bytes()).unwrap() };
                unsafe { crate::pepper_iroh_free(raw) };
                if status["state"] == phase {
                    return;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap()
    }
}

#[test]
fn ringback_requires_verified_invite_visible_ui_and_node_support() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut old = Node::open(25_000);
        let mut unsupported = old.snapshot(false);
        // A field inside the invitation cannot substitute for the capability.
        unsupported["body"]["active"]["ringback"] = json!(true);
        old.expect("resolve").await.1.send(unsupported).unwrap();
        old.wait("ringing").await;
        assert!(pepper_ring_presented(old.h));
        let (_, _legacy_poll) = old.expect("sync").await;
        close(old.h);

        let mut node = Node::open(25_000);
        let (_, resolve) = node.expect("resolve").await;
        assert!(!pepper_ring_presented(node.h));
        let mut supported = node.snapshot(false);
        supported["body"]["callsRingback"] = json!(1);
        resolve.send(supported.clone()).unwrap();
        node.wait("ringing").await;
        assert!(!pepper_ring_presented(old.h));
        // Authenticated resolve alone has not triggered ringback.
        let (_, poll) = node.expect("sync").await;
        assert!(pepper_ring_presented(node.h));
        assert!(pepper_ring_presented(node.h));
        let (request, receipt) = node.expect("ringing").await;
        assert_eq!(request, json!({"action":"ringing","id":ID}));
        receipt.send(json!({"status":409})).unwrap();
        poll.send(supported).unwrap();
        let (_, _next_poll) = node.expect("sync").await;
        assert!(decline(node.h));
        assert!(!pepper_ring_presented(node.h));
        node.expect("decline")
            .await
            .1
            .send(json!({"status":200}))
            .unwrap();
    });
}

#[test]
fn stalled_presentation_receipt_does_not_delay_answer() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut node = Node::open(25_000);
        let mut supported = node.snapshot(false);
        supported["body"]["callsRingback"] = json!(1);
        node.expect("resolve").await.1.send(supported).unwrap();
        node.wait("ringing").await;
        assert!(pepper_ring_presented(node.h));
        let (_, receipt) = node.expect("ringing").await;
        assert!(answer(node.h));
        assert!(!pepper_ring_presented(node.h));
        let (_, accept) = timeout(Duration::from_millis(500), node.expect("accept"))
            .await
            .unwrap();
        assert!(receipt.is_closed());
        accept.send(json!({"status":403})).unwrap();
        node.wait("ended").await;
    });
}

#[test]
fn fresh_invite_allows_small_skew_without_extending_local_ringing() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        assert!(Node::try_open(0, EVENT).is_none());
        assert!(Node::try_open(36_000, EVENT).is_none());
        let mut node = Node::open(34_000);
        let s = session(node.h).unwrap();
        let local_limit = s.gate.wall + RING_MS;
        assert_eq!(s.gate.expires.load(SeqCst), local_limit);
        assert!(local_limit < node.deadline);
        node.expect("resolve")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        node.wait("ringing").await;
        node.expect("sync")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        let (_, next) = node.expect("sync").await;
        assert_eq!(s.gate.expires.load(SeqCst), local_limit);
        let mut tampered = node.snapshot(false);
        tampered["body"]["active"]["startedAt"] = json!(s.gate.wall);
        next.send(tampered).unwrap();
        node.wait("ended").await;
    });
}

#[test]
fn answer_preempts_a_stalled_ringing_poll_but_requires_node_confirmation() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut node = Node::open(25_000);
        node.expect("resolve")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        let (_, pending) = node.expect("sync").await;
        assert!(answer(node.h));
        let (_, confirm) = timeout(Duration::from_millis(500), node.expect("accept"))
            .await
            .unwrap();
        assert!(pending.is_closed());
        assert!(audio(node.h, true, false).is_none());
        confirm.send(json!({"status":403})).unwrap();
        node.wait("ended").await;
        assert!(CALLS.read().unwrap().is_empty());
    });
}

#[test]
fn ended_handle_does_not_own_next_invite_before_platform_close() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut expired = Node::open(25_000);
        let (_, reply) = expired.expect("resolve").await;
        assert!(Node::try_open(25_000, ID).is_none());
        reply
            .send(json!({"status":200,"body":{"version":1,"active":null}}))
            .unwrap();
        expired.wait("ended").await;
        assert!(!active());
        let mut next = Node::try_open(25_000, ID).unwrap();
        assert!(!answer(expired.h));
        close(expired.h);
        next.expect("resolve")
            .await
            .1
            .send(next.snapshot(false))
            .unwrap();
        next.wait("ringing").await;
    });
}

#[test]
fn slow_decline_cleanup_does_not_silence_rapid_redial() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut pending = Vec::new();
        for event in [EVENT, ID] {
            let mut node = Node::try_open(25_000, event).unwrap();
            node.expect("resolve")
                .await
                .1
                .send(node.snapshot(false))
                .unwrap();
            node.wait("ringing").await;
            assert!(decline(node.h));
            close(node.h);
            pending.push(node.expect("decline").await.1);
        }
        let mut latest = Node::try_open(25_000, "168f14e2-0dda-47fa-b625-cbcbe9f09712").unwrap();
        latest
            .expect("resolve")
            .await
            .1
            .send(latest.snapshot(false))
            .unwrap();
        latest.wait("ringing").await;
        assert!(pending.iter().all(|reply| !reply.is_closed()));
    });
}

#[test]
fn winning_answer_reconciles_lost_reply_and_requires_os_activation() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut node = Node::open(25_000);
        let h = node.h;
        let details = || serde_json::from_str::<Value>(&status(h).unwrap()).unwrap();
        assert!(details()["peer"].is_null());
        assert_eq!(details()["video"], false);
        assert!(pepper_ring_answer(h));
        assert!(!pepper_ring_answer(h));
        assert_eq!(pepper_ring_audio(h, true, false), 0);
        assert!(super::super::create(ID, true).is_none());
        assert!(group::create().is_none());
        node.expect("resolve")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        drop(node.expect("accept").await);
        assert_eq!(
            details()["peer"],
            node.snapshot(false)["body"]["active"]["peer"]
        );
        assert_eq!(details()["video"], false);
        node.expect("sync")
            .await
            .1
            .send(node.snapshot(true))
            .unwrap();
        node.expect("observe")
            .await
            .1
            .send(json!({"status":409}))
            .unwrap();
        let (offer, reply) = node.expect("signal").await;
        let mut peer = Call::new(ID, true);
        peer.upgradable = true;
        let caller = Arc::new(peer);
        let mut snapshot = node.snapshot(true);
        snapshot["body"]["active"]["signal"] =
            json!({"generation":1,"data":caller.offer().await.unwrap()});
        assert_eq!(pepper_ring_audio(h, true, false), 0);
        reply.send(snapshot).unwrap();
        caller
            .connect(offer["data"].as_str().unwrap().as_bytes(), false)
            .await
            .unwrap();
        // Either independent lane may reach the node first.
        for _ in 0..2 {
            let (req, reply) = timeout(Duration::from_secs(2), node.requests.recv())
                .await
                .unwrap()
                .unwrap();
            let response = match req["action"].as_str().unwrap() {
                "homes" => json!({"status":200,"body":{"version":1,"homes":[]}}),
                "lease" => node.snapshot(true),
                _ => panic!("unexpected request"),
            };
            reply.send(response).unwrap();
        }
        node.wait("connected").await;
        let pending = session(h)
            .unwrap()
            .state
            .lock()
            .unwrap()
            .voice
            .as_ref()
            .unwrap()
            .0;
        let upgrade = r#"{"op":"upgrade"}"#;
        assert!(super::super::video(pending, upgrade).is_none());
        let borrowed = pepper_ring_audio(h, true, false);
        assert_eq!(borrowed, pending);
        assert!(super::super::video(borrowed, upgrade).is_some());
        let camera = r#"{"op":"source","generation":1,"source":"camera"}"#;
        assert!(super::super::video(borrowed, camera).is_none());
        // The other device runs outside the one-winner registry. Simulate
        // its foreground authorization only after the audio call is active.
        visual::upgrade(&caller).unwrap();
        timeout(Duration::from_secs(2), async {
            while super::super::video(borrowed, camera).is_none() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(!super::super::mute(borrowed, false));
        let pcm = [100; SAMPLES];
        assert!(super::super::capture(borrowed, &pcm));
        assert_eq!(pepper_ring_audio(h, false, false), 0);
        assert!(!super::super::capture(borrowed, &pcm));
        assert!(super::super::video(borrowed, upgrade).is_none());
        assert!(super::super::video(borrowed, camera).is_none());
        assert_eq!(pepper_ring_audio(h, true, true), borrowed);
        // No network response or JS timer required to close a stale lease.
        session(h).unwrap().gate.expires.store(unix_ms(), SeqCst);
        assert!(!super::super::capture(borrowed, &pcm));
        assert!(super::super::video(borrowed, upgrade).is_none());
        node.wait("ended").await;
        assert!(lookup(borrowed).is_none());
        assert_eq!(pepper_ring_audio(h, true, false), 0);
        node.expect("end")
            .await
            .1
            .send(json!({"status":200}))
            .unwrap();
        caller.cancel.cancel();
    });
}

#[test]
fn no_invitation_authority_from_push_or_lost_race() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        for mismatch in ["ringEvent", "mode", "startedAt", "direction", "answeredAt"] {
            let mut node = Node::open(28_000);
            assert!(answer(node.h));
            let mut response = node.snapshot(false);
            response["body"]["active"][mismatch] = match mismatch {
                "startedAt" => json!(node.deadline - RING_MS + 1),
                "answeredAt" => json!(unix_ms()),
                "mode" => json!("video"),
                "direction" => json!("outgoing"),
                _ => json!(ID),
            };
            node.expect("resolve").await.1.send(response).unwrap();
            node.wait("ended").await;
            assert!(node.requests.try_recv().is_err());
        }
        let mut node = Node::open(28_000);
        node.expect("resolve")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        node.wait("ringing").await;
        assert!(answer(node.h));
        node.expect("accept")
            .await
            .1
            .send(json!({"status":409}))
            .unwrap();
        node.expect("sync")
            .await
            .1
            .send(json!({"status":200,"body":{"version":1,"active":null}}))
            .unwrap();
        node.wait("ended").await;
        assert!(audio(node.h, true, false).is_none());
        assert!(CALLS.read().unwrap().is_empty());
    });
}

#[test]
fn early_decline_survives_close_and_unresolved_ring_expires() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut node = Node::open(25_000);
        let (_, pending) = node.expect("resolve").await;
        assert!(pepper_ring_decline(node.h));
        pepper_ring_close(node.h);
        assert!(status(node.h).is_none());
        node.expect("resolve")
            .await
            .1
            .send(node.snapshot(false))
            .unwrap();
        assert!(pending.is_closed());
        node.expect("decline")
            .await
            .1
            .send(json!({"status":200}))
            .unwrap();
        let mut expiring = Node::open(200);
        let (_, pending) = expiring.expect("resolve").await;
        expiring.wait("ended").await;
        assert!(!answer(expiring.h));
        drop(pending);
    });
}

#[test]
fn video_offer_cannot_change_after_authenticated_resolution() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        let mut node = Node::open(25_000);
        assert!(answer(node.h));
        node.expect("resolve")
            .await
            .1
            .send(node.video_offer(false))
            .unwrap();
        let (request, reply) = node.expect("accept").await;
        assert_eq!(request, json!({"action":"accept","id":ID}));
        // Even a quick answer must retain the authenticated invitation
        // mode for CallKit. This is independent of the audio-only accept.
        let details: Value = serde_json::from_str(&status(node.h).unwrap()).unwrap();
        assert_eq!(details["video"], true);
        reply.send(node.snapshot(true)).unwrap();
        node.wait("ended").await;
        assert!(audio(node.h, true, false).is_none());
    });
}

#[test]
fn approved_home_then_caller_retry_keeps_one_activated_pump() {
    let _serial = DEVICES.lock().unwrap();
    RUNTIME.as_ref().unwrap().block_on(async {
        home_and_retry(false).await;
        home_and_retry(true).await;
    });
}

async fn home_and_retry(video: bool) {
    use pepper_relays::voice::home::{DeviceIds, Grant, HomeListener};
    let mut node = Node::open(25_000);
    let h = node.h;
    let (listener, addr) = HomeListener::bind_loopback(iroh::SecretKey::generate())
        .await
        .unwrap();
    let pin = listener.id().to_string();
    let caller = Arc::new(Call::new(ID, true));
    let page = |connected| {
        if video {
            node.video_offer(connected)
        } else {
            node.snapshot(connected)
        }
    };
    let ringing = page(false);
    let connected = page(true);
    let host = connected["body"]["active"]["peer"].clone();
    assert!(answer(h));
    node.expect("resolve").await.1.send(ringing).unwrap();
    let (request, reply) = node.expect("accept").await;
    assert_eq!(request, json!({"action":"accept","id":ID}));
    assert!(audio(h, true, false).is_none());
    reply.send(connected.clone()).unwrap();
    node.expect("observe")
        .await
        .1
        .send(json!({"status":409}))
        .unwrap();
    let (offer, reply) = node.expect("signal").await;
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let replace_ip = |offer: &str| {
        let mut v: Value = serde_json::from_str(offer).unwrap();
        v["ips"] = json!([silent.local_addr().unwrap()]);
        v.to_string()
    };
    let mut snapshot = connected;
    snapshot["body"]["active"]["signal"] =
        json!({"generation":1,"data":replace_ip(&caller.offer().await.unwrap())});
    reply.send(snapshot.clone()).unwrap();
    let remote = replace_ip(offer["data"].as_str().unwrap());
    let first = caller.clone();
    let connecting = tokio::spawn(async move { first.connect(remote.as_bytes(), false).await });
    node.expect("homes")
        .await
        .1
        .send(json!({"status":200,"body":{"version":1,"homes":[{"listener":pin,"host":host}]}}))
        .unwrap();
    let (keys, reply) = node.expect("offerHome").await;
    assert_eq!(keys["host"], host);
    let a: Value = serde_json::from_str(
        &home::dispatch(
            &caller,
            &json!({"op":"prepare","listener":pin,"slot":1,"generation":1}).to_string(),
        )
        .unwrap(),
    )
    .unwrap();
    let b = keys["device"].clone();
    reply
        .send(json!({"status":200,"body":{"version":1,"host":host,"listener":pin,"peer":a}}))
        .unwrap();
    let (claim, reply) = node.expect("home").await;
    assert_eq!(claim["caller"], a);
    assert_eq!(claim["callee"], b);
    let peers = [&a, &b].map(|v| DeviceIds {
        leg: endpoint_id(v["leg"].as_str().unwrap()).unwrap(),
        media: endpoint_id(v["media"].as_str().unwrap()).unwrap(),
    });
    let grant = Grant::new(
        listener.id(),
        ID,
        1,
        peers,
        tokio::time::Instant::now() + Duration::from_secs(15),
        128 * 1024,
    )
    .unwrap();
    let (_tx, rx) = oneshot::channel();
    tokio::spawn(listener.admit(grant).unwrap().run(rx));
    let ips = addr.ip_addrs().collect::<Vec<_>>();
    let allow = json!({"op":"allow","generation":1,"slot":1,
        "listener":pin,"peer":b,"addresses":ips,"ttlMs":15000});
    home::dispatch(&caller, &allow.to_string()).unwrap();
    let approved = json!({"status":200,"body":{"version":1,"host":host,
        "listener":pin,"ready":true,"addresses":ips,"ttlMs":15000}});
    reply.send(approved).unwrap();
    let mut request = timeout(Duration::from_secs(3), node.requests.recv())
        .await
        .unwrap()
        .unwrap();
    if request.0["action"] == "sync" {
        request.1.send(snapshot.clone()).unwrap();
        request = node.expect("lease").await;
    }
    assert_eq!(request.0["action"], "lease");
    request.1.send(snapshot.clone()).unwrap();
    connecting.await.unwrap().unwrap();
    node.wait("connected").await;
    let pump = audio(h, true, false).unwrap();
    let callee = lookup(pump).unwrap();
    assert_eq!(callee.homes.selected.load(SeqCst), 1);
    assert!(home(pump, r#"{"op":"status"}"#).is_none());
    let retry = tokio::task::spawn_blocking({
        let c = caller.clone();
        move || retry::control(&c, r#"{"op":"directPrepare","generation":2}"#)
    })
    .await
    .unwrap()
    .unwrap();
    snapshot["body"]["active"]["signal"] = json!({"generation":2,"data":retry});
    node.expect("sync").await.1.send(snapshot.clone()).unwrap();
    let (observer, reply) = node.expect("observe").await;
    assert_eq!(observer["generation"], 2);
    reply.send(json!({"status":409})).unwrap();
    let (handshake, reply) = node.expect("signal").await;
    assert_eq!(handshake["generation"], 2);
    let other: Value = serde_json::from_str(handshake["data"].as_str().unwrap()).unwrap();
    reply.send(snapshot.clone()).unwrap();
    retry::control(
        &caller,
        &json!({"op":"directAllow","generation":2,"remote":other}).to_string(),
    )
    .unwrap();
    timeout(Duration::from_secs(3), async {
        while caller.homes.selected.load(SeqCst) != 0 || callee.homes.selected.load(SeqCst) != 0 {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(audio(h, true, false), Some(pump));
    assert!(super::super::capture(pump, &[1; SAMPLES]));
    close(h);
    assert!(!super::super::capture(pump, &[1; SAMPLES]));
    caller.cancel.cancel();
}
