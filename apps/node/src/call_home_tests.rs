use super::*;
use crate::federation::{bind, listen};
use iroh::EndpointAddr;
use iroh_relay::server::{RelayConfig, Server, ServerConfig};
use pepper_relays::{
    Relays,
    voice::{
        Role,
        home::{Device as Socket, HomeSession},
    },
};

#[test]
fn a_separate_key_is_created_only_on_opt_in_and_dies_with_the_account() -> Result<()> {
    assert!(valid_addresses(&[
        ([10, 0, 0, 3], 9090).into(),
        "198.51.100.3:3030".parse()?
    ]));
    let ula = SocketAddr::from(([0xfd00, 0, 0, 0, 0, 0, 0, 1], 8101));
    assert!(valid_addresses(&[ula]));
    assert!(!valid_addresses(&["0.0.0.0:3030".parse()?]));
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("fixture");
    let mut s = Store::open(&path, Some("Caller"))?;
    assert!(!s.db.table_exists(None, "call_home_key")?);
    let id = operator_key(&mut s)?.public();
    assert_ne!(id, s.account.id);
    drop(s);
    let mut s = Store::open(&path, None)?;
    assert_eq!(id, operator_key(&mut s)?.public());
    s.db.execute("INSERT INTO retirement VALUES(1,?)", [now()])?;
    assert_eq!(
        s.db.query_row("SELECT count(*) FROM call_home_key", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    assert!(operator_key(&mut s).is_err());
    Ok(())
}

async fn dispatch(db: &Shared, token: &str, v: &Value) -> Result<Value> {
    db.calls(token.to_owned(), serde_json::from_value(v.clone())?)
        .await
}

struct Pair<'a> {
    a: &'a Shared,
    b: &'a Shared,
    phone: &'a str,
    tablet: &'a str,
    native: Option<(&'a str, Uuid)>,
    id: Uuid,
}

impl Pair<'_> {
    async fn callee(&self, cmd: &Value) -> Result<Value> {
        if let Some((key, event)) = self.native {
            self.b
                .call_ring(key.to_owned(), json!({"event":event,"request":cmd}))
                .await
        } else {
            dispatch(self.b, self.tablet, cmd).await
        }
    }

    async fn route(
        &self,
        account: &Value,
        negative: bool,
    ) -> Result<(HomeSession, HomeSession, Value)> {
        let id = self.id;
        let host = &account["host"];
        let listener = serde_json::from_value::<EndpointId>(account["listener"].clone())?;
        let expiry = Instant::now() + Duration::from_secs(50);
        let x = Socket::new(&id.to_string(), 1, Role::Caller, expiry)?;
        let y = Socket::new(&id.to_string(), 1, Role::Answerer, expiry)?;
        let (caller, callee) = (x.ids(), y.ids());
        let offer = |d: DeviceIds| json!({"action":"offerHome","id":id,"host":host,"generation":1,"device":{"leg":d.leg,"media":d.media}});
        let (first, second) = (offer(caller), offer(callee));
        let a = |cmd| dispatch(self.a, self.phone, cmd);
        let b = |cmd| self.callee(cmd);
        assert_eq!(a(&first).await?["peer"], Value::Null);
        assert_eq!(b(&second).await?["peer"], first["device"]);
        assert_eq!(a(&first).await?["peer"], second["device"]);
        let approval = json!({"action":"home","id":id,"host":host,"listener":listener,
            "generation":1,"caller":first["device"],"callee":second["device"]});
        if negative {
            let mut wrong = approval.clone();
            wrong["caller"] = second["device"].clone();
            assert!(dispatch(self.a, self.phone, &wrong).await.is_err());
            wrong = approval.clone();
            wrong["listener"] = host.clone();
            assert!(self.callee(&wrong).await.is_err());
        }
        let pending = a(&approval).await?;
        assert_eq!(pending["ready"], false);
        assert!(pending.get("addresses").is_none());
        assert_eq!(b(&approval).await?["ready"], true);
        let ready = a(&approval).await?;
        assert_eq!(ready["ready"], true);
        assert!((1..=15000).contains(&ready["ttlMs"].as_u64().unwrap()));
        let ip = ready["addresses"][0]
            .as_str()
            .unwrap()
            .parse::<SocketAddr>()?;
        assert!(ip.ip().is_loopback());
        let dest = EndpointAddr::new(listener).with_ip_addr(ip);
        let (xy, yx) = tokio::try_join!(
            x.connect_loopback(listener, dest.clone(), callee),
            y.connect_loopback(listener, dest, caller)
        )?;
        xy.send(b"fixture")?;
        assert_eq!(
            timeout(Duration::from_secs(2), yx.recv()).await??,
            b"fixture"
        );
        Ok((xy, yx, approval))
    }
}

async fn exercise(separate: bool, sleeping: bool) -> Result<()> {
    let mut conf = ServerConfig::default();
    conf.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(conf).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", relay.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    a.peer(bob, "Bob")?;
    b.peer(alice, "Alice")?;
    let (phone, sibling, tablet) = (a.test_device()?, a.test_device()?, b.test_device()?);
    let (mut wa, mut wb) = (a.subscribe(&phone)?, b.subscribe(&tablet)?);
    let ea = bind(a.key.clone(), relays.clone(), true).await?;
    let eb = bind(b.key.clone(), relays.clone(), true).await?;
    for e in [&ea, &eb] {
        e.set_alpns(vec![PROTOCOL.to_vec(), peer::PROTOCOL.to_vec()]);
    }
    let mut a = Shared::new(a).with_federation(ea.clone(), relays.clone());
    if !separate {
        b.set_inviter(alice, a.clone());
    }
    let mut b = Shared::new(b).with_federation(eb.clone(), relays);
    // Inject just the authenticated endpoint capability used by the device
    // dispatcher. Home-to-home control and both media legs use real Iroh.
    a.observer = Some(ea.clone());
    b.observer = Some(eb.clone());
    let la = tokio::spawn(listen(a.clone(), ea.clone()));
    let lb = tokio::spawn(listen(b.clone(), eb.clone()));
    let limit = Duration::from_secs(7);
    timeout(limit, async { tokio::join!(ea.online(), eb.online()) }).await?;
    if separate {
        enable_loopback(&b).await?;
    }
    enable_loopback(&a).await?;
    let id = Uuid::new_v4();
    let homes = json!({"action":"homes","id":id});
    let sync = json!({"action":"sync"});
    let key = format!("ring1.{}", "e".repeat(64));
    let mut sink = if sleeping {
        let route = "1".repeat(64);
        let sink = b.enable_test_rings().await?;
        b.test_ring_route(&tablet, &route).await?;
        b.call_ring(
            tablet.clone(),
            json!({"action":"register","route":route,"callRoute":"2".repeat(64),
            "trigger":"3".repeat(64),"credential":key,"expires":now()+120_000}),
        )
        .await?;
        Some(sink)
    } else {
        dispatch(&b, &tablet, &sync).await?;
        None
    };
    // A media-capable caller must still place an ordinary call when the
    // other home only advertises pepper/calls/1.
    let probe = json!({"action":"sync","probe":bob,
        "media":{"video":true,"screenSend":true,"screenReceive":true}});
    let ready = dispatch(&a, &phone, &probe).await?;
    assert_eq!(ready["videoPeers"], json!([]));
    wb.borrow_and_update();
    dispatch(&a, &phone, &json!({"action":"invite","peer":bob,"id":id})).await?;
    timeout(limit, wb.changed()).await??;
    assert!(dispatch(&a, &phone, &homes).await.is_err());
    wa.borrow_and_update();
    let native = if let Some(rx) = sink.as_mut() {
        let wake = timeout(limit, rx.recv()).await?.unwrap();
        let event = serde_json::from_value::<Uuid>(wake["event"].clone())?;
        let resolved = b
            .call_ring(
                key.clone(),
                json!({"event":event,"request":{"action":"resolve"}}),
            )
            .await?;
        assert_eq!(resolved["active"]["id"], id.to_string());
        Some((key.as_str(), event))
    } else {
        None
    };
    let pair = Pair {
        a: &a,
        b: &b,
        phone: &phone,
        tablet: &tablet,
        native,
        id,
    };
    assert!(pair.callee(&homes).await.is_err());
    let won = pair.callee(&json!({"action":"accept","id":id})).await?;
    assert_eq!(won["active"]["state"], "connected");
    if sleeping {
        assert!(
            b.call_ring(key.clone(), json!({"event":Uuid::new_v4(),"request":homes}))
                .await
                .is_err()
        );
    }
    timeout(limit, wa.changed()).await??;
    assert!(dispatch(&a, &sibling, &homes).await.is_err());
    let roster = dispatch(&a, &phone, &homes).await?;
    let other = pair.callee(&homes).await?;
    assert_eq!(
        roster["homes"].as_array().unwrap().len(),
        if separate { 2 } else { 1 }
    );
    assert!(roster.get("addresses").is_none());
    for host in roster["homes"].as_array().unwrap() {
        assert!(other["homes"].as_array().unwrap().contains(host));
    }
    wa.borrow_and_update();
    wb.borrow_and_update();
    let (one, two, approval) = pair.route(&roster["homes"][0], !separate).await?;
    let second = if separate {
        Some(pair.route(&roster["homes"][1], false).await?)
    } else {
        None
    };
    // A continuation keeps the active peer reachable but cannot renew
    // forwarding consent. Each selected device must still renew explicitly.
    let hold = json!({"action":"sync","holding":id,"media":probe["media"]});
    let active = dispatch(&a, &phone, &hold).await?;
    assert_eq!(active["callsHome"], 1);
    assert_eq!(active["callsObservation"], 1);
    assert_eq!(active["peers"], json!([bob]));
    if sleeping {
        pair.callee(&json!({"action":"lease","id":id})).await?;
    } else {
        dispatch(&b, &tablet, &json!({"action":"sync","holding":id})).await?;
    }
    assert_eq!(dispatch(&a, &phone, &approval).await?["ready"], true);
    assert_eq!(pair.callee(&approval).await?["ready"], true);
    assert!(!wa.has_changed()? && !wb.has_changed()?);
    if separate {
        let mut release = approval.clone();
        release["action"] = json!("releaseHome");
        pair.callee(&release).await?;
        assert!(pair.callee(&approval).await.is_err());
    } else {
        // Force the other side's lease near expiry. A unilateral renewal
        // cannot extend the forwarding window past its consent.
        a.calls.lock().unwrap().live[0].routes.local.consent[1] =
            Some(Instant::now() + Duration::from_millis(350));
        let renewed = dispatch(&a, &phone, &approval).await?;
        assert_eq!(renewed["ready"], true);
        assert!(renewed["ttlMs"].as_u64().unwrap() <= 350);
    }
    assert!(timeout(limit, one.recv()).await?.is_err());
    assert!(dispatch(&a, &phone, &approval).await.is_err());
    tokio::join!(one.close(), two.close());
    if let Some((x, y, _)) = second {
        y.send(b"second")?;
        assert_eq!(timeout(limit, x.recv()).await??, b"second");
        retire(&b, bob).await?;
        assert!(timeout(limit, x.recv()).await?.is_err());
        tokio::join!(x.close(), y.close());
    }
    if sleeping {
        let endpoint = SecretKey::generate().public();
        let permit = pair
            .callee(&json!({"action":"observe","id":id,"generation":2,"endpoint":endpoint}))
            .await?;
        assert_eq!(permit["owner"], bob.to_string());
        assert!(
            permit["ttlMs"]
                .as_u64()
                .is_some_and(|ttl| ttl > 0 && ttl <= 5000)
        );
        wa.borrow_and_update();
        pair.callee(&json!({"action":"signal","id":id,"generation":2,"data":"synthetic recovery"}))
            .await?;
        timeout(limit, wa.changed()).await??;
        let updated = dispatch(&a, &phone, &hold).await?;
        assert_eq!(updated["active"]["signal"]["generation"], 2);
    }
    // Sending End completes locally before the remote home receives Finished.
    wb.borrow_and_update();
    dispatch(&a, &phone, &json!({"action":"end","id":id})).await?;
    timeout(limit, wb.changed()).await??;
    assert!(dispatch(&a, &phone, &homes).await.is_err());
    assert!(pair.callee(&homes).await.is_err());
    la.abort();
    lb.abort();
    tokio::join!(ea.close(), eb.close());
    Ok(())
}

#[tokio::test]
async fn same_home_requires_both_consents_and_stops_at_the_first_expiry() -> Result<()> {
    exercise(false, false).await
}

#[tokio::test]
async fn two_separate_homes_can_run_and_revoke_independent_trials() -> Result<()> {
    exercise(true, false).await
}

#[tokio::test]
async fn sleeping_callee_can_use_both_participating_homes_only_after_winning() -> Result<()> {
    exercise(true, true).await
}
