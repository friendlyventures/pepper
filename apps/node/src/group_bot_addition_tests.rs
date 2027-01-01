use super::*;
use crate::bots::Hub;
use serde_json::{Value, from_value, json};
use std::path::Path;

fn setup(root: &Path) -> Result<(Store, Hub, EndpointId, String)> {
    let mut owner = Store::open(&root.join("Owner"), Some("Owner"))?;
    owner
        .db
        .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let (hub, bot, token) = assigned_group_bot(&mut owner, root)?;
    hub.set_access(
        bot,
        from_value(json!({
            "revision":0, "groupMode":"none", "groups":[], "directMessages":true,
            "ownerAlerts":true, "personalApps":true, "ownerVoice":true
        }))?,
    )?;
    owner.sync_bots()?;
    Ok((owner, hub, bot, token))
}

fn review(store: &Store, group: &str, bot: EndpointId, updates: bool) -> Result<Value> {
    let profile = store.bots.as_ref().unwrap().profile(bot)?.unwrap();
    Ok(
        json!({"action":"addBot","requestId":Uuid::new_v4(),"group":group,
        "botAdditionRevision":store.bot_addition_revision(group)?,
        "bot":{"id":bot,"accessRevision":store.bot_access_revision(bot)?,
               "operator":profile.operator,"profileVersion":profile.version,
               "allowGroup":true,"allowUpdates":updates}}),
    )
}

#[tokio::test]
async fn paired_retry_does_not_restore_updates() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (mut owner, hub, bot, token) = setup(root.path())?;
    let worker = hub.authenticate(&token, "direct").unwrap();
    let keep = owner.create_group(Some("Keep"), &[])?;
    let group = owner.create_group(Some("Dinner"), &[])?;
    let other = owner.create_group(Some("Other"), &[])?;
    let first = review(&owner, &keep, bot, false)?;
    let request = review(&owner, &group, bot, true)?;
    let phone = owner.test_device()?;
    let tablet = owner.test_device()?;
    let db = Shared::new(owner);
    let submit = async |body| db.group_action(phone.clone(), from_value(body)?).await;
    let sync = async || {
        db.group_action(
            tablet.clone(),
            from_value(json!({"action":"sync","after":0}))?,
        )
        .await
    };
    let mut denied = first.clone();
    denied["bot"]["allowGroup"] = json!(false);
    assert!(matches!(
        submit(denied).await.unwrap_err().downcast_ref::<Denied>(),
        Some(Denied::GroupBotApproval)
    ));
    assert_eq!(hub.access(bot)?.groups.len(), 0);
    submit(first).await?;
    assert_eq!(hub.access(bot)?.groups, [keep.clone()]);
    let receipt = submit(request.clone()).await?;
    assert_eq!(receipt["ok"], true);
    assert_eq!(
        db.group_action(tablet.clone(), from_value(request.clone())?)
            .await?,
        receipt
    );
    let mut tampered = request.clone();
    tampered["bot"]["allowUpdates"] = json!(false);
    assert!(matches!(
        submit(tampered).await.unwrap_err().downcast_ref::<Denied>(),
        Some(Denied::GroupBotConflict)
    ));
    let page = sync().await?;
    let groups = page["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    let find = |id: &str| groups.iter().find(|v| v["id"] == id).unwrap();
    assert!(find(&keep)["group"]["members"][1]["bot"]["posting"]["destinationId"].is_null());
    assert_eq!(
        find(&group)["group"]["botAccessRevision"],
        receipt["botAccessRevision"]
    );
    assert_ne!(
        find(&group)["group"]["botAdditionRevision"],
        request["botAdditionRevision"]
    );
    assert!(find(&other)["group"]["members"].as_array().unwrap().len() == 1);
    let notices = page["messages"].as_array().unwrap();
    assert_eq!(notices.len(), 3);
    assert!(notices.iter().all(|entry| entry["botNotice"] == true));
    let policy = hub.access(bot)?;
    assert!(worker.valid() && policy.personal_apps && policy.owner_voice && policy.owner_alerts);
    assert_eq!(policy.groups.len(), 2);
    assert!(policy.groups.contains(&keep) && policy.groups.contains(&group));
    assert!(!hub.permits_group(bot, hub.owner(), &other)?);
    let g = group.clone();
    db.run(move |s| {
        let (grant, dest) = s.posting_seat(&g, bot)?.unwrap();
        assert!(dest.is_some());
        s.set_group_posting(&g, bot, grant, false, dest.as_deref())?;
        Ok(())
    })
    .await?;
    submit(request.clone()).await?;
    let g = group.clone();
    let repeat = db
        .run(move |s| {
            assert!(s.posting_seat(&g, bot)?.unwrap().1.is_none());
            s.remove_group(&g, bot)?;
            review(s, &g, bot, false)
        })
        .await?;
    assert!(submit(request).await.is_err());
    submit(repeat).await?;
    // Already-selected group, new seat only.
    assert_eq!(hub.access(bot)?, policy);
    Ok(())
}

