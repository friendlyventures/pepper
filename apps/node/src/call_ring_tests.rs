use super::*;

async fn ring(db: &Shared, token: &str, body: Value) -> Result<Value> {
    let frame = json!({"path":"/v1/calls/ring","token":token,"body":body});
    Ok(serde_json::from_slice(
        &reply(db.clone(), &serde_json::to_vec(&frame)?).await?,
    )?)
}

struct Phone {
    token: String,
    credential: String,
    route: String,
    registration: Value,
}
impl Phone {
    async fn new(db: &Shared, n: u8) -> Result<Self> {
        let token = db.with_store(|s| s.test_device()).await?;
        let credential = format!("ring1.{:064x}", n);
        let route = format!("{:064x}", n + 10);
        let registration = json!({"action":"register","route":route,"trigger":format!("{:064x}",n+20),
            "callRoute":format!("{:064x}",n+30),"credential":credential,"expires":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis()+120000});
        db.test_ring_route(&token, &route).await?;
        Ok(Self {
            token,
            credential,
            route,
            registration,
        })
    }
    async fn act(&self, db: &Shared, event: &Value, req: Value) -> Result<Value> {
        ring(db, &self.credential, json!({"event":event,"request":req})).await
    }
}

type Sink = tokio::sync::mpsc::UnboundedReceiver<Value>;
async fn next(sink: &mut Sink) -> Result<Value> {
    Ok(timeout(Duration::from_secs(2), sink.recv()).await?.unwrap())
}

