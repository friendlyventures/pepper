use super::*;
use iroh::SecretKey;
use serde_json::json;

#[test]
fn personal_app_grants_follow_the_assignment_and_current_policy() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let owner = SecretKey::generate().public();
    let guest = SecretKey::generate().public();
    let open = || Hub::open(tmp.path(), owner, "Owner", vec![]);
    let hub = open()?;
    let created = hub.admin(
        "create",
        json!({"requestId":Uuid::new_v4(),"name":"Reader","description":""}),
        &[],
    )?;
    let bot = serde_json::from_value(created["id"].clone())?;
    let assign = |hub: &Hub, person: EndpointId, assigned: bool| {
        hub.admin(
            "assign",
            json!({"id":bot,"people":[person],"assigned":assigned}),
            &[owner, guest],
        )
    };
    assign(&hub, owner, true)?;
    assign(&hub, guest, true)?;
    let target = |hub: &Hub, person| hub.personal_target(person, bot, "current");
    let original = target(&hub, owner)?.unwrap();
    assert_eq!(target(&hub, guest)?, None);
    let mut policy = hub.access(bot)?;
    policy.personal_apps = true;
    let mut policy = hub.set_access(bot, policy)?;
    assert_eq!(target(&hub, owner)?.as_ref(), Some(&original));
    let before = target(&hub, guest)?.unwrap();
    policy.personal_apps = false;
    let mut policy = hub.set_access(bot, policy)?;
    assert_eq!(target(&hub, guest)?, None);
    policy.personal_apps = true;
    let mut policy = hub.set_access(bot, policy)?;
    assert_ne!(target(&hub, guest)?.unwrap(), before);
    assert_eq!(target(&hub, owner)?.as_ref(), Some(&original));
    policy.owner_alerts = false;
    hub.set_access(bot, policy)?;
    assert_eq!(target(&hub, owner)?, None);
    let first = target(&hub, guest)?.unwrap();
    assert!(first.starts_with("cnp_") && first.len() == 36);
    drop(hub);
    let hub = open()?;
    assert_eq!(target(&hub, guest)?.as_ref(), Some(&first));
    let detail = hub.admin("detail", json!({"id":bot}), &[])?;
    let session = hub
        .authenticate(detail["token"].as_str().unwrap(), "direct")
        .unwrap();
    drop(hub.personal_grant(&session, guest, &first, "current")?);
    assert!(
        hub.personal_grant(&session, owner, &first, "current")
            .is_err()
    );
    assert!(hub.personal_grant(&session, guest, &first, "new").is_err());
    assign(&hub, guest, false)?;
    assert_eq!(target(&hub, guest)?, None);
    assign(&hub, guest, true)?;
    assert_ne!(target(&hub, guest)?.unwrap(), first);
    assert!(
        hub.personal_grant(&session, guest, &first, "current")
            .is_err()
    );

    // Editing the host policy on an earlier node must neither reject the
    // policy blob nor carry over consent to share apps on a later upgrade.
    let db = Connection::open(tmp.path().join("bots.sqlite"))?;
    let policy: String = db.query_row("SELECT policy FROM bot_policies", [], |r| r.get(0))?;
    let mut old: serde_json::Value = serde_json::from_str(&policy)?;
    assert!(old.get("personalApps").is_none());
    old["revision"] = json!(old["revision"].as_i64().unwrap() + 1);
    old["ownerAlerts"] = json!(true);
    db.execute("UPDATE bot_policies SET policy=?", [old.to_string()])?;
    assert_eq!(target(&hub, guest)?, None);
    assert!(target(&hub, owner)?.is_some());
    Ok(())
}

#[test]
fn bot_admin_tokens_survive_restart_but_not_revocation_or_stale_database_restore() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let owner = SecretKey::generate().public();
    let open = || Hub::open(dir, owner, "Owner", vec![]);
    let hub = open()?;
    let create = json!({"name":"Scout","requestId":Uuid::new_v4(),"description":"Trail guide"});
    let created = hub.admin("create", create.clone(), &[])?;
    assert_eq!(hub.admin("create", create, &[])?, created);
    let id: EndpointId = serde_json::from_value(created["id"].clone())?;
    let detail = |h: &Hub| h.admin("detail", json!({"id":id}), &[]);
    let token = detail(&hub)?["token"].as_str().unwrap().to_owned();
    assert!(
        !hub.admin("list", json!({}), &[])?
            .to_string()
            .contains(&token)
    );
    drop(hub);
    let path = dir.join("bots.sqlite");
    let backup = fs::read(&path)?;
    assert!(
        !backup
            .windows(token.len())
            .any(|bytes| bytes == token.as_bytes())
    );
    let hub = open()?;
    assert!(detail(&hub)?["token"] == token);
    let first = hub.authenticate(&token, "direct").unwrap();
    let status = hub.admin("status", json!({"id":id}), &[])?;
    assert_eq!(status["bot"]["status"], "connected");
    assert!(!status.to_string().contains(&token));
    assert!(matches!(
        hub.authenticate(&token, "relay"),
        Err("already_connected")
    ));
    let revoke = json!({"id":id,"requestId":Uuid::new_v4()});
    hub.admin("revoke", revoke.clone(), &[])?;
    assert!(!first.valid());
    assert!(hub.authenticate(&token, "direct").is_err());
    let next = detail(&hub)?["token"].as_str().unwrap().to_owned();
    hub.admin("revoke", revoke, &[])?;
    let second = hub.authenticate(&next, "relay").unwrap();
    drop(first);
    assert!(second.valid());
    drop(second);
    drop(hub);
    fs::write(path, backup)?;
    let hub = open()?;
    assert!(hub.authenticate(&token, "direct").is_err());
    assert!(detail(&hub)?["token"].is_null());
    hub.admin("revoke", json!({"id":id,"requestId":Uuid::new_v4()}), &[])?;
    let recovered = detail(&hub)?["token"].as_str().unwrap().to_owned();
    let consumer = hub.authenticate(&recovered, "direct").unwrap();
    hub.admin("remove", json!({"id":id}), &[])?;
    assert!(!consumer.valid() && detail(&hub).is_err());
    assert_eq!(hub.profile(id)?.unwrap().status, "removed");
    Ok(())
}