#[tokio::test]
async fn stale_access_profile_and_pending_invitation_cannot_approve_or_probe() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (mut owner, hub, bot, _) = setup(root.path())?;
    let contact = Store::open(&root.path().join("friend"), Some("Friend"))?;
    pair(&owner, &contact)?;
    let group = owner.create_group(Some("Dinner"), &[contact.account.id])?;
    let old = review(&owner, &group, bot, false)?;
    owner.remove_group(&group, contact.account.id)?;
    owner.add_group(&group, &[contact.account.id])?;
    let valid = review(&owner, &group, bot, false)?;
    assert_ne!(old["botAdditionRevision"], valid["botAdditionRevision"]);
    let mut stale_operator = valid.clone();
    stale_operator["bot"]["operator"] = json!("Former");
    let mut stale_profile = valid.clone();
    stale_profile["bot"]["profileVersion"] = json!(100);
    let phone = owner.test_device()?;
    let db = Shared::new(owner);
    let submit = async |body| db.group_action(phone.clone(), from_value(body)?).await;
    for req in [old, stale_operator, stale_profile] {
        assert!(matches!(
            submit(req).await.unwrap_err().downcast_ref::<Denied>(),
            Some(Denied::GroupBotStale)
        ));
    }
    // No endpoint in this test. The still-pending contact must be checked.
    assert!(matches!(
        submit(valid.clone())
            .await
            .unwrap_err()
            .downcast_ref::<Denied>(),
        Some(Denied::GroupBotUnreachable)
    ));
    db.run(move |s| {
        s.block_bot(bot, true)?;
        s.block_bot(bot, false)?;
        Ok(())
    })
    .await?;
    assert!(matches!(
        submit(valid).await.unwrap_err().downcast_ref::<Denied>(),
        Some(Denied::GroupBotStale)
    ));
    assert!(hub.access(bot)?.groups.is_empty());
    db.with_store(move |s| {
        assert!(!s.group_has_bot_history(&group)?);
        Ok(())
    })
    .await?;
    Ok(())
}

