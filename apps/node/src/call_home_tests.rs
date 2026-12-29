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
    id: Uuid,
}

impl Pair<'_> {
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
        let b = |cmd| dispatch(self.b, self.tablet, cmd);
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
            assert!(dispatch(self.b, self.tablet, &wrong).await.is_err());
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

async fn exercise(separate: bool) -> Result<()> {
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
    dispatch(&b, &tablet, &sync).await?;
    dispatch(&a, &phone, &json!({"action":"sync","probe":bob})).await?;
    wb.borrow_and_update();
    dispatch(&a, &phone, &json!({"action":"invite","peer":bob,"id":id})).await?;
    timeout(limit, wb.changed()).await??;
    assert!(dispatch(&a, &phone, &homes).await.is_err());
    wa.borrow_and_update();
    dispatch(&b, &tablet, &json!({"action":"accept","id":id})).await?;
    timeout(limit, wa.changed()).await??;
    assert!(dispatch(&a, &sibling, &homes).await.is_err());
    let roster = dispatch(&a, &phone, &homes).await?;
    let other = dispatch(&b, &tablet, &homes).await?;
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
    let pair = Pair {
        a: &a,
        b: &b,
        phone: &phone,
        tablet: &tablet,
        id,
    };
    let (one, two, approval) = pair.route(&roster["homes"][0], !separate).await?;
    let second = if separate {
        Some(pair.route(&roster["homes"][1], false).await?)
    } else {
        None
    };
    assert!(!wa.has_changed()? && !wb.has_changed()?);
    if separate {
        let mut release = approval.clone();
        release["action"] = json!("releaseHome");
        dispatch(&b, &tablet, &release).await?;
        assert!(dispatch(&b, &tablet, &approval).await.is_err());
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
    dispatch(&a, &phone, &json!({"action":"end","id":id})).await?;
    assert!(dispatch(&a, &phone, &homes).await.is_err());
    la.abort();
    lb.abort();
    tokio::join!(ea.close(), eb.close());
    Ok(())
}

#[tokio::test]
async fn same_home_requires_both_consents_and_stops_at_the_first_expiry() -> Result<()> {
    exercise(false).await
}

#[tokio::test]
async fn two_separate_homes_can_run_and_revoke_independent_trials() -> Result<()> {
    exercise(true).await
}
