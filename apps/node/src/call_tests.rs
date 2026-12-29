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
    assert_eq!(outgoing["body"]["peers"], json!([bob.to_string()]));
    assert_ne!(
        idle["body"]["callsRevision"],
        outgoing["body"]["callsRevision"]
    );
    assert!(wake.has_changed()?);
    assert_eq!(call(&a, &phone, invite.clone()).await?, outgoing);
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, &desktop, sync.clone()).await?["body"]["active"]["peer"],
        alice.to_string()
    );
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
    let ready = call(&a, &phone, probe.clone()).await?;
    assert_eq!(call(&a, &phone, probe.clone()).await?, ready);
    assert!(!wake_a.has_changed()? && !wake_b.has_changed()?);
    assert_eq!(ready["body"]["peers"], json!([bob.to_string()]), "{ready}");
    wake_b.borrow_and_update();
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 200);
    timeout(limit, wake_b.changed()).await??;
    let ring = call(&b, &tablet, sync.clone()).await?;
    assert_eq!(ring["body"]["active"]["state"], "ringing", "{ring}");
    wake_a.borrow_and_update();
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
    la.abort();
    lb.abort();
    ea.close().await;
    eb.close().await;
    Ok(())
}
