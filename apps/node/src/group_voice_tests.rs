use super::*;
use serde_json::{Value, json};

struct Client {
    db: Shared,
    token: String,
    id: EndpointId,
}
impl Client {
    async fn post(&self, cmd: Value) -> Result<Value> {
        self.db
            .calls(self.token.clone(), serde_json::from_value(cmd)?)
            .await
    }
    async fn group(&self, mut cmd: Value) -> Result<Value> {
        cmd["action"] = json!("group");
        self.post(cmd).await
    }
    async fn sync(&self) -> Result<Value> {
        self.group(json!({"op":"sync"})).await
    }
    async fn join(&self, id: Uuid) -> Result<Value> {
        self.group(json!({"op":"join","id":id})).await
    }
    async fn edge(&self, to: &Self) -> Result<Value> {
        let page = self.sync().await?;
        Ok(page["active"]["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["peer"] == to.id.to_string())
            .unwrap()
            .clone())
    }
    async fn leave(&self, id: Uuid) -> Result<Value> {
        self.group(json!({"op":"leave","id":id})).await
    }
    async fn connect(&self, to: &Self, id: Uuid) -> Result<Value> {
        let edge = self.edge(to).await?;
        let other = to.edge(self).await?;
        assert_ne!(edge["role"], other["role"]);
        assert_eq!(edge["id"], other["id"]);
        assert_eq!(
            Uuid::parse_str(edge["id"].as_str().unwrap())?.get_version_num(),
            4
        );
        for (a, b) in [(self, to), (to, self)] {
            let signal = json!({"op":"signal","id":id,"edge":edge["id"],"peer":b.id,"generation":1,"data":"synthetic candidate"});
            a.group(signal.clone()).await?;
            a.group(signal).await?;
        }
        let mut ready = json!({"op":"ready","id":id,"edge":edge["id"],"peer":to.id,"generation":1,"peerGeneration":2});
        assert!(self.group(ready.clone()).await.is_err());
        ready["peerGeneration"] = json!(1);
        self.group(ready.clone()).await?;
        assert_eq!(self.edge(to).await?["ready"], false);
        ready["peer"] = json!(self.id);
        to.group(ready).await?;
        assert_eq!(self.edge(to).await?["ready"], true);
        Ok(edge["id"].clone())
    }
}

fn accounts(root: &std::path::Path) -> Result<([Client; 4], String)> {
    let mut a = Store::open(&root.join("a"), Some("A"))?;
    let mut b = Store::open(&root.join("b"), Some("B"))?;
    let mut c = Store::open(&root.join("c"), Some("C"))?;
    pair(&a, &b)?;
    pair(&a, &c)?;
    let g = a.create_group(None, &[b.account.id, c.account.id])?;
    join(&mut a, &mut b, &g)?;
    join(&mut a, &mut c, &g)?;
    transfer(&a, &b, &g)?;
    assert!(!b.trusted(c.account.id)?);
    let (ia, ib, ic) = (a.account.id, b.account.id, c.account.id);
    let (ta, tb, tc, ts) = (
        a.test_device()?,
        b.test_device()?,
        c.test_device()?,
        b.test_device()?,
    );
    let a = Shared::new(a);
    b.set_inviter(ia, a.clone());
    c.set_inviter(ia, a.clone());
    let b = Shared::new(b);
    Ok((
        [
            Client {
                db: a,
                id: ia,
                token: ta,
            },
            Client {
                db: b.clone(),
                id: ib,
                token: tb,
            },
            Client {
                db: Shared::new(c),
                id: ic,
                token: tc,
            },
            Client {
                db: b,
                id: ib,
                token: ts,
            },
        ],
        g,
    ))
}

#[tokio::test]
async fn authenticated_three_way_admission_and_pair_survival() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let ([a, b, c, sibling], g) = accounts(dir.path())?;
    let id = Uuid::new_v4();
    let sync = json!({"action":"sync"});
    assert_eq!(a.post(sync.clone()).await?["callsGroupVoice"], 1);
    b.post(sync.clone()).await?;
    b.sync().await?;
    sibling.sync().await?;
    let probe = json!({"op":"sync","probe":g});
    assert!(a.group(probe.clone()).await?["eligible"].is_null());
    c.sync().await?;
    assert_eq!(a.group(probe.clone()).await?["eligible"], g);
    let mut wake = b.db.store.lock().unwrap().subscribe(&sibling.token)?;
    let start = json!({"op":"start","group":g,"id":id});
    assert_eq!(a.group(start.clone()).await?["active"]["state"], "waiting");
    assert!(wake.has_changed()?);
    let direct = json!({"action":"invite","peer":b.id,"id":Uuid::new_v4()});
    assert!(a.post(direct.clone()).await.is_err());
    let ring = b.sync().await?;
    assert_eq!(ring["active"]["state"], "invited");
    assert_eq!(ring["active"]["edges"], json!([]));
    assert!(b.post(sync.clone()).await?["active"].is_null());
    b.join(id).await?;
    assert!(sibling.join(id).await.is_err());
    assert!(sibling.sync().await?["active"].is_null());
    let ab = a.connect(&b, id).await?;
    assert_eq!(a.sync().await?["active"]["state"], "connected");
    assert!(!c.sync().await?.to_string().contains("synthetic candidate"));
    c.join(id).await?;
    let ac = a.connect(&c, id).await?;
    let pending = c.sync().await?;
    assert_eq!(pending["active"]["state"], "joining");
    assert_eq!(pending["active"]["members"], json!([a.id, b.id]));
    let bc = b.edge(&c).await?["id"].clone();
    assert_ne!(ab, ac);
    assert_ne!(ab, bc);
    let mut failure = json!({"op":"failed","id":id,"edge":ac,"peer":c.id});
    assert!(b.group(failure.clone()).await.is_err());
    failure["edge"] = bc;
    b.group(failure).await?;
    assert!(c.sync().await?["active"].is_null());
    assert!(c.join(id).await.is_err());
    assert_eq!(a.edge(&b).await?["id"], ab);
    assert_eq!(b.edge(&a).await?["ready"], true);
    assert_eq!(
        a.sync().await?["active"]["edges"].as_array().unwrap().len(),
        1
    );
    wake.borrow_and_update();
    a.leave(id).await?;
    assert!(wake.has_changed()?);
    let history = sibling.sync().await?;
    assert!(history["active"].is_null());
    assert_eq!(history["history"][0]["outcome"], "completed");
    assert!(!history.to_string().contains("synthetic candidate"));
    assert!(a.group(start).await?["active"].is_null());
    assert_eq!(a.post(direct.clone()).await?["active"]["state"], "ringing");
    assert!(a.group(probe).await?["eligible"].is_null());
    a.post(json!({"action":"cancel","id":direct["id"]})).await?;
    Ok(())
}

