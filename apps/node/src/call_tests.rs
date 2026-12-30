use super::*;
use crate::store::Store;

async fn call(db: &Shared, token: &str, body: Value) -> Result<Value> {
    let frame = json!({"path":"/v1/calls","token":token,"body":body});
    Ok(serde_json::from_slice(
        &reply(db.clone(), &serde_json::to_vec(&frame)?).await?,
    )?)
}

#[tokio::test]
async fn first_answer_and_device_scoped_exchange() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (phone, sibling) = (a.test_device()?, a.test_device()?);
    let (tablet, desktop) = (b.test_device()?, b.test_device()?);
    let mut caller_wake = a.subscribe(&phone)?;
    let mut wake = b.subscribe(&desktop)?;
    assert_eq!(serde_json::to_value(a.sync(0)?)?["callsVersion"], 1);
    a.peer(bob, "Bob")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let sync = json!({"action":"sync"});
    let id = Uuid::new_v4();
    let invite = json!({"action":"invite","id":id,"peer":bob});
    let accept = json!({"action":"accept","id":id});
    let signal =
        json!({"action":"signal","id":id,"generation":1,"data":"address-for-accepted-device"});
    assert_eq!(call(&a, &tablet, sync.clone()).await?["status"], 401);
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    assert_eq!(call(&b, &tablet, sync.clone()).await?["status"], 200);
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    b.run(move |s| s.peer(alice, "Alice")).await?;
    let idle = call(&a, &phone, sync.clone()).await?;
    assert_eq!(idle["body"]["peers"], json!([]));
    let ready = call(&a, &phone, json!({"action":"sync","probe":bob,"after":0})).await?;
    assert_eq!(ready["body"]["peers"], json!([bob.to_string()]));
    assert_eq!(
        ready["body"]["callsRevision"],
        idle["body"]["callsRevision"]
    );
    wake.borrow_and_update();
    let outgoing = call(&a, &phone, invite.clone()).await?;
    assert_eq!(outgoing["body"]["active"]["state"], "ringing", "{outgoing}");
    assert_eq!(outgoing["body"]["active"]["ringing"], false);
    assert_eq!(outgoing["body"]["peers"], json!([bob.to_string()]));
    assert_ne!(
        idle["body"]["callsRevision"],
        outgoing["body"]["callsRevision"]
    );
    assert!(wake.has_changed()?);
    assert_eq!(call(&a, &phone, invite.clone()).await?, outgoing);
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 409);
    let ringing = json!({"action":"ringing","id":id});
    caller_wake.borrow_and_update();
    assert_eq!(call(&a, &phone, ringing.clone()).await?["status"], 409);
    assert_eq!(call(&b, &desktop, ringing.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, &desktop, sync.clone()).await?["body"]["active"]["peer"],
        alice.to_string()
    );
    assert!(!caller_wake.has_changed()?);
    let receipt = call(&b, &desktop, ringing.clone()).await?;
    assert_eq!(receipt["body"]["callsRingback"], 1);
    assert!(receipt["body"]["active"].get("ringing").is_none());
    assert!(caller_wake.has_changed()?);
    let confirmed = call(&a, &phone, sync.clone()).await?;
    assert_eq!(confirmed["body"]["active"]["ringing"], true);
    assert_ne!(
        confirmed["body"]["callsRevision"],
        outgoing["body"]["callsRevision"]
    );
    caller_wake.borrow_and_update();
    assert_eq!(call(&b, &tablet, ringing.clone()).await?["status"], 200);
    assert!(!caller_wake.has_changed()?);
    wake.borrow_and_update();
    let (one, two) = tokio::try_join!(
        call(&b, &tablet, accept.clone()),
        call(&b, &desktop, accept.clone())
    )?;
    let (winner, loser) = if one["status"] == 200 {
        (&tablet, &desktop)
    } else {
        (&desktop, &tablet)
    };
    assert_ne!(one["status"], two["status"]);
    assert_eq!(call(&b, winner, ringing).await?["status"], 409);
    assert!(wake.has_changed()?);
    assert_eq!(call(&b, loser, accept.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, winner, accept).await?["body"]["active"]["state"],
        "connected"
    );
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 200);
    wake.borrow_and_update();
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 200);
    assert!(!wake.has_changed()?);
    assert_eq!(call(&a, &sibling, signal.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, loser, sync.clone()).await?["body"]["active"],
        Value::Null
    );
    let answered = call(&b, winner, sync.clone()).await?;
    assert_eq!(answered["body"]["active"]["signal"]["data"], signal["data"]);
    let end = json!({"action":"end","id":id});
    assert_eq!(call(&a, &sibling, end.clone()).await?["status"], 409);
    assert_eq!(call(&a, &phone, end.clone()).await?["status"], 200);
    assert_eq!(call(&a, &phone, end).await?["status"], 200);
    assert!(call(&a, &phone, invite).await?["body"]["active"].is_null());
    let archive = call(&b, loser, sync.clone()).await?;
    assert_eq!(archive["body"]["history"].as_array().unwrap().len(), 1);
    assert_eq!(archive["body"]["history"][0]["outcome"], "completed");
    assert!(!archive.to_string().contains("address-for-accepted-device"));
    let page = b.sync_device(loser.clone(), 0, None).await?;
    assert!(page.messages.is_empty());
    assert_eq!(
        serde_json::to_value(page)?["callsRevision"],
        archive["body"]["callsRevision"]
    );
    wake.borrow_and_update();
    let delta = call(
        &b,
        loser,
        json!({"action":"sync","after":archive["body"]["history"][0]["seq"]}),
    )
    .await?;
    assert_eq!(delta["body"]["history"], json!([]));
    assert_eq!(
        delta["body"]["callsRevision"],
        archive["body"]["callsRevision"]
    );
    assert!(!wake.has_changed()?);
    Ok(())
}

