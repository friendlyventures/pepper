use super::*;
use iroh::{Endpoint, EndpointAddr, RelayMode, endpoint::presets};
use pepper_relays::voice::VoiceEndpoint;
use tokio::time::timeout;

async fn request(conn: &Connection, token: &str, body: Value) -> Result<Value> {
    let (mut tx, mut rx) = conn.open_bi().await?;
    tx.write_all(&serde_json::to_vec(
        &json!({"path":"/v1/calls","token":token,"body":body}),
    )?)
    .await?;
    tx.finish()?;
    Ok(serde_json::from_slice(
        &timeout(WINDOW, rx.read_to_end(65536)).await??,
    )?)
}

#[tokio::test]
async fn only_the_accepted_device_can_observe_its_call_socket_once() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (phone, sibling, tablet) = (a.test_device()?, a.test_device()?, b.test_device()?);
    let mut wake = a.subscribe(&sibling)?;
    let device_id = a.devices()?[0].0.clone();
    a.peer(bob, "Bob")?;
    b.peer(alice, "Alice")?;
    let local = || {
        Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .relay_mode(RelayMode::Disabled)
    };
    let owner = local()
        .secret_key(a.key.clone())
        .alpns(vec![crate::device::PROTOCOL.to_vec(), PROTOCOL.to_vec()])
        .bind()
        .await?;
    let client = local().bind().await?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let listener = tokio::spawn(crate::federation::listen(a.clone(), owner.clone()));
    let channel = client
        .connect(owner.addr(), crate::device::PROTOCOL)
        .await?;
    let id = Uuid::new_v4();
    let mut media =
        VoiceEndpoint::bind_loopback(&id.to_string(), 1, Duration::from_secs(30)).await?;
    let endpoint = media.addr().id;
    let permit = json!({"action":"observe","id":id,"generation":1,"endpoint":endpoint});
    let report = json!({"action":"observation","id":id,"generation":1,"endpoint":endpoint});
    let sync = || Request::Sync {
        adopt_visual: None,
        ring_video: None,
        holding: None,
        media: None,
        after: None,
        probe: None,
    };
    assert!(
        a.calls(phone.clone(), sync())
            .await?
            .get("callsObservation")
            .is_none()
    );
    assert_eq!(
        request(&channel, &phone, json!({"action":"sync"})).await?["body"]["callsObservation"],
        1
    );
    b.calls(tablet.clone(), sync()).await?;
    a.calls(
        phone.clone(),
        Request::Invite {
            peer: bob,
            id,
            mode: Mode::Voice,
        },
    )
    .await?;
    assert_eq!(
        request(&channel, &phone, permit.clone()).await?["status"],
        409
    );
    b.calls(
        tablet.clone(),
        Request::Accept {
            id,
            mode: Mode::Voice,
        },
    )
    .await?;
    wake.borrow_and_update();
    assert!(
        a.calls(
            phone.clone(),
            Request::Observe {
                id,
                generation: 1,
                endpoint
            }
        )
        .await
        .is_err()
    );
    assert_eq!(
        request(&channel, &sibling, permit.clone()).await?["status"],
        409
    );
    let grant = request(&channel, &phone, permit.clone()).await?;
    assert_eq!(grant["status"], 200, "{grant}");
    let grant = &grant["body"];
    assert_eq!(grant["owner"], alice.to_string());
    assert!((1..=5000).contains(&grant["ttlMs"].as_u64().unwrap()));
    let mut addr = EndpointAddr::new(alice);
    for ip in grant["addresses"].as_array().unwrap() {
        addr = addr.with_ip_addr(ip.as_str().unwrap().parse()?);
    }
    assert_eq!(addr, owner.addr());
    assert_eq!(
        request(&channel, &phone, permit.clone()).await?["status"],
        409
    );
    let competing = json!({"action":"observe","id":id,"generation":2,"endpoint":iroh::SecretKey::generate().public()});
    assert_eq!(request(&channel, &phone, competing).await?["status"], 409);
    let pending = request(&channel, &phone, report.clone()).await?;
    assert_eq!(pending["status"], 200);
    assert!(pending["body"]["address"].is_null());
    let proof = media.probe_home(alice, Some(addr)).await?;
    assert_eq!(
        request(&channel, &sibling, report.clone()).await?["status"],
        409
    );
    let mut wrong = report.clone();
    wrong["generation"] = json!(2);
    assert_eq!(request(&channel, &phone, wrong).await?["status"], 409);
    let ip = timeout(WINDOW, async {
        loop {
            let r = request(&channel, &phone, report.clone()).await?;
            assert_eq!(r["status"], 200, "{r}");
            if let Some(ip) = r["body"]["address"].as_str() {
                assert_eq!(r["body"]["endpoint"], endpoint.to_string());
                break ip.parse::<SocketAddr>().map_err(anyhow::Error::from);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await??;
    let result = proof.confirm(
        alice,
        &id.to_string(),
        1,
        EndpointAddr::new(endpoint).with_ip_addr(ip),
    )?;
    assert_eq!(result, media.addr());
    assert_eq!(
        request(&channel, &phone, report.clone()).await?["status"],
        409
    );
    assert!(!wake.has_changed()?);
    a.calls(phone.clone(), Request::End { id }).await?;
    let archive = request(&channel, &phone, json!({"action":"sync"})).await?;
    assert!(!archive.to_string().contains(&endpoint.to_string()));
    assert!(!archive.to_string().contains(&ip.to_string()));

    // End, generation publication, expiry and revocation disarm an
    // outstanding permit, including when the device connection is reused.
    for mode in ["end", "signal", "expiry", "revoke"] {
        let id = Uuid::new_v4();
        let mut socket =
            VoiceEndpoint::bind_loopback(&id.to_string(), 1, Duration::from_secs(15)).await?;
        let endpoint = socket.addr().id;
        a.calls(
            phone.clone(),
            Request::Invite {
                peer: bob,
                id,
                mode: Mode::Voice,
            },
        )
        .await?;
        b.calls(
            tablet.clone(),
            Request::Accept {
                id,
                mode: Mode::Voice,
            },
        )
        .await?;
        let arm = json!({"action":"observe","id":id,"generation":1,"endpoint":endpoint});
        assert_eq!(request(&channel, &phone, arm).await?["status"], 200);
        let proof = socket.probe_home(alice, Some(owner.addr())).await?;
        timeout(WINDOW, async {
            while a.calls.lock().unwrap().live[0].observations[0]
                .grant
                .as_ref()
                .unwrap()
                .connection
                .is_none()
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await?;
        match mode {
            "end" => {
                a.calls(phone.clone(), Request::End { id }).await?;
            }
            "signal" => {
                a.calls(
                    phone.clone(),
                    Request::Signal {
                        id,
                        generation: 1,
                        data: "synthetic".to_string(),
                    },
                )
                .await?;
            }
            "expiry" => {
                a.calls.lock().unwrap().live[0].observations[0]
                    .grant
                    .as_mut()
                    .unwrap()
                    .deadline = Instant::now()
            }
            "revoke" => {
                let key = device_id.clone();
                a.run(move |s| s.revoke(&key)).await?;
                b.calls(tablet.clone(), sync()).await?;
            }
            _ => unreachable!(),
        }
        let r = request(
            &channel,
            &phone,
            json!({"action":"observation","id":id,"generation":1,"endpoint":endpoint}),
        )
        .await?;
        assert_eq!(
            r["status"],
            if mode == "revoke" { 401 } else { 409 },
            "{mode}"
        );
        assert!(
            a.calls
                .lock()
                .unwrap()
                .live
                .iter()
                .all(|c| c.observations.iter().all(|s| s.grant.is_none()))
        );
        drop(proof);
        socket.close().await;
        if matches!(mode, "signal" | "expiry") {
            a.calls(phone.clone(), Request::End { id }).await?;
        }
    }
    listener.abort();
    tokio::join!(owner.close(), client.close(), media.close());
    Ok(())
}