#[tokio::test]
async fn full_mesh_then_revocation_and_signed_roster_removal() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let ([a, b, c, sibling], g) = accounts(dir.path())?;
    for client in [&a, &b, &c, &sibling] {
        client.sync().await?;
    }
    let start = |id| json!({"op":"start","group":g,"id":id});
    let id = Uuid::new_v4();
    a.group(start(id)).await?;
    b.join(id).await?;
    c.join(id).await?;
    assert!(
        c.sync().await?["active"]["edges"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let ab = a.connect(&b, id).await?;
    a.connect(&c, id).await?;
    b.connect(&c, id).await?;
    assert_eq!(
        c.sync().await?["active"]["members"],
        json!([a.id, b.id, c.id])
    );
    c.leave(id).await?;
    assert_eq!(a.edge(&b).await?["id"], ab);
    b.leave(id).await?;
    let second = Uuid::new_v4();
    a.group(start(second)).await?;
    b.join(second).await?;
    assert_ne!(a.connect(&b, second).await?, ab);
    c.join(second).await?;
    c.db.run(|s| s.revoke(&s.devices()?[0].0)).await?;
    assert!(c.sync().await.is_err());
    assert_eq!(a.edge(&b).await?["ready"], true);
    let group = g.clone();
    let peer = b.id;
    a.db.run(move |s| s.remove_group(&group, peer)).await?;
    assert!(b.sync().await?["active"].is_null());
    let page = a.group(json!({"op":"sync","probe":g,"after":1})).await?;
    assert!(page["eligible"].is_null());
    assert_eq!(page["history"][0]["outcome"], "interrupted");
    assert_eq!(page["history"].as_array().unwrap().len(), 1);
    Ok(())
}

#[tokio::test]
async fn expired_offers_and_unanswered_invites_release_only_pending_seats() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let ([a, b, c, _], g) = accounts(dir.path())?;
    for client in [&a, &b, &c] {
        client.sync().await?;
    }
    let start = |id| json!({"op":"start","group":g,"id":id});
    let id = Uuid::new_v4();
    a.group(start(id)).await?;
    b.join(id).await?;
    let ab = a.connect(&b, id).await?;
    c.join(id).await?;
    a.connect(&c, id).await?;
    // A-C is ready but B-C never completes. Advance the expiry pass, not the wall clock.
    a.db.calls
        .lock()
        .unwrap()
        .expire_rooms(None, now() + 30_001)?;
    assert!(c.sync().await?["active"].is_null());
    let retained = a.edge(&b).await?;
    assert_eq!(retained["id"], ab);
    assert!(retained["signal"].is_null());
    assert_eq!(retained["ready"], true);
    a.leave(id).await?;

    a.group(start(Uuid::new_v4())).await?;
    a.db.calls
        .lock()
        .unwrap()
        .expire_rooms(None, now() + 30_001)?;
    let missed = b.sync().await?;
    assert!(missed["active"].is_null());
    assert_eq!(missed["history"][1]["outcome"], "missed");
    assert_eq!(missed["missed"], 1);
    assert_eq!(
        a.group(json!({"op":"sync","probe":g})).await?["eligible"],
        g
    );
    Ok(())
}