#[tokio::test]
async fn background_renewal_is_bound_to_the_selected_devices_and_one_call() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (phone, tablet, sibling) = (a.test_device()?, b.test_device()?, b.test_device()?);
    assert_eq!(serde_json::to_value(a.sync(0)?)?["callsContinuation"], 1);
    a.peer(bob, "Bob")?;
    b.peer(alice, "Alice")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let sync = json!({"action":"sync"});
    let id = Uuid::new_v4();
    let hold = json!({"action":"sync","holding":id,"after":0});
    let probe = json!({"action":"sync","probe":bob});
    let invite = |id: Uuid| json!({"action":"invite","peer":bob,"id":id});
    let answer = |id: Uuid| json!({"action":"accept","id":id});
    assert_eq!(
        call(&a, &phone, json!({"action":"sync","holding":null})).await?["status"],
        400
    );
    assert_eq!(
        call(
            &a,
            &phone,
            json!({"action":"sync","holding":id,"probe":bob})
        )
        .await?["status"],
        400
    );
    call(&b, &tablet, sync.clone()).await?;
    call(&b, &sibling, sync.clone()).await?;
    call(&a, &phone, sync.clone()).await?;
    call(&a, &phone, invite(id)).await?;
    // A ringing device cannot establish a continuation or use it to answer.
    assert!(call(&b, &sibling, hold.clone()).await?["body"]["active"].is_null());
    assert_eq!(call(&b, &sibling, answer(id)).await?["status"], 409);
    assert_eq!(call(&b, &tablet, answer(id)).await?["status"], 200);
    let signal = json!({"action":"signal","id":id,"generation":1,"data":"synthetic"});
    assert_eq!(
        call(&a, &phone, hold.clone()).await?["body"]["active"]["id"],
        id.to_string()
    );
    assert_eq!(call(&a, &phone, signal).await?["status"], 200);
    let page = call(&b, &tablet, hold.clone()).await?;
    let page = &page["body"];
    assert_eq!(page["active"]["signal"]["data"], "synthetic");
    assert_eq!(page["peers"], json!([alice]));
    assert_eq!(page["history"], json!([]));
    for key in ["seen", "missed", "callsRevision", "videoPeers"] {
        assert!(page.get(key).is_none());
    }
    assert!(call(&b, &sibling, hold.clone()).await?["body"]["active"].is_null());
    assert_eq!(call(&b, &tablet, answer(id)).await?["status"], 409);
    assert_eq!(
        call(&a, &phone, json!({"action":"end","id":id})).await?["status"],
        200
    );
    // Neither background device is dialable, even before a stale heartbeat arrives.
    let second = Uuid::new_v4();
    assert_eq!(call(&a, &phone, invite(second)).await?["status"], 409);
    assert_eq!(
        call(&a, &phone, probe.clone()).await?["body"]["peers"],
        json!([])
    );
    assert_eq!(call(&a, &phone, invite(second)).await?["status"], 409);
    let ended = call(&b, &tablet, hold.clone()).await?;
    assert!(ended["body"]["active"].is_null());
    assert_eq!(ended["body"]["history"], json!([]));
    assert_eq!(
        call(&a, &phone, probe.clone()).await?["body"]["peers"],
        json!([])
    );
    assert_eq!(
        call(&b, &sibling, sync.clone()).await?["body"]["history"][0]["outcome"],
        "completed"
    );
    assert_eq!(call(&a, &phone, invite(second)).await?["status"], 200);
    // Late work for the first call cannot disturb a newer outgoing or incoming call.
    assert!(call(&a, &phone, hold.clone()).await?["body"]["active"].is_null());
    assert!(call(&b, &sibling, hold.clone()).await?["body"]["active"].is_null());
    assert_eq!(call(&b, &tablet, answer(second)).await?["status"], 409);
    assert_eq!(call(&b, &sibling, answer(second)).await?["status"], 200);
    assert!(call(&b, &sibling, hold).await?["body"]["active"].is_null());
    assert_eq!(
        call(&a, &phone, sync).await?["body"]["active"]["id"],
        second.to_string()
    );
    assert_eq!(
        call(&b, &sibling, json!({"action":"end","id":second})).await?["status"],
        200
    );
    Ok(())
}