#[test]
fn bot_admin_repeated_grants_preserve_epoch_and_lost_permissions_never_replay() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let owner = SecretKey::generate().public();
    let other = SecretKey::generate().public();
    let hub = Hub::open(tmp.path(), owner, "Owner", vec![])?;
    let pilot = Uuid::new_v4();
    let created = hub.admin(
        "create",
        json!({"requestId":pilot,"name":format!("Bot pilot {pilot}"),"description":""}),
        &[],
    )?;
    let id: EndpointId = serde_json::from_value(created["id"].clone())?;
    let grant = |person: EndpointId, assigned: bool| {
        hub.admin(
            "assign",
            json!({"id":id,"people":[person],"assigned":assigned}),
            &[owner, other],
        )
    };
    grant(owner, true)?;
    let original = hub.epoch(owner, id)?;
    grant(owner, true)?;
    assert_eq!(hub.epoch(owner, id)?, original);
    assert!(hub.profiles(other)?.is_empty());
    grant(owner, false)?;
    assert_eq!(hub.epoch(owner, id)?.1, 0);
    grant(owner, true)?;
    assert!(hub.epoch(owner, id)?.1 > original.1);
    hub.admin("pause", json!({"id":id,"paused":true}), &[])?;
    assert!(hub.epoch(owner, id)?.0 > original.0);
    grant(owner, false)?;
    assert!(hub.is_private_pilot(id)?);
    verify_pilot(tmp.path(), owner, id, pilot)?;
    grant(other, true)?;
    grant(other, false)?;
    assert!(verify_pilot(tmp.path(), owner, id, pilot).is_err());
    assert!(!hub.is_private_pilot(id)?);
    let real = Uuid::new_v4();
    let normal = hub.admin(
        "create",
        json!({"requestId":real,"name":"Hikes","description":""}),
        &[],
    )?;
    let normal_id: EndpointId = serde_json::from_value(normal["id"].clone())?;
    hub.admin(
        "edit",
        json!({"id":normal_id,"name":format!("Bot pilot {real}"),"description":""}),
        &[],
    )?;
    hub.admin("pause", json!({"id":normal_id,"paused":true}), &[])?;
    assert!(!hub.is_private_pilot(normal_id)?);
    assert!(verify_pilot(tmp.path(), owner, normal_id, real).is_err());
    assert!(purge(tmp.path(), normal_id).is_err());
    Ok(())
}

#[tokio::test]
async fn bot_admin_retirement_withdraws_local_and_imported_grants_across_restart() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let owner = SecretKey::generate().public();
    let member = SecretKey::generate().public();
    let open = || Hub::open(tmp.path(), owner, "Owner", vec![]);
    let hub = open()?;
    let created = hub.admin(
        "create",
        json!({"name":"Scout","description":"","requestId":Uuid::new_v4()}),
        &[],
    )?;
    let id: EndpointId = serde_json::from_value(created["id"].clone())?;
    let detail = hub.admin("detail", json!({"id":id}), &[])?;
    let token = detail["token"].as_str().unwrap();
    let running = hub.authenticate(token, "direct").unwrap();
    let imported = SecretKey::generate().public();
    hub.state()?.db.execute(
        "INSERT INTO bots(id,creation,name,description,external,external_status,shared)
         VALUES(?1,?1,'Hiker','','Elsewhere','connected',1)",
        [imported.to_string()],
    )?;
    for bot in [id, imported] {
        hub.admin(
            "assign",
            json!({"id":bot,"people":[member],"assigned":true}),
            &[member],
        )?;
    }
    hub.retire(owner)?;
    tokio::time::timeout(std::time::Duration::from_secs(1), hub.wait_retired()).await?;
    assert!(hub.retired() && !running.valid());
    drop(running);
    drop(hub);
    let hub = open()?;
    assert!(hub.retired() && hub.authenticate(token, "relay").is_err());
    assert!(hub.admin("list", json!({}), &[]).is_err());
    assert!(hub.profiles(member)?.is_empty());
    for bot in [id, imported] {
        assert_eq!(hub.profile(bot)?.unwrap().status, "removed");
    }
    Ok(())
}