#[test]
fn interrupted_existing_group_approval_recovers_only_an_unchanged_durable_seat() -> Result<()> {
    for scenario in [
        "failed archive",
        "failed policy",
        "reopen",
        "removed",
        "new policy",
        "blocked",
    ] {
        let root = tempfile::tempdir()?;
        let (mut owner, hub, bot, _) = setup(root.path())?;
        let group = owner.create_group(Some("Dinner"), &[])?;
        let before = hub.access(bot)?;
        let pick = from_value(review(&owner, &group, bot, true)?["bot"].clone())?;
        let reg = Connection::open(root.path().join("bots.sqlite"))?;
        let tx = owner.db.unchecked_transaction()?;
        let profile = hub.profile(bot)?.unwrap();
        let grant = owner.install_group_bot(&group, &profile)?;
        owner.install_group_posting(&group, &profile, grant, true)?;
        if scenario == "failed archive" {
            tx.execute_batch("CREATE TABLE fail_commit(id TEXT REFERENCES group_chats(id) DEFERRABLE INITIALLY DEFERRED);
                    INSERT INTO fail_commit VALUES('missing');")?;
        } else if scenario == "failed policy" {
            reg.execute_batch(
                "CREATE TRIGGER interrupt BEFORE UPDATE ON bot_policies
                BEGIN SELECT RAISE(ABORT,'interrupt'); END;",
            )?;
        } else {
            // A deferred constraint fails only at registry commit, after
            // the archive has durably recorded the new seat.
            reg.execute_batch(
                "CREATE TABLE fail_commit(id TEXT REFERENCES bots(id) DEFERRABLE INITIALLY DEFERRED);
                 CREATE TRIGGER interrupt BEFORE UPDATE ON bot_policies
                 BEGIN INSERT INTO fail_commit VALUES('missing'); END;",
            )?;
        }
        assert!(
            hub.commit_group_addition(tx, owner.account.id, &group, grant, &pick)
                .is_err()
        );
        reg.execute_batch("DROP TRIGGER IF EXISTS interrupt;")?;
        assert_eq!(hub.access(bot)?, before);
        assert_eq!(
            owner.posting_seat(&group, bot)?.is_some(),
            !scenario.starts_with("failed")
        );
        match scenario {
            "removed" => owner.remove_group(&group, bot)?,
            "new policy" => {
                let mut changed = before;
                changed.owner_alerts = false;
                hub.set_access(bot, changed)?;
            }
            "blocked" => {
                owner.block_bot(bot, true)?;
                owner.block_bot(bot, false)?;
            }
            _ => {}
        }
        drop(owner);
        drop(hub);
        let mut owner = Store::open(&root.path().join("Owner"), None)?;
        let hub = Hub::open(root.path(), owner.account.id, "Operator", vec![])?;
        owner.bots = Some(hub.clone());
        owner.sync_bots()?;
        owner.sync_bots()?;
        assert_eq!(
            hub.permits_group(bot, owner.account.id, &group)?,
            scenario == "reopen"
        );
        assert_eq!(
            reg.query_row("SELECT count(*) FROM bot_pending_seat_access", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
    }
    Ok(())
}

#[tokio::test]
async fn group_app_initial_placement_requires_current_review_and_never_enables_posting()
-> Result<()> {
    let root = tempfile::tempdir()?;
    let (mut owner, hub, bot, token) = setup(root.path())?;
    let worker = hub.authenticate(&token, "direct").unwrap();
    let group = owner.create_group(Some("Dinner"), &[])?;
    let declaration = || Some(("list".into(), "List".into(), "Shop together".into(), true));
    let creation = || {
        Some(json!({"label":"List name","placeholder":"Groceries","submit":"Create shared list"}))
    };
    owner.declare_group_app(&worker, declaration(), creation())?;
    assert_eq!(
        owner.group_app_details(bot, None)?.unwrap()["creation"],
        creation().unwrap()
    );
    let revision = owner.group_app_details(bot, None)?.unwrap()["revision"].clone();
    let mut add = review(&owner, &group, bot, false)?;
    add["bot"]["groupApp"] = revision;
    add["bot"]["initialName"] = json!("");
    let mut create = json!({"action":"createWithBots","members":[],"title":"Lunch","requestId":Uuid::new_v4(),"bots":[add["bot"]]});
    create["bots"][0]["initialName"] = json!("Bakery");
    let mut old = add.clone();
    old["bot"]["groupApp"] = json!("old");
    let first = owner.test_device()?;
    let second = owner.test_device()?;
    let db = Shared::new(owner);
    let submit = async |body| db.group_action(first.clone(), from_value(body)?).await;
    assert!(submit(old).await.is_err());
    let mut invalid = add.clone();
    invalid["bot"]["initialName"] = json!("x".repeat(81));
    assert!(submit(invalid).await.is_err());
    assert!(hub.access(bot)?.groups.is_empty());
    submit(add.clone()).await?;
    submit(create.clone()).await?;
    submit(create).await?;
    submit(add).await?;
    let page = db
        .group_action(second, from_value(json!({"action":"sync","after":0}))?)
        .await?;
    assert_eq!(page["groups"].as_array().unwrap().len(), 2);
    for row in page["groups"].as_array().unwrap() {
        let info = &row["group"]["members"][1]["bot"];
        assert_eq!(info["groupApp"]["enabled"], true);
        assert!(info["groupApp"].get("creation").is_none());
        assert_eq!(info["groupApp"]["viewId"], "list");
        assert!(info["posting"]["destinationId"].is_null());
    }
    assert_eq!(page["messages"].as_array().unwrap().len(), 2);
    db.run(move |s| {
        let current = s.shared_app_targets(&worker)?;
        assert_eq!(current["destinations"].as_array().unwrap().len(), 2);
        s.declare_group_app(&worker, declaration(), creation())?;
        let mut names = current["initialNames"]
            .as_object()
            .unwrap()
            .values()
            .map(|v| v.as_str().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(names, ["Bakery", "Groceries"]);
        assert_eq!(current, s.shared_app_targets(&worker)?);
        s.declare_group_app(
            &worker,
            Some(("list".into(), "New".into(), "Shop together".into(), true)),
            None,
        )?;
        assert!(s.shared_app_targets(&worker)?["destinations"] == json!([]));
        s.declare_group_app(&worker, declaration(), creation())?;
        assert!(s.shared_app_targets(&worker)?["destinations"] == json!([]));
        s.declare_group_app(&worker, None, None)?;
        assert!(s.group_app_details(bot, None)?.is_none());
        Ok(())
    })
    .await?;
    Ok(())
}