fn media_sync(send: bool) -> Value {
    json!({"action":"sync","media":{"video":true,"screenSend":send,"screenReceive":true}})
}

#[tokio::test]
async fn video_rings_only_capable_devices_and_does_not_imply_consent() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (phone, legacy, tablet) = (a.test_device()?, b.test_device()?, b.test_device()?);
    assert_eq!(serde_json::to_value(a.sync(0)?)?["callsMedia"], 1);
    a.peer(bob, "Bob")?;
    b.peer(alice, "Alice")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let old = json!({"action":"sync"});
    let mut probe = media_sync(true);
    probe["probe"] = json!(bob);
    let id = Uuid::new_v4();
    let invite = json!({"action":"invite","peer":bob,"mode":"video","id":id});
    let answer = json!({"action":"accept","mode":"voice","id":id});
    call(&b, &legacy, old.clone()).await?;
    assert_eq!(
        call(&a, &phone, probe.clone()).await?["body"]["videoPeers"],
        json!([])
    );
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    call(&b, &tablet, media_sync(false)).await?;
    assert_eq!(
        call(&a, &phone, probe).await?["body"]["videoPeers"],
        json!([bob])
    );
    assert_eq!(
        call(&a, &phone, invite).await?["body"]["active"]["camera"],
        true
    );
    assert_eq!(
        call(&a, &phone, json!({"action":"invite","peer":bob,"id":id})).await?["status"],
        409
    );
    assert!(call(&b, &legacy, old.clone()).await?["body"]["active"].is_null());
    assert_eq!(call(&b, &legacy, answer.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, &legacy, json!({"action":"decline","id":id})).await?["status"],
        409
    );
    let ring = call(&b, &tablet, media_sync(false)).await?;
    assert_eq!(ring["body"]["active"]["mode"], "video");
    let ringing = json!({"action":"ringing","id":id});
    assert_eq!(call(&b, &legacy, ringing.clone()).await?["status"], 409);
    assert_eq!(call(&b, &tablet, ringing).await?["status"], 200);
    assert!(ring["body"]["active"].get("peerMedia").is_none());
    assert_eq!(
        call(
            &a,
            &phone,
            json!({"action":"camera","id":id,"enabled":false})
        )
        .await?["body"]["active"]["camera"],
        false
    );
    let accepted = call(&b, &tablet, answer).await?;
    let state = &accepted["body"]["active"];
    assert_eq!(state["camera"], false);
    assert_eq!(state["peerCamera"], false);
    assert_eq!(state["peerMedia"]["screenSend"], true);
    let present = json!({"action":"screen","id":id,"enabled":true});
    assert_eq!(call(&b, &tablet, present.clone()).await?["status"], 409);
    assert_eq!(
        call(&a, &phone, present).await?["body"]["active"]["screen"],
        true
    );
    assert_eq!(
        call(&b, &tablet, media_sync(false)).await?["body"]["active"]["peerScreen"],
        true
    );
    let camera = json!({"action":"camera","id":id,"enabled":true});
    assert_eq!(call(&b, &legacy, camera.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, &tablet, camera.clone()).await?["body"]["active"]["camera"],
        true
    );
    assert_eq!(
        call(&a, &phone, media_sync(true)).await?["body"]["active"]["peerCamera"],
        true
    );
    // The selected client restarts as a voice-only build. Keep audio, drop intents.
    call(&b, &tablet, old.clone()).await?;
    let state = call(&a, &phone, media_sync(true)).await?;
    assert_eq!(state["body"]["active"]["state"], "connected");
    assert!(state["body"]["active"].get("peerMedia").is_none());
    assert_eq!(call(&a, &phone, camera).await?["status"], 409);
    call(&a, &phone, json!({"action":"end","id":id})).await?;
    let history = call(&b, &legacy, old).await?;
    assert_eq!(history["body"]["history"][0]["mode"], "video");
    assert!(!history.to_string().contains("screenSend"));

    // A voice invitation can upgrade after both selected devices opt in.
    call(&b, &tablet, media_sync(false)).await?;
    let id = Uuid::new_v4();
    call(&a, &phone, json!({"action":"invite","id":id,"peer":bob})).await?;
    call(&b, &tablet, json!({"action":"accept","id":id})).await?;
    let camera = json!({"action":"camera","id":id,"enabled":true});
    assert_eq!(
        call(&a, &phone, camera).await?["body"]["active"]["camera"],
        true
    );
    let ended = call(&a, &phone, json!({"action":"end","id":id})).await?;
    assert_eq!(ended["body"]["history"][1]["mode"], "voice");
    let id = Uuid::new_v4();
    let invitation = json!({"action":"invite","peer":bob,"id":id,"mode":"video"});
    assert_eq!(call(&a, &phone, invitation).await?["status"], 200);
    let restarted = call(&a, &phone, json!({"action":"sync"})).await?;
    assert!(restarted["body"]["active"].is_null());
    assert_eq!(
        call(
            &b,
            &tablet,
            json!({"action":"accept","id":id,"mode":"video"})
        )
        .await?["status"],
        409
    );
    Ok(())
}