#[tokio::test]
async fn group_seen_survives_upgrade_restart_and_offline_retries() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = &dir.path().join("reader");
    let (phone, laptop) = {
        let s = Store::open(path, Some("Reader"))?;
        // A pre-cursor archive with two missed group invitations and an unread direct call.
        s.db.execute_batch(
            "DROP TRIGGER missed_group_invitation;
            DROP TRIGGER retire_group_cursor;
            DROP TABLE group_call_cursor;",
        )?;
        let peer = iroh::SecretKey::generate().public().to_string();
        let group = format!("group:{peer}:{}", Uuid::new_v4());
        for _ in 0..2 {
            s.db.execute(
                "INSERT INTO group_call_history(id,group_id,starter,started,ended,outcome)
                 VALUES(?,?,?,1,2,'missed')",
                params![Uuid::new_v4().to_string(), group, peer],
            )?;
        }
        s.db.execute(
            "INSERT INTO call_history(id,peer,direction,started,ended,outcome)
             VALUES(?,?,'incoming',1,2,'missed')",
            params![Uuid::new_v4().to_string(), peer],
        )?;
        (s.test_device()?, s.test_device()?)
    };

    {
        let db = Shared::new(Store::open(path, None)?);
        let id = db.store.lock().unwrap().account.id;
        let a = Client {
            db: db.clone(),
            token: phone,
            id,
        };
        let b = Client {
            db,
            token: laptop.clone(),
            id,
        };
        let page = b.group(json!({"op":"sync","after":2})).await?;
        assert_eq!(page["history"], json!([]));
        assert_eq!(page["missed"], 2);
        assert_eq!(page["seen"], 0);
        let mut wake = b.db.store.lock().unwrap().subscribe(&b.token)?;
        let seen = |n: i64| json!({"op":"seen","through":n});
        for invalid in [-1, 3, i64::MAX] {
            assert!(a.group(seen(invalid)).await.is_err());
        }
        assert!(!wake.has_changed()?);
        let marked = a.group(seen(1)).await?;
        assert!(wake.has_changed()?);
        wake.borrow_and_update();
        let sibling = b.sync().await?;
        assert_eq!(sibling["missed"], 1);
        assert_eq!(sibling["seen"], 1);
        assert_eq!(sibling["callsRevision"], marked["callsRevision"]);
        assert_ne!(marked["callsRevision"], page["callsRevision"]);
        for stale in [1, 0] {
            let retry = b.group(seen(stale)).await?;
            assert_eq!(retry["callsRevision"], marked["callsRevision"]);
            assert_eq!(retry["seen"], 1);
            assert_eq!(retry["missed"], 1);
        }
        assert!(!wake.has_changed()?);
        let direct = b.post(json!({"action":"sync"})).await?;
        assert_eq!(direct["missed"], 1);
        assert_eq!(direct["seen"], 0);
    }

    let db = Shared::new(Store::open(path, None)?);
    let id = db.store.lock().unwrap().account.id;
    let b = Client {
        db,
        token: laptop,
        id,
    };
    let reopened = b.sync().await?;
    assert_eq!(reopened["missed"], 1);
    assert_eq!(reopened["seen"], 1);
    assert_eq!(
        b.post(json!({"action":"seen","through":1})).await?["missed"],
        0
    );
    assert_eq!(b.sync().await?["missed"], 1);
    assert_eq!(
        b.group(json!({"op":"seen","through":2})).await?["missed"],
        0
    );
    let s = b.db.store.lock().unwrap();
    s.db.execute("INSERT INTO retirement VALUES(1,?)", [now()])?;
    for table in ["group_call_history", "group_call_cursor"] {
        let rows: i64 =
            s.db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
        assert_eq!(rows, 0);
    }
    Ok(())
}
