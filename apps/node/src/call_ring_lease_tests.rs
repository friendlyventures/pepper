use super::*;

fn sync(holding: Option<Uuid>) -> Request {
    Request::Sync {
        adopt_visual: None,
        ring_video: None,
        after: None,
        probe: None,
        holding,
        media: Some(
            serde_json::from_value(json!({"video":true,"screenSend":true,"screenReceive":true}))
                .unwrap(),
        ),
    }
}

async fn register(b: &Shared, token: &str, expires: i64) -> Result<String> {
    let credential = format!("ring1.{}", "9".repeat(64));
    b.call_ring(
        token.to_owned(),
        json!({"action":"register","route":"1".repeat(64),
        "callRoute":"2".repeat(64),"trigger":"3".repeat(64),"credential":credential,
        "expires":expires}),
    )
    .await?;
    Ok(credential)
}

#[tokio::test]
async fn foreground_snapshot_cannot_keep_a_dead_native_owner_alive() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let a = Store::open(&tmp.path().join("a"), Some("A"))?;
    let mut b = Store::open(&tmp.path().join("b"), Some("B"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (caller, phone) = (a.test_device()?, b.test_device()?);
    a.peer(bob, "B")?;
    b.peer(alice, "A")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let mut sink = b.enable_test_rings().await?;
    b.test_ring_route(&phone, &"1".repeat(64)).await?;
    let key = register(&b, &phone, now() + 120_000).await?;
    let id = Uuid::new_v4();
    a.calls(caller.clone(), sync(None)).await?;
    a.calls(
        caller.clone(),
        Request::Invite {
            id,
            peer: bob,
            mode: Mode::Voice,
        },
    )
    .await?;
    let wake = tokio::time::timeout(Duration::from_secs(2), sink.recv())
        .await?
        .unwrap();
    let event = &wake["event"];
    b.call_ring(
        key.clone(),
        json!({"event":event,"request":{"action":"resolve"}}),
    )
    .await?;
    b.call_ring(
        key.clone(),
        json!({"event":event,"request":{"action":"accept","id":id}}),
    )
    .await?;
    b.call_ring(
        key,
        json!({"event":event,"request":{"action":"signal","id":id,"generation":1,"data":"phone"}}),
    )
    .await?;
    a.calls(
        caller.clone(),
        Request::Signal {
            id,
            generation: 1,
            data: "caller".into(),
        },
    )
    .await?;

    // The caller stays alive. Only the native callee disappears. Ordinary
    // foreground, continuation and read requests all arrive before expiry.
    let mut hub = a.calls.lock().unwrap();
    let device = digest(phone.as_bytes());
    let deadline = hub.members[&bob].leases[&device].until;
    hub.handle(&a, &caller, sync(None), deadline - 15_000)?;
    for (n, req) in [sync(None), sync(Some(id)), Request::Seen { through: 0 }]
        .into_iter()
        .enumerate()
    {
        let page = hub.handle(&b, &phone, req, deadline - 10_000 + n as i64)?;
        assert_eq!(page["active"]["ringEvent"], *event);
        assert_eq!(page["active"]["expiresAt"], deadline);
        assert_eq!(page["history"], json!([]));
        assert!(page.get("videoPeers").is_none());
        assert!(page["active"].get("camera").is_none());
        let lease = &hub.members[&bob].leases[&device];
        assert_eq!(lease.holding, Some(id));
        assert_eq!(lease.until, deadline);
        assert!(lease.media.is_none());
    }
    let caller_view = hub.handle(&a, &caller, sync(None), deadline - 1)?;
    assert!(caller_view["active"].get("peerMedia").is_none());
    let adopt = serde_json::from_value(json!({"action":"sync",
        "adoptVisual":{"id":id,"event":event},
        "media":{"video":true,"screenSend":true,"screenReceive":true}}))?;
    let active = hub.handle(&b, &phone, adopt, deadline - 1)?;
    assert_eq!(active["active"]["adoptVisual"], true);
    assert_eq!(active["active"]["expiresAt"], deadline);
    assert_eq!(hub.members[&bob].leases[&device].holding, Some(id));
    assert!(hub.members[&bob].leases[&device].media.is_none());
    let after = hub.handle(&b, &phone, sync(None), deadline)?;
    assert!(after["active"].is_null());
    assert_eq!(after["history"][0]["outcome"], "interrupted");
    assert!(after.get("videoPeers").is_some());
    assert!(hub.handle(&a, &caller, sync(None), deadline)?["active"].is_null());
    Ok(())
}

#[tokio::test]
async fn registration_status_is_device_scoped_and_survives_a_stale_gone_reply() -> Result<()> {
    use iroh::{Endpoint, RelayMode, endpoint::presets};
    let tmp = tempfile::tempdir()?;
    let s = Store::open(&tmp.path().join("b"), Some("B"))?;
    let (phone, sibling) = (s.test_device()?, s.test_device()?);
    let mut wake = s.subscribe(&phone)?;
    let endpoint = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .relay_mode(RelayMode::Disabled)
        .secret_key(s.key.clone())
        .bind()
        .await?;
    let mut b = Shared::new(s);
    b.observer = Some(endpoint.clone());
    assert!(
        b.calls(phone.clone(), sync(None))
            .await?
            .get("ringRegistered")
            .is_none()
    );
    let _sink = b.enable_test_rings().await?;
    b.test_ring_route(&phone, &"1".repeat(64)).await?;
    let expiry = now() + 90_000;
    register(&b, &phone, expiry).await?;
    let page = b.calls(phone.clone(), sync(None)).await?;
    assert_eq!(page["callsRing"], 1);
    assert_eq!(page["ringRegistered"], true);
    assert_eq!(b.calls(sibling, sync(None)).await?["ringRegistered"], false);
    let prior = b.store.lock().unwrap().ring_routes(now())?.remove(0);
    register(&b, &phone, expiry + 10_000).await?;
    wake.borrow_and_update();
    b.store.lock().unwrap().reject_ring_route(&prior)?;
    assert!(!wake.has_changed()?);
    assert_eq!(
        b.calls(phone.clone(), sync(None)).await?["ringRegistered"],
        true
    );
    let current = b.store.lock().unwrap().ring_routes(now())?.remove(0);
    b.store.lock().unwrap().reject_ring_route(&current)?;
    assert!(wake.has_changed()?);
    assert_eq!(
        b.calls(phone.clone(), sync(None)).await?["ringRegistered"],
        false
    );
    register(&b, &phone, expiry).await?;
    let expired = b
        .calls
        .lock()
        .unwrap()
        .handle(&b, &phone, sync(None), expiry)?;
    assert_eq!(expired["ringRegistered"], false);
    endpoint.close().await;
    Ok(())
}