#[tokio::test]
async fn federated_calls_negotiate_and_signal_between_two_homes() -> Result<()> {
    use crate::federation::{bind, listen};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_relays::Relays;
    use tokio::time::{Duration, timeout};

    // Only the signaling plane is under test. Never contact a public relay.
    let mut conf = ServerConfig::default();
    conf.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(conf).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", relay.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    a.peer(bob, "Bob")?;
    let (phone, laptop, tablet) = (a.test_device()?, b.test_device()?, b.test_device()?);
    let mut wake_a = a.subscribe(&phone)?;
    let mut wake_b = b.subscribe(&tablet)?;
    let ea = bind(a.key.clone(), relays.clone(), false).await?;
    let eb = bind(b.key.clone(), relays.clone(), false).await?;
    let a = Shared::new(a).with_federation(ea.clone(), relays.clone());
    let b = Shared::new(b).with_federation(eb.clone(), relays.clone());
    let lb = tokio::spawn(listen(b.clone(), eb.clone()));
    let limit = Duration::from_secs(7);
    timeout(limit, async { tokio::join!(ea.online(), eb.online()) }).await?;
    let sync = json!({"action":"sync"});
    let probe = json!({"action":"sync","probe":bob});
    let id = Uuid::new_v4();
    let invite = json!({"action":"invite","peer":bob,"id":id});
    // One-way address-book membership cannot inspect the other account,
    // even using an authenticated endpoint and the correct ALPN.
    let untrusted = timeout(
        limit,
        crate::federation::connect_peer(
            &ea,
            relays.address(bob),
            &[crate::store::calls::peer::PROTOCOL],
        ),
    )
    .await??;
    timeout(limit, untrusted.closed()).await?;
    assert!(!wake_b.has_changed()?);
    b.run(move |s| s.peer(alice, "Alice")).await?;
    wake_b.borrow_and_update();
    // A trusted endpoint running the new protocol can still have only
    // legacy devices. A readiness probe cannot ring them or wake a sibling.
    let connection = timeout(
        limit,
        crate::federation::connect_peer(
            &ea,
            relays.address(bob),
            &[crate::store::calls::peer::PROTOCOL],
        ),
    )
    .await??;
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(br#"{"type":"probe"}"#).await?;
    send.finish()?;
    assert_eq!(timeout(limit, recv.read_to_end(1)).await??, [0]);
    connection.close(0u32.into(), b"done");
    assert!(!wake_b.has_changed()?);
    assert_eq!(call(&b, &laptop, sync.clone()).await?["status"], 200);
    // While Alice's endpoint withholds its answer, Bob's archive and call
    // hub must both remain available. Closing the connection fails closed.
    let delayed = json!({"action":"sync","probe":alice});
    let pending = call(&b, &laptop, delayed.clone());
    tokio::pin!(pending);
    let held = tokio::select! {
        r=&mut pending => panic!("probe returned early {r:?}"),
        c=async {ea.accept().await.unwrap().await} => c?,
    };
    let (tx, mut rx) = tokio::select! {
        r=&mut pending => panic!("probe finished before delivery {r:?}"),
        streams=held.accept_bi() => streams?,
    };
    assert_eq!(rx.read_to_end(128).await?, br#"{"type":"probe"}"#);
    let other = timeout(Duration::from_secs(1), call(&b, &tablet, sync.clone())).await??;
    assert_eq!(other["status"], 200);
    held.close(0u32.into(), b"offline");
    drop(tx);
    let failed = pending.await?;
    assert_eq!(failed["body"]["peers"], json!([]));
    assert_eq!(call(&b, &laptop, delayed).await?, failed);
    assert!(!wake_b.has_changed()?);
    let la = tokio::spawn(listen(a.clone(), ea.clone()));
    assert_eq!(
        call(&a, &phone, sync.clone()).await?["body"]["peers"],
        json!([])
    );
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    wake_a.borrow_and_update();
    wake_b.borrow_and_update();
    assert_eq!(call(&a, &laptop, probe.clone()).await?["status"], 401);
    call(&b, &tablet, media_sync(true)).await?;
    let ready = call(&a, &phone, probe.clone()).await?;
    assert_eq!(call(&a, &phone, probe.clone()).await?, ready);
    assert!(!wake_a.has_changed()? && !wake_b.has_changed()?);
    assert_eq!(ready["body"]["peers"], json!([bob.to_string()]), "{ready}");
    wake_b.borrow_and_update();
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 200);
    timeout(limit, wake_b.changed()).await??;
    let ring = call(&b, &tablet, sync.clone()).await?;
    assert_eq!(ring["body"]["active"]["state"], "ringing", "{ring}");
    // Delivery to Bob's home alone is not evidence of device presentation.
    let pending = call(&a, &phone, sync.clone()).await?;
    assert_eq!(pending["body"]["active"]["ringing"], false);
    wake_a.borrow_and_update();
    let receipt = json!({"action":"ringing","id":id});
    let reported = call(&b, &tablet, receipt.clone()).await?;
    assert_eq!(reported["status"], 200);
    assert!(reported["body"]["active"].get("ringing").is_none());
    timeout(limit, wake_a.changed()).await??;
    let confirmed = call(&a, &phone, sync.clone()).await?;
    assert_eq!(confirmed["body"]["active"]["ringing"], true);
    assert!(confirmed["body"]["active"]["answeredAt"].is_null());
    assert!(confirmed["body"]["active"]["signal"].is_null());
    wake_a.borrow_and_update();
    assert_eq!(call(&b, &tablet, receipt).await?["status"], 200);
    let r = call(&b, &laptop, json!({"action":"accept","id":id})).await?;
    assert_eq!(r["body"]["active"]["state"], "connected", "{r}");
    timeout(limit, wake_a.changed()).await??;
    let signal = json!({"action":"signal","id":id,"generation":1,"data":"synthetic"});
    wake_b.borrow_and_update();
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 200);
    timeout(limit, wake_b.changed()).await??;
    let r = call(&b, &laptop, sync.clone()).await?;
    assert_eq!(r["body"]["active"]["signal"]["data"], "synthetic", "{r}");
    assert!(call(&b, &tablet, sync.clone()).await?["body"]["active"].is_null());
    wake_a.borrow_and_update();
    assert_eq!(call(&b, &laptop, signal).await?["status"], 200);
    timeout(limit, wake_a.changed()).await??;
    assert_eq!(
        call(&a, &phone, sync.clone()).await?["body"]["active"]["signal"]["generation"],
        1
    );
    wake_b.borrow_and_update();
    assert_eq!(
        call(&a, &phone, json!({"action":"end","id":id})).await?["status"],
        200
    );
    timeout(limit, wake_b.changed()).await??;
    for (db, token) in [(&a, &phone), (&b, &tablet)] {
        let r = call(db, token, sync.clone()).await?;
        assert!(r["body"]["active"].is_null());
        assert_eq!(r["body"]["history"][0]["outcome"], "completed");
        assert!(!r.to_string().contains("synthetic"));
    }
    // Repeat across the same real homes on the negotiated media protocol.
    call(&b, &tablet, media_sync(true)).await?;
    let mut media = media_sync(true);
    media["probe"] = json!(bob);
    let ready = call(&a, &phone, media).await?;
    assert_eq!(ready["body"]["videoPeers"], json!([bob]), "{ready}");
    let id = Uuid::new_v4();
    wake_b.borrow_and_update();
    let invite = json!({"action":"invite","peer":bob,"id":id,"mode":"video"});
    assert_eq!(call(&a, &phone, invite).await?["status"], 200);
    timeout(limit, wake_b.changed()).await??;
    assert!(call(&b, &laptop, sync.clone()).await?["body"]["active"].is_null());
    wake_a.borrow_and_update();
    wake_b.borrow_and_update();
    let ring = call(&b, &tablet, media_sync(true)).await?;
    assert!(ring["body"]["active"].get("peerMedia").is_none());
    let answer = json!({"action":"accept","id":id,"mode":"voice"});
    let accepted = call(&b, &tablet, answer).await?;
    let active = &accepted["body"]["active"];
    assert_eq!(active["camera"], false);
    assert_eq!(active["peerMedia"], media_sync(true)["media"]);
    assert_eq!(active["peerCamera"], true);
    timeout(limit, wake_a.changed()).await??;
    let state = call(&a, &phone, media_sync(true)).await?;
    assert_eq!(state["body"]["active"]["peerCamera"], false);
    let start = json!({"action":"screen","id":id,"enabled":true});
    wake_a.borrow_and_update();
    let pending = call(&b, &tablet, start.clone()).await?;
    assert_eq!(pending["body"]["active"]["screenPending"], true);
    assert_eq!(pending["body"]["active"]["screen"], false);
    timeout(limit, wake_a.changed()).await??;
    assert_eq!(call(&a, &phone, start).await?["status"], 409);
    timeout(limit, async {
        loop {
            wake_b.borrow_and_update();
            if call(&b, &tablet, media_sync(true)).await.unwrap()["body"]["active"]["screen"]
                == true
            {
                break;
            }
            wake_b.changed().await.unwrap();
        }
    })
    .await?;
    assert_eq!(
        call(&a, &phone, media_sync(true)).await?["body"]["active"]["peerScreen"],
        true
    );
    wake_b.borrow_and_update();
    call(&a, &phone, json!({"action":"end","id":id})).await?;
    timeout(limit, wake_b.changed()).await??;
    let ended = call(&b, &laptop, sync.clone()).await?;
    assert_eq!(ended["body"]["history"][1]["mode"], "video");
    // Both selected devices can upgrade an ordinary voice invitation immediately.
    let id = Uuid::new_v4();
    let mut probe = media_sync(false);
    probe["probe"] = json!(bob);
    call(&a, &phone, probe).await?;
    wake_b.borrow_and_update();
    assert_eq!(
        call(&a, &phone, json!({"action":"invite","id":id,"peer":bob})).await?["status"],
        200
    );
    timeout(limit, wake_b.changed()).await??;
    wake_a.borrow_and_update();
    let accepted = call(&b, &tablet, json!({"action":"accept","id":id})).await?;
    let active = &accepted["body"]["active"];
    assert_eq!(active["mode"], "voice");
    assert_eq!(active["peerMedia"], media_sync(false)["media"]);
    assert_eq!(active["peerCamera"], false);
    let upgrade = json!({"action":"camera","id":id,"enabled":true});
    let upgraded = call(&b, &tablet, upgrade).await?;
    assert_eq!(upgraded["body"]["active"]["camera"], true);
    timeout(limit, async {
        loop {
            wake_a.borrow_and_update();
            let page = call(&a, &phone, media_sync(false)).await?;
            if page["body"]["active"]["peerCamera"] == true {
                return Ok::<_, anyhow::Error>(());
            }
            wake_a.changed().await?;
        }
    })
    .await??;
    wake_b.borrow_and_update();
    call(&a, &phone, json!({"action":"end","id":id})).await?;
    timeout(limit, wake_b.changed()).await??;

    // Preserve video answers as well as the explicit audio-only path above.
    let id = Uuid::new_v4();
    let mut probe = media_sync(true);
    probe["probe"] = json!(bob);
    call(&a, &phone, probe).await?;
    wake_b.borrow_and_update();
    let invitation = json!({"action":"invite","id":id,"peer":bob,"mode":"video"});
    assert_eq!(call(&a, &phone, invitation).await?["status"], 200);
    timeout(limit, wake_b.changed()).await??;
    wake_a.borrow_and_update();
    let answer = json!({"action":"accept","id":id,"mode":"video"});
    let accepted = call(&b, &tablet, answer).await?;
    assert_eq!(accepted["body"]["active"]["camera"], true);
    assert_eq!(accepted["body"]["active"]["peerCamera"], true);
    timeout(limit, wake_a.changed()).await??;
    let state = call(&a, &phone, media_sync(true)).await?;
    assert_eq!(state["body"]["active"]["peerCamera"], true);
    call(&a, &phone, json!({"action":"end","id":id})).await?;
    la.abort();
    lb.abort();
    ea.close().await;
    eb.close().await;
    Ok(())
}

#[path = "call_ring_tests.rs"]
mod ring_tests;