#[tokio::test]
async fn ring_retry_with_foreground_sibling_preserves_event_and_stops_on_answer() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let caller = a.test_device()?;
    let mac = b.test_device()?;
    a.peer(bob, "B")?;
    b.peer(alice, "A")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    // Legacy gateways return 400 if the originating clock is slightly ahead.
    let mut sink = b.test_ring_gateway(400, Duration::ZERO).await?;
    let phone = Phone::new(&b, 4).await?;
    let sync = json!({"action":"sync"});
    call(&a, &caller, sync.clone()).await?;
    call(&b, &mac, sync.clone()).await?;
    let invite = |id| json!({"action":"invite","peer":bob,"id":id});
    assert_eq!(
        ring(&b, &phone.token, phone.registration.clone()).await?["status"],
        200
    );
    let id = Uuid::new_v4();
    assert_eq!(call(&a, &caller, invite(id)).await?["status"], 200);
    let first = next(&mut sink).await?;
    assert_eq!(first["action"], "ring");
    let page = call(&b, &mac, sync).await?;
    let active = &page["body"]["active"];
    assert_eq!(active["id"], id.to_string());
    assert!(active.get("ringEvent").is_none());
    assert_eq!(first["expires"], active["expiresAt"]);
    assert_eq!(next(&mut sink).await?, first);
    let resolve = json!({"action":"resolve"});
    assert_eq!(
        phone.act(&b, &first["event"], resolve.clone()).await?["body"]["active"]["id"],
        id.to_string()
    );
    call(&a, &caller, json!({"action":"cancel","id":id})).await?;
    let stopped = next(&mut sink).await?;
    assert_eq!(stopped["action"], "stop");
    assert_eq!(stopped["event"], first["event"]);

    // A current gateway answers 503 for the entire allowed clock difference.
    // Keep the same event and expiry until the first dispatch it can accept.
    let skew = Duration::from_secs(5);
    let mut busy = b.test_ring_gateway(503, skew).await?;
    let delayed = Uuid::new_v4();
    let started = std::time::Instant::now();
    assert_eq!(call(&a, &caller, invite(delayed)).await?["status"], 200);
    let original = next(&mut busy).await?;
    assert_eq!(original["action"], "ring");
    timeout(Duration::from_secs(8), async {
        loop {
            let attempt = busy.recv().await.unwrap();
            assert_eq!(attempt, original);
            if started.elapsed() >= skew {
                break;
            }
        }
    })
    .await?;
    call(&a, &caller, json!({"action":"cancel","id":delayed})).await?;
    assert_eq!(next(&mut busy).await?["event"], original["event"]);
    let mut sink = b.test_ring_gateway(400, Duration::ZERO).await?;

    // Redial. The Mac wins before the phone's pending retry.
    let id = Uuid::new_v4();
    assert_eq!(call(&a, &caller, invite(id)).await?["status"], 200);
    let second = next(&mut sink).await?;
    assert_eq!(second["action"], "ring");
    assert_ne!(first["event"], second["event"]);
    let answer = call(&b, &mac, json!({"action":"accept","id":id})).await?;
    assert_eq!(answer["body"]["active"]["state"], "connected");
    let stopped = next(&mut sink).await?;
    assert_eq!(stopped["action"], "stop");
    assert_eq!(stopped["event"], second["event"]);
    assert!(phone.act(&b, &second["event"], resolve).await?["body"]["active"].is_null());
    assert!(
        timeout(Duration::from_millis(500), sink.recv())
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn sleeping_devices_one_answer_and_no_mailbox_access() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("receiver");
    let caller = Store::open(&root.path().join("caller"), Some("A"))?;
    let receiver = Store::open(&path, Some("B"))?;
    let (alice, bob) = (caller.account.id, receiver.account.id);
    let primary = caller.test_device()?;
    caller.peer(bob, "B")?;
    receiver.peer(alice, "A")?;
    let caller = Shared::new(caller);
    let (left, right) = {
        let db = Shared::new(receiver);
        let left = Phone::new(&db, 1).await?;
        let right = Phone::new(&db, 2).await?;
        assert_eq!(
            ring(&db, &left.token, left.registration.clone()).await?["status"],
            409
        );
        let _sink = db.enable_test_rings().await?;
        assert_eq!(
            ring(&db, &right.token, left.registration.clone()).await?["status"],
            409
        );
        for phone in [&left, &right] {
            assert_eq!(
                ring(&db, &phone.token, phone.registration.clone()).await?["status"],
                200
            );
        }
        (left, right)
    };

    // Reopen as a hosted account. Neither receiver has a foreground lease.
    let mut receiver = Store::open(&path, None)?;
    receiver.set_inviter(alice, caller.clone());
    let db = Shared::new(receiver);
    let mut sink = db.enable_test_rings().await?;
    let probe = json!({"action":"sync","probe":bob});
    let page = call(&caller, &primary, probe.clone()).await?;
    assert_eq!(page["body"]["peers"], json!([bob]));
    assert!(sink.try_recv().is_err());
    assert_eq!(
        call(&db, &left.credential, json!({"action":"sync"})).await?["status"],
        401
    );
    let read = json!({"path":"/v1/sync?after=0","token":left.credential});
    let denied: Value =
        serde_json::from_slice(&reply(db.clone(), &serde_json::to_vec(&read)?).await?)?;
    assert_eq!(denied["status"], 401);

    let id = Uuid::new_v4();
    let invite = json!({"action":"invite","peer":bob,"id":id});
    let page = call(&caller, &primary, invite.clone()).await?;
    assert_eq!(page["status"], 200);
    call(&caller, &primary, invite).await?;
    let (mut l, mut r) = (next(&mut sink).await?, next(&mut sink).await?);
    if l["route"] != left.route {
        std::mem::swap(&mut l, &mut r);
    }
    for push in [&l, &r] {
        assert_eq!(push.as_object().unwrap().len(), 5);
        assert_eq!(push["action"], "ring");
        assert_eq!(push["expires"], page["body"]["active"]["expiresAt"]);
        assert_ne!(push["event"], id.to_string());
        assert_eq!(
            Uuid::parse_str(push["event"].as_str().unwrap())?.get_version_num(),
            4
        );
    }
    assert_eq!(r["route"], right.route);
    let (l, r) = (&l["event"], &r["event"]);
    assert_ne!(l, r);
    assert!(sink.try_recv().is_err());
    let resolve = json!({"action":"resolve"});
    let accept = json!({"action":"accept","id":id});
    let ringing = json!({"action":"ringing","id":id});
    assert_eq!(left.act(&db, l, ringing.clone()).await?["status"], 409);
    assert_eq!(left.act(&db, l, accept.clone()).await?["status"], 409);
    assert!(left.act(&db, r, resolve.clone()).await?["body"]["active"].is_null());
    for (phone, event) in [(&left, l), (&right, r)] {
        let resolved = phone.act(&db, event, resolve.clone()).await?;
        assert_eq!(resolved["body"]["active"]["ringEvent"], *event);
        assert_eq!(resolved["body"]["active"]["state"], "ringing");
        assert_eq!(resolved["body"]["callsRingback"], 1);
        assert_eq!(resolved["body"].as_object().unwrap().len(), 3);
        assert_eq!(phone.act(&db, event, resolve.clone()).await?, resolved);
        assert_eq!(
            phone
                .act(&db, event, json!({"action":"sync","id":id,"probe":alice}))
                .await?["status"],
            400
        );
        assert_eq!(
            phone
                .act(
                    &db,
                    event,
                    json!({"action":"signal","id":id,"data":"x","generation":1})
                )
                .await?["status"],
            409
        );
    }
    let pending = call(&caller, &primary, json!({"action":"sync"})).await?;
    assert_eq!(pending["body"]["active"]["ringing"], false);
    assert!(left.act(&db, r, ringing.clone()).await?["body"]["active"].is_null());
    assert_eq!(
        left.act(&db, l, json!({"action":"ringing","id":Uuid::new_v4()}))
            .await?["status"],
        409
    );
    assert_eq!(left.act(&db, l, ringing.clone()).await?["status"], 200);
    let presented = call(&caller, &primary, json!({"action":"sync"})).await?;
    assert_eq!(presented["body"]["active"]["ringing"], true);
    assert_eq!(right.act(&db, r, ringing.clone()).await?["status"], 200);
    assert_eq!(
        call(&caller, &primary, json!({"action":"sync"})).await?,
        presented
    );
    let (x, y) = tokio::try_join!(
        left.act(&db, l, accept.clone()),
        right.act(&db, r, accept.clone())
    )?;
    let (winner, win, loser, lose) = if x["body"]["active"].is_null() {
        (&right, r, &left, l)
    } else {
        (&left, l, &right, r)
    };
    assert_ne!(x["body"]["active"].is_null(), y["body"]["active"].is_null());
    let stop = next(&mut sink).await?;
    assert_eq!(stop["event"], *lose);
    assert_eq!(stop["action"], "stop");
    assert!(loser.act(&db, lose, resolve.clone()).await?["body"]["active"].is_null());
    for req in [
        accept,
        json!({"action":"lease","id":id}),
        json!({"action":"signal","id":id,"generation":1,"data":"voice"}),
    ] {
        let p = winner.act(&db, win, req).await?;
        assert_eq!(p["body"]["active"]["state"], "connected");
        assert_eq!(p["body"]["active"]["ringEvent"], *win);
    }
    let page = call(&caller, &primary, json!({"action":"sync"})).await?;
    assert_eq!(page["body"]["active"]["signal"]["data"], "voice");
    let end = json!({"action":"end","id":id});
    assert!(winner.act(&db, win, end).await?["body"]["active"].is_null());
    assert_eq!(next(&mut sink).await?["event"], *win);

    let second = Uuid::new_v4();
    call(
        &caller,
        &primary,
        json!({"action":"invite","peer":bob,"id":second}),
    )
    .await?;
    let (p, q) = (next(&mut sink).await?, next(&mut sink).await?);
    assert!(winner.act(&db, win, ringing).await?["body"]["active"].is_null());
    assert_eq!(
        call(&caller, &primary, json!({"action":"sync"})).await?["body"]["active"]["ringing"],
        false
    );
    let event = if p["route"] == winner.route {
        &p["event"]
    } else {
        &q["event"]
    };
    assert!(winner.act(&db, win, resolve.clone()).await?["body"]["active"].is_null());
    assert_eq!(
        winner.act(&db, event, resolve.clone()).await?["body"]["active"]["id"],
        second.to_string()
    );
    call(&caller, &primary, json!({"action":"cancel","id":second})).await?;
    for _ in 0..2 {
        assert_eq!(next(&mut sink).await?["action"], "stop");
    }
    assert!(winner.act(&db, event, resolve.clone()).await?["body"]["active"].is_null());
    for phone in [winner, loser] {
        assert_eq!(
            ring(&db, &phone.token, json!({"action":"disable"})).await?["status"],
            200
        );
        assert_eq!(phone.act(&db, event, resolve.clone()).await?["status"], 401);
    }
    assert_eq!(
        call(&caller, &primary, probe).await?["body"]["peers"],
        json!([])
    );
    Ok(())
}

#[tokio::test]
async fn native_ring_tracks_foreground_and_stops_on_rotation_or_revocation() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let token = a.test_device()?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let mut sink = b.enable_test_rings().await?;
    let phone = Phone::new(&b, 3).await?;
    let paired = &phone.token;
    assert_eq!(
        ring(&b, paired, phone.registration.clone()).await?["status"],
        200
    );
    let invite = |id| json!({"action":"invite","peer":bob,"id":id});
    let sync = json!({"action":"sync"});
    call(&a, &token, sync.clone()).await?;
    let id = Uuid::new_v4();
    assert_eq!(call(&a, &token, invite(id)).await?["status"], 409);
    assert!(sink.try_recv().is_err());
    a.run(move |s| s.peer(bob, "B")).await?;
    b.run(move |s| s.peer(alice, "A")).await?;
    let mut video = invite(Uuid::new_v4());
    video["mode"] = json!("video");
    call(
        &a,
        &token,
        json!({"action":"sync","media":{"video":true,"screenSend":false,"screenReceive":false}}),
    )
    .await?;
    assert_eq!(call(&a, &token, video).await?["status"], 409);
    assert!(sink.try_recv().is_err());
    call(&a, &token, invite(id)).await?;
    let event = next(&mut sink).await?["event"].clone();
    let page = call(&b, paired, sync.clone()).await?;
    assert_eq!(page["body"]["active"]["ringEvent"], event);
    let mut registration = phone.registration.clone();
    let credential = format!("ring1.{}", "a".repeat(64));
    registration["credential"] = json!(credential);
    assert_eq!(ring(&b, paired, registration).await?["status"], 200);
    let stop = next(&mut sink).await?;
    assert_eq!(stop["event"], event);
    assert_eq!(stop["action"], "stop");
    let resolve = json!({"action":"resolve"});
    assert_eq!(phone.act(&b, &event, resolve.clone()).await?["status"], 401);
    let ordinary = call(&b, paired, sync.clone()).await?;
    assert_eq!(ordinary["body"]["active"]["id"], id.to_string());
    assert!(ordinary["body"]["active"].get("ringEvent").is_none());
    // JS may still hold the pre-rotation snapshot. Ordinary acceptance must
    // succeed on its foreground lease without granting a new native route.
    let accepted = call(&b, paired, json!({"action":"accept","id":id})).await?;
    assert_eq!(accepted["body"]["active"]["state"], "connected");
    assert!(accepted["body"]["active"].get("ringEvent").is_none());
    call(&b, paired, json!({"action":"end","id":id})).await?;

    let id = Uuid::new_v4();
    call(&a, &token, invite(id)).await?;
    let event = next(&mut sink).await?["event"].clone();
    let req = |v: Value| json!({"event":event,"request":v});
    ring(&b, &credential, req(resolve.clone())).await?;
    let answer = ring(&b, &credential, req(json!({"action":"accept","id":id}))).await?;
    assert_eq!(answer["body"]["active"]["state"], "connected");
    assert_eq!(
        call(&b, paired, sync.clone()).await?["body"]["active"]["ringEvent"],
        event
    );
    b.run(|s| s.revoke(&s.devices()?[0].0)).await?;
    assert_eq!(ring(&b, &credential, req(resolve)).await?["status"], 401);
    let closed = call(&a, &token, sync).await?;
    assert!(closed["body"]["active"].is_null());
    assert_eq!(closed["body"]["history"][1]["outcome"], "interrupted");
    assert_eq!(next(&mut sink).await?["action"], "stop");
    Ok(())
}
