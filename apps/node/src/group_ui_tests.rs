use super::*;
use serde_json::{from_value, json, to_value};

fn hello(g: &str) -> Hello {
    Hello {
        group: g.to_owned(),
        signal: None,
        attachments: true,
        forwards: true,
        caption_reactions: true,
        png_photos: true,
        extended_media: true,
        paired_media: true,
        large_video: true,
        bots: true,
        bot_posts: true,
        bot_edits: true,
    }
}

fn exchange(from: &Store, to: &Store, g: &str) -> Result<replication::Batch> {
    let summary = to.group_summary(from.account.id, &hello(g))?;
    let (page, _) = from.group_batch(g, to.account.id, from_value(to_value(summary)?)?)?;
    Ok(from_value(to_value(page)?)?)
}

#[test]
fn group_ui_authorized_callbacks_private_replies_and_rejoin() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("owner"), Some("Creator"))?;
    let mut member = additional_account(root.path(), "Hosted")?;
    let mut other = Store::open(&root.path().join("remote"), Some("Third"))?;
    let (_, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    pair(&host, &other)?;
    let actor = member.account.id;
    let creator = host.account.id;
    let g = &host.create_group(Some("Status"), &[actor, other.account.id])?;
    join(&mut host, &mut member, g)?;
    join(&mut host, &mut other, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let dest = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    transfer(&host, &member, g)?;
    let history = count(&member, g)?;
    let tab = json!({"surface":"tab","appOnly":true,"title":"Status","fallback":"View status","id":"dashboard",
        "blocks":[{"type":"article","source":"Club","title":"Routes"}],
        "menu":[{"label":"Details","blocks":[{"type":"button","actionId":"vote","label":"Vote"}]}]});
    host.publish_ui(&session, &"a".repeat(64), &dest, &tab, false)?;
    transfer(&host, &member, g)?;
    let id = host.ui_device_views(g)?[0]["id"].clone();
    assert!(member.ui_replicas(g)?.is_empty());
    let approval = from_value(json!({"action":"approve","peer":g,"id":id,"enabled":true}))?;
    let device = host.test_device()?;
    host.bot_ui_request(&device, approval)?;
    assert!(!host.ui_app_only(g)?);
    host.bot_ui_request(
        &device,
        from_value(json!({"action":"appOnly","peer":g,"id":id,"enabled":true}))?,
    )?;
    transfer(&host, &member, g)?;
    transfer(&host, &other, g)?;
    assert_eq!(member.ui_replicas(g)?[0]["id"], id);
    assert!(member.ui_app_only(g)?);
    assert_eq!(member.ui_replicas(g)?[0]["menu"], tab["menu"]);
    let mut legacy = to_value(member.group_summary(creator, &hello(g))?)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("ui_apps");
    let (compat, _) = host.group_batch(g, actor, from_value(legacy)?)?;
    let compat = to_value(compat)?;
    let plain = &compat["ui"]["Snapshot"]["views"][0]["view"];
    assert_eq!(plain["blocks"][0]["text"], "View status");
    assert!(plain.get("menu").is_none());
    let req = Uuid::new_v4();
    let tap = from_value::<crate::store::bot_ui::Invoke>(
        json!({"id":id,"actionId":"vote","requestId":req,
        "revision":1,"fields":{}}),
    )?;
    member.ui_remote_invoke(g, tap.clone())?;
    member.ui_remote_invoke(g, tap.clone())?;
    assert!(exchange(&member, &other, g)?.ui_request().is_none());
    let page = exchange(&member, &host, g)?;
    assert_eq!(page.ui_request(), Some(req));
    assert!(
        host.apply_group_batch(g, other.account.id, page.clone())
            .is_err()
    );
    host.apply_group_batch(g, actor, page.clone())?;
    let frame = host.next_ui_action(bot)?.unwrap();
    assert_eq!(frame["actionId"], "vote");
    host.ack_ui_action(&session, from_value(frame["eventId"].clone())?)?;
    host.apply_group_batch(g, actor, page)?;
    member.ui_delivered(g, req, true)?;
    assert!(host.next_ui_action(bot)?.is_none());

    let reply = json!({"surface":"message","title":"Receipt","fallback":"Recorded","id":"receipt",
        "blocks":[{"type":"text","text":"Your vote was recorded"}]});
    let target = frame["actorGrant"].as_str().unwrap();
    host.publish_ui(&session, &"b".repeat(64), target, &reply, true)?;
    let old = exchange(&host, &member, g)?;
    assert!(other.apply_group_batch(g, creator, old.clone()).is_err());
    assert!(
        member
            .apply_group_batch(g, other.account.id, old.clone())
            .is_err()
    );
    let mut silent = reply.clone();
    silent["feedback"] = json!({"kind":"toast","text":"Confirmed","requestId":req});
    assert!(
        host.publish_ui(&session, &"c".repeat(64), &dest, &silent, false)
            .is_err()
    );
    silent["title"] = json!("Vote saved");
    host.publish_ui(&session, &"c".repeat(64), target, &silent, false)?;
    transfer(&host, &member, g)?;
    member.apply_group_batch(g, creator, old.clone())?;
    let views = member.ui_device_views(g)?;
    let receipt = views.iter().find(|v| v["private"] == true).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["feedback"]["requestId"], json!(req));
    assert_eq!(receipt["unread"], true);
    assert_eq!(receipt["notify"], false);
    assert_eq!(host.ui_device_views(g)?.len(), 1);
    transfer(&host, &other, g)?;
    assert_eq!(other.ui_device_views(g)?.len(), 1);
    assert_eq!(other.ui_device_views(g)?[0]["unread"], false);
    let keyboard = json!({"id":"options","surface":"keyboard","title":"Actions","fallback":"Vote again","open":true,"blocks":[{"type":"button","label":"Vote","actionId":"vote"}]});
    host.publish_ui(&session, &"f".repeat(64), target, &keyboard, false)?;
    transfer(&host, &member, g)?;
    let keyboard_page = member.ui_device_views(g)?;
    let keys = keyboard_page
        .iter()
        .find(|v| v["surface"] == "keyboard")
        .unwrap();
    assert_eq!(keys["openRequestId"], json!(req));
    transfer(&host, &other, g)?;
    assert_eq!(other.ui_device_views(g)?.len(), 1);
    assert_eq!(count(&member, g)?, history);
    let mut pending = tap;
    pending.request_id = Uuid::new_v4();
    member.ui_remote_invoke(g, pending)?;
    let queued = exchange(&member, &host, g)?;
    host.remove_group(g, actor)?;
    assert!(host.apply_group_batch(g, actor, queued.clone()).is_err());
    transfer_signal(&mut host, &member, g)?;
    assert!(member.ui_replicas(g)?.is_empty());
    host.add_group(g, &[actor])?;
    join(&mut host, &mut member, g)?;
    assert!(member.apply_group_batch(g, creator, old).is_err());
    assert!(host.apply_group_batch(g, actor, queued).is_err());
    assert!(exchange(&member, &host, g)?.ui_request().is_none());
    assert!(
        host.publish_ui(&session, &"d".repeat(64), target, &reply, true)
            .is_err()
    );
    assert_eq!(member.ui_device_views(g)?.len(), 1);
    host.withdraw_ui(&session, &"e".repeat(64), &dest, "tab", "dashboard")?;
    transfer(&host, &member, g)?;
    assert!(member.ui_device_views(g)?.is_empty());
    assert!(!member.ui_app_only(g)?);
    Ok(())
}

#[test]
fn group_ui_direct_activation_restores_tabs_and_clears_temporary_alerts() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("owner"), Some("Creator"))?;
    let mut member = Store::open(&root.path().join("remote"), Some("Member"))?;
    let (_, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let g = &host.create_group(Some("Sales"), &[member.account.id])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let dest = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let phone = host.test_device()?;
    let laptop = host.test_device()?;
    let mut view = json!({"id":"history","surface":"tab","title":"History","fallback":"History",
        "blocks":[{"type":"text","text":"Orders"}]});
    host.publish_ui(&session, &"a".repeat(64), &dest, &view, false)?;
    let history = host.ui_device_views(g)?[0]["id"].clone();
    host.bot_ui_request(
        &phone,
        from_value(json!({"action":"approve","peer":g,"id":history,"enabled":true}))?,
    )?;
    host.bot_ui_request(
        &phone,
        from_value(json!({"action":"select","peer":g,"id":history,"seq":1}))?,
    )?;
    view["id"] = json!("sales");
    view["title"] = json!("Sales");
    view["appOnly"] = json!(true);
    host.publish_ui(&session, &"b".repeat(64), &dest, &view, false)?;
    let offered = host
        .ui_device_views(g)?
        .into_iter()
        .find(|v| v["directAppOnly"] == true)
        .unwrap();
    let id = &offered["id"];
    let activate = |revision: i64| {
        from_value(json!({"action":"activateApp","peer":g,"id":id,"revision":revision}))
    };
    transfer(&host, &member, g)?;
    assert_eq!(member.ui_replicas(g)?.len(), 1);
    assert_eq!(member.ui_replicas(g)?[0]["id"], history);
    let active = host.bot_ui_request(&phone, activate(1)?)?;
    assert_eq!(active["selected"], *id);
    assert!(host.bot_ui_request(&laptop, activate(1)?).is_err());
    view["blocks"][0]["text"] = json!("New order");
    host.publish_ui(&session, &"c".repeat(64), &dest, &view, true)?;
    let delayed = exchange(&host, &member, g)?;
    transfer(&host, &member, g)?;
    let unread = |s: &Store| -> Result<bool> {
        Ok(s.ui_device_views(g)?
            .iter()
            .any(|v| v["id"] == *id && v["appOnly"] == true && v["unread"] == true))
    };
    assert!(unread(&host)? && unread(&member)?);
    let restored = host.bot_ui_request(
        &laptop,
        from_value(json!({"action":"appOnly","peer":g,"id":id,"enabled":false}))?,
    )?;
    assert_eq!(restored["selected"], history);
    transfer(&host, &member, g)?;
    member.apply_group_batch(g, host.account.id, delayed)?;
    let left = member.ui_device_views(g)?;
    assert_eq!(left.len(), 1);
    assert_eq!(left[0]["id"], history);
    assert!(host.bot_ui_request(&phone, activate(1)?).is_err());
    host.bot_ui_request(&phone, activate(2)?)?;
    transfer(&host, &member, g)?;
    assert!(member.ui_app_only(g)?);
    assert!(!unread(&host)? && !unread(&member)?);
    host.bot_ui_request(
        &phone,
        from_value(json!({"action":"approve","peer":g,"id":id,"enabled":false}))?,
    )?;
    host.bot_ui_request(
        &phone,
        from_value(json!({"action":"approve","peer":g,"id":id,"enabled":true}))?,
    )?;
    assert!(host.bot_ui_request(&phone, activate(2)?).is_err());
    assert!(!host.ui_app_only(g)?);
    Ok(())
}

#[test]
fn group_ui_app_mode_binds_new_sends_and_preserves_legacy_history() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("owner"), Some("Creator"))?;
    let mut member = Store::open(&root.path().join("remote"), Some("Member"))?;
    let (_, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let creator = host.account.id;
    let g = &host.create_group(Some("Sales"), &[member.account.id])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let dest = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let view = json!({"id":"status","surface":"tab","appOnly":true,"title":"Sales","fallback":"Sales today","blocks":[{"type":"text","text":"No orders"}]});
    host.publish_ui(&session, &"a".repeat(64), &dest, &view, false)?;
    let id = host.ui_device_views(g)?[0]["id"].clone();
    let admin = host.test_device()?;
    let toggle =
        |enabled| from_value(json!({"action":"appOnly","peer":g,"id":id,"enabled":enabled}));
    host.bot_ui_request(
        &admin,
        from_value(json!({"action":"approve","peer":g,"id":id,"enabled":true}))?,
    )?;
    transfer(&host, &member, g)?;
    assert!(!member.ui_app_only(g)?);
    assert!(
        member
            .bot_ui_request(&member.test_device()?, toggle(true)?)
            .is_err()
    );
    let prior = Uuid::new_v4();
    member.send_group(g, prior, "History", None, None)?;
    host.bot_ui_request(&admin, toggle(true)?)?;
    transfer(&member, &host, g)?; // Late signature from before activation.
    let snapshot = exchange(&host, &member, g)?;
    // The legacy parser rejects unknown view keys. An old home must still
    // receive a regular usable tab without the new presentation metadata.
    let mut legacy = to_value(member.group_summary(creator, &hello(g))?)?;
    assert!(
        legacy["Progress"]
            .as_object_mut()
            .unwrap()
            .remove("ui_app_only")
            .is_some()
    );
    let (page, _) = host.group_batch(g, member.account.id, from_value(legacy)?)?;
    let wire = to_value(page)?.to_string();
    assert!(
        wire.contains("Sales today")
            && !wire.contains("supportsAppOnly")
            && !wire.contains("appOnly")
    );
    let mut bad = to_value(&snapshot)?;
    bad["ui"]["Snapshot"]["views"][0]["view"]
        .as_object_mut()
        .unwrap()
        .remove("supportsAppOnly");
    assert!(
        member
            .apply_group_batch(g, creator, from_value(bad)?)
            .is_err()
    );
    member.apply_group_batch(g, creator, snapshot.clone())?;
    for store in [&mut host, &mut member] {
        assert!(store.ui_app_only(g)?);
        let error = store
            .send_group(g, Uuid::new_v4(), "New", None, None)
            .unwrap_err();
        assert!(matches!(
            error.downcast_ref::<Denied>(),
            Some(Denied::BotAppOnly)
        ));
        assert!(
            store
                .submit_post(
                    g,
                    Uuid::new_v4(),
                    "Forward",
                    None,
                    None,
                    Kind::Forward { from: "Pat".into() }
                )
                .is_err()
        );
    }
    member.send_group(g, prior, "History", None, None)?;
    let history = count(&member, g)?;
    host.post_group_bot(&session, &dest, "order.1", "New order")?;
    transfer(&host, &member, g)?;
    assert_eq!(count(&member, g)?, history + 1);
    host.bot_ui_request(&admin, toggle(false)?)?;
    transfer(&host, &member, g)?;
    member.apply_group_batch(g, creator, snapshot)?;
    assert!(!member.ui_app_only(g)?);
    assert_eq!(member.ui_replicas(g)?[0]["id"], id);
    member.send_group(g, Uuid::new_v4(), "Restored", None, None)?;
    host.bot_ui_request(&admin, toggle(true)?)?;
    transfer(&host, &member, g)?;
    assert!(member.ui_app_only(g)?);
    host.remove_group(g, bot)?;
    transfer(&host, &member, g)?;
    assert!(!member.ui_app_only(g)? && !host.ui_app_only(g)?);
    Ok(())
}

#[test]
fn group_ui_activity_is_private_until_tap_and_notices_follow_the_live_tab() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("owner"), Some("Creator"))?;
    let mut member = Store::open(&root.path().join("remote"), Some("Member"))?;
    let mut other = additional_account(root.path(), "Sibling")?;
    let (_, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    let creator = host.account.id;
    let actor = member.account.id;
    pair(&host, &member)?;
    pair(&host, &other)?;
    let g = &host.create_group(Some("Sales"), &[actor, other.account.id])?;
    join(&mut host, &mut member, g)?;
    join(&mut host, &mut other, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let dest = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    transfer(&host, &member, g)?;
    let history = count(&member, g)?;
    let tab = json!({"id":"sales","surface":"tab","title":"Sales","fallback":"Sales report","cursor":7,
        "blocks":[{"type":"segments","id":"period","options":[
            {"id":"day","label":"Today","blocks":[{"type":"text","text":"First order","newSince":7}]},
            {"id":"week","label":"Week","blocks":[{"type":"text","text":"Week report"}]}]},
            {"type":"button","label":"Details","actionId":"details"}]});
    host.publish_ui(&session, &"a".repeat(64), &dest, &tab, false)?;
    let id = host.ui_device_views(g)?[0]["id"].clone();
    let admin = host.test_device()?;
    let placement =
        |enabled| from_value(json!({"action":"approve","peer":g,"id":id,"enabled":enabled}));
    host.bot_ui_request(&admin, placement(true)?)?;
    let legacy = |from: &Store, to: &Store| -> Result<serde_json::Value> {
        let mut hello = to_value(to.group_summary(from.account.id, &hello(g))?)?;
        hello["Progress"]
            .as_object_mut()
            .unwrap()
            .remove("ui_activity");
        hello["Progress"]
            .as_object_mut()
            .unwrap()
            .remove("ui_action_receipts");
        Ok(to_value(
            from.group_batch(g, to.account.id, from_value(hello)?)?.0,
        )?)
    };
    let page = legacy(&host, &member)?;
    let plain = &page["ui"]["Snapshot"]["views"][0]["view"];
    assert_eq!(
        plain["blocks"][0],
        json!({"type":"section","label":"Today","blocks":[{"type":"text","text":"First order"}]})
    );
    assert!(plain.get("cursor").is_none());
    assert_eq!(plain["blocks"][1]["actionId"], "details");
    transfer(&host, &member, g)?;
    transfer(&host, &other, g)?;
    let before = to_value(member.group_summary(creator, &hello(g))?)?;
    let phone = member.test_device()?;
    let seen = from_value(json!({"action":"seen","peer":g,"id":id,"revision":1}))?;
    member.bot_ui_request(&phone, seen)?;
    assert_eq!(member.ui_device_views(g)?[0]["seenCursor"], 7);
    assert_eq!(other.ui_device_views(g)?[0]["seenCursor"], 0);
    assert_eq!(before, to_value(member.group_summary(creator, &hello(g))?)?);
    assert!(exchange(&member, &host, g)?.ui_request().is_none());
    assert!(host.next_ui_action(bot)?.is_none());
    let req = Uuid::new_v4();
    let tap = from_value(
        json!({"action":"invoke","peer":g,"id":id,"revision":1,"actionId":"details","fields":{},"requestId":req}),
    )?;
    let laptop = member.test_device()?;
    let prior = member.sync_device(&laptop, 0)?;
    let pending = member.bot_ui_request(&phone, tap)?;
    assert!(pending["views"][0].get("interactedAt").is_none());
    let old = legacy(&member, &host)?;
    assert!(old["ui"]["Action"].get("seen_cursor").is_none());
    assert!(old["ui"]["Action"].get("receipt").is_none());
    assert_eq!(old["ui"]["Action"]["invoke"]["requestId"], json!(req));
    let action = exchange(&member, &host, g)?;
    let mut wrong = to_value(&action)?;
    wrong["ui"]["Action"]["seen_cursor"] = json!(8);
    assert!(!host.receive_group(g, actor, from_value(wrong)?)?);
    assert!(host.next_ui_action(bot)?.is_none());
    assert!(host.receive_group(g, actor, action.clone())?);
    // Response lost on the first exchange. Only the actor stores a time.
    let accepted = host.receive_group(g, actor, action)?;
    assert!(accepted);
    member.ui_delivered(g, req, accepted)?;
    let after = member.sync_device(&laptop, 0)?;
    assert_eq!(after.cursor, prior.cursor);
    assert_ne!(after.bot_ui_revision, prior.bot_ui_revision);
    let own = member.ui_device_views(g)?[0].clone();
    let at = own["interactedAt"].as_i64().unwrap();
    assert!(at > 0);
    assert_eq!(own["unread"], false);
    assert!(own.get("alertAt").is_none());
    assert!(host.ui_device_views(g)?[0].get("interactedAt").is_none());
    assert!(other.ui_device_views(g)?[0].get("interactedAt").is_none());
    assert_eq!(before, to_value(member.group_summary(creator, &hello(g))?)?);
    member.ui_delivered(g, req, true)?;
    let retry = from_value(
        json!({"action":"invoke","peer":g,"id":id,"revision":1,"actionId":"details","fields":{},"requestId":req}),
    )?;
    member.bot_ui_request(&phone, retry)?;
    assert!(exchange(&member, &host, g)?.ui_request().is_none());
    assert_eq!(
        member.sync_device(&laptop, 0)?.bot_ui_revision,
        after.bot_ui_revision
    );
    let frame = host.next_ui_action(bot)?.unwrap();
    assert_eq!(frame["seenCursor"], 7);
    let target = frame["actorGrant"].as_str().unwrap();
    let notice = json!({"noticeFor":"sales","text":"Personal goal reached"});
    host.publish_app_notice(&session, &"b".repeat(64), target, &notice, true)?;
    assert_eq!(
        legacy(&host, &member)?["ui"]["Snapshot"]["views"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    transfer(&host, &other, g)?;
    assert_eq!(other.ui_replicas(g)?.len(), 1);
    let delayed = exchange(&host, &member, g)?;
    let mut bad = to_value(&delayed)?;
    let items = bad["ui"]["Snapshot"]["views"].as_array_mut().unwrap();
    items.retain(|v| v["view"]["noticeFor"] == "sales");
    assert_eq!(items.len(), 1);
    assert!(
        member
            .apply_group_batch(g, creator, from_value(bad)?)
            .is_err()
    );
    member.apply_group_batch(g, creator, delayed.clone())?;
    let views = member.ui_device_views(g)?;
    let alert = views.iter().find(|v| v["noticeFor"] == "sales").unwrap();
    assert_eq!(
        views.iter().find(|v| v["id"] == id).unwrap()["interactedAt"],
        at
    );
    assert_eq!(alert["private"], true);
    assert_eq!(alert["notify"], true);
    assert!(alert["alertAt"].as_i64().unwrap() > 0);
    member.apply_group_batch(g, creator, delayed.clone())?;
    let replay = member.ui_device_views(g)?;
    let same = replay.iter().find(|v| v["id"] == alert["id"]).unwrap();
    assert_eq!(same["alertAt"], alert["alertAt"]);
    assert_eq!(views.iter().find(|v| v["id"] == id).unwrap()["revision"], 1);
    let deferred = from_value(
        json!({"id":id,"revision":1,"actionId":"details","fields":{},"requestId":Uuid::new_v4()}),
    )?;
    member.ui_remote_invoke(g, deferred)?;
    host.bot_ui_request(&admin, placement(false)?)?;
    transfer(&host, &member, g)?;
    assert!(member.ui_replicas(g)?.is_empty());
    host.bot_ui_request(&admin, placement(true)?)?;
    transfer(&host, &member, g)?;
    member.apply_group_batch(g, creator, delayed)?;
    assert!(exchange(&member, &host, g)?.ui_request().is_none());
    assert_eq!(member.ui_replicas(g)?.len(), 1);
    assert!(member.ui_device_views(g)?[0].get("interactedAt").is_none());
    assert_eq!(count(&member, g)?, history);
    Ok(())
}

#[test]
fn group_app_shared_tab_is_visible_without_posting_and_honors_revocation() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    host.db.execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let mut member = Store::open(&root.path().join("second"), Some("Member"))?;
    let (_hub, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let actor = member.account.id;
    let g = &host.create_group(Some("Home"), &[actor])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    transfer(&host, &member, g)?;
    let history = count(&member, g)?;
    host.declare_group_app(
        &session,
        Some((
            "shared".into(),
            "List".into(),
            "Shop together".into(),
            false,
        )),
        None,
    )?;
    let app = || host.group_app_details(bot, Some(grant)).map(|v| v.unwrap());
    let setup = |enabled| -> Result<serde_json::Value> {
        Ok(
            json!({"requestId":Uuid::new_v4(),"group":g,"id":bot,"grant":grant,
        "groupApp":app()?["revision"],"botAdditionRevision":host.bot_addition_revision(g)?,"enabled":enabled}),
        )
    };
    let apply = |body| host.setup_group_app(from_value(body)?);
    let grant_request = setup(true)?;
    assert_eq!(app()?["enabled"], false);
    assert!(host.ui_device_views(g)?.is_empty());
    apply(grant_request.clone())?;
    apply(grant_request.clone())?;
    assert_eq!(app()?["enabled"], true);
    let current = host.shared_app_targets(&session)?;
    let dest = current["destinations"][0].as_str().unwrap();
    assert!(dest.starts_with("cga_") && current.get("previous").is_none());
    assert!(host.posting_seat(g, bot)?.unwrap().1.is_none());
    let mut tab = json!({"surface":"tab","title":"List","fallback":"Shop","id":"shared",
        "blocks":[{"type":"button","actionId":"add","label":"Add"}]});
    let publish = |view: &serde_json::Value, notify| {
        host.publish_ui(&session, &"a".repeat(64), dest, view, notify)
    };
    assert!(publish(&tab, true).is_err());
    for (key, val) in [
        ("id", json!("other")),
        ("title", json!("Other")),
        ("surface", json!("message")),
        ("appOnly", json!(true)),
    ] {
        let mut changed = tab.clone();
        changed[key] = val;
        assert!(publish(&changed, false).is_err());
    }
    publish(&tab, false)?;
    let view = host.ui_device_views(g)?.remove(0);
    assert_eq!(view["approved"], true);
    assert_eq!(view["canApprove"], false);
    assert_eq!(view["groupAppRevision"], app()?["revision"]);
    transfer(&host, &member, g)?;
    let remote = member.ui_device_views(g)?.remove(0);
    assert_eq!(remote["id"], view["id"]);
    assert!(remote.get("groupAppRevision").is_none());
    assert_eq!(remote["unread"], false);
    let req = Uuid::new_v4();
    let tap = from_value(
        json!({"id":remote["id"],"revision":1,"actionId":"add","fields":{},"requestId":req}),
    )?;
    member.ui_remote_invoke(g, tap)?;
    host.apply_group_batch(g, actor, exchange(&member, &host, g)?)?;
    let frame = host.next_ui_action(bot)?.unwrap();
    assert_eq!(frame["target"], dest);
    assert_eq!(frame["destinationId"], dest);
    assert_eq!(frame["viewId"], "shared");
    let target = frame["actorGrant"].as_str().unwrap();
    tab["surface"] = json!("message");
    assert!(
        host.publish_ui(&session, &"b".repeat(64), target, &tab, false)
            .is_err()
    );
    tab["surface"] = json!("keyboard");
    host.publish_ui(&session, &"b".repeat(64), target, &tab, false)?;
    let disable = setup(false)?;
    apply(disable.clone())?;
    apply(disable)?;
    assert!(apply(grant_request).is_err());
    assert!(host.ui_device_views(g)?.is_empty());
    assert!(host.next_ui_action(bot)?.is_none());
    assert!(
        host.publish_ui(&session, &"c".repeat(64), target, &tab, false)
            .is_err()
    );
    transfer(&host, &member, g)?;
    assert!(member.ui_device_views(g)?.is_empty());
    assert_eq!(count(&member, g)?, history);
    apply(setup(true)?)?;
    assert_ne!(host.shared_app_targets(&session)?["destinations"][0], dest);
    Ok(())
}

#[test]
fn group_app_handover_binds_the_existing_tab_and_preserves_controls() -> Result<()> {
    migrate_tab(false)?;
    migrate_tab(true)
}

fn migrate_tab(instances: bool) -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    host.db.execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let (_hub, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    let phone = host.test_device()?;
    let g = &host.create_group(Some("Home"), &[])?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let previous = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let tab = json!({"surface":"tab","title":"List","id":"shared","fallback":"Shop",
        "blocks":[{"type":"button","actionId":"add","label":"Add"}]});
    host.publish_ui(&session, &"a".repeat(64), &previous, &tab, false)?;
    let old = host.ui_device_views(g)?.remove(0);
    assert_eq!(old["approved"], false);
    host.declare_group_app(
        &session,
        Some((
            "shared".into(),
            if instances { "Lists" } else { "List" }.into(),
            "Shop together".into(),
            instances,
        )),
        None,
    )?;
    let request = |host: &Store| -> Result<_> {
        let app = host.group_app_details(bot, Some(grant))?.unwrap();
        from_value(json!({"requestId":Uuid::new_v4(),"group":g,"id":bot,"grant":grant,
        "groupApp":app["revision"],"botAdditionRevision":host.bot_addition_revision(g)?,"enabled":true})).map_err(Into::into)
    };
    let before = request(&host)?;
    host.bot_ui_request(
        &phone,
        from_value(json!({"action":"approve","id":old["id"],"peer":g,"enabled":true}))?,
    )?;
    assert!(host.setup_group_app(before).is_err());
    host.setup_group_app(request(&host)?)?;
    let snapshot = host.shared_app_targets(&session)?;
    let dest = snapshot["destinations"][0].as_str().unwrap();
    assert_eq!(snapshot["previous"][dest], previous);
    let views = host.ui_device_views(g)?;
    assert_eq!(views.len(), 1);
    assert_eq!(views[0]["approved"], true);
    assert_eq!(views[0]["id"], old["id"]);
    assert_eq!(views[0]["revision"], 2);
    assert_eq!(views[0]["title"], "List");
    assert!(
        host.publish_ui(&session, &"b".repeat(64), &previous, &tab, false)
            .is_err()
    );
    assert!(host.ui_invoke(g,host.account.id,from_value(json!({"id":old["id"],"revision":1,"requestId":Uuid::new_v4(),"actionId":"add","fields":{}}))?).is_err());
    host.set_group_posting(g, bot, grant, false, Some(&previous))?;
    assert!(host.shared_app_targets(&session)?.get("previous").is_none());
    assert_eq!(host.ui_device_views(g)?.len(), 1);
    host.publish_ui(&session, &"c".repeat(64), dest, &tab, false)?;
    host.withdraw_ui(&session, &"d".repeat(64), dest, "tab", "shared")?;
    assert!(host.ui_device_views(g)?.is_empty());
    assert_eq!(
        host.group_app_details(bot, Some(grant))?.unwrap()["enabled"],
        instances
    );
    assert_eq!(
        host.publish_ui(&session, &"e".repeat(64), dest, &tab, false)
            .is_ok(),
        instances
    );
    Ok(())
}

#[test]
fn group_app_instances_keep_separate_identity_and_private_feedback() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    host.db.execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let mut member = Store::open(&root.path().join("second"), Some("Member"))?;
    let (_hub, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let actor = member.account.id;
    let g = &host.create_group(Some("Home"), &[actor])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    transfer(&host, &member, g)?;
    host.declare_group_app(
        &session,
        Some(("shared".into(), "List".into(), "Shop together".into(), true)),
        None,
    )?;
    let app = host.group_app_details(bot, Some(grant))?.unwrap();
    assert_eq!(app["instances"], true);
    host.setup_group_app(from_value(json!({"requestId":Uuid::new_v4(),"group":g,"id":bot,"grant":grant,
        "groupApp":app["revision"],"botAdditionRevision":host.bot_addition_revision(g)?,"enabled":true}))?)?;
    let current = host.shared_app_targets(&session)?;
    let dest = current["destinations"][0].as_str().unwrap();
    let mut tab = json!({"surface":"tab","title":"Store","fallback":"Shop","id":"shared",
        "blocks":[{"type":"quickAdd","id":"find","field":"items","actionId":"add","allowCustom":true,
        "placeholder":"Search or add","options":[{"label":"Milk","aliases":["whole milk"]}],"recent":["Oats"]},
        {"type":"grid","blocks":[{"type":"button","label":"Milk","actionId":"toggle",
        "tile":{"detail":"2 bottles","edit":{"actionId":"qty.1","prompt":{"title":"Milk","field":"qty","value":"2","label":"Quantity","submit":"Save"}}}}]}]});
    host.publish_ui(&session, &"a".repeat(64), dest, &tab, false)?;
    tab["id"] = json!("park");
    tab["title"] = json!("Picnic");
    assert!(
        host.publish_ui(&session, &"b".repeat(64), dest, &tab, false)
            .is_err()
    );
    tab["instanceOf"] = json!("shared");
    host.publish_ui(&session, &"b".repeat(64), dest, &tab, false)?;
    transfer(&host, &member, g)?;
    assert_eq!(member.ui_device_views(g)?.len(), 2);
    let child = member
        .ui_device_views(g)?
        .into_iter()
        .find(|v| v["viewId"] == "park")
        .unwrap();
    assert_eq!(child["instanceOf"], "shared");
    let edit_id = Uuid::new_v4();
    let edit = |revision: i64| {
        from_value(
            json!({"id":child["id"],"revision":revision,"actionId":"qty.1","fields":{"qty":"4"},"requestId":edit_id}),
        )
    };
    assert!(member.ui_remote_invoke(g, edit(2)?).is_err());
    member.ui_remote_invoke(g, edit(1)?)?;
    host.apply_group_batch(g, actor, exchange(&member, &host, g)?)?;
    member.ui_delivered(g, edit_id, true)?;
    let edited = host.next_ui_action(bot)?.unwrap();
    assert_eq!(edited["viewId"], "park");
    assert_eq!(edited["actionId"], "qty.1");
    assert_eq!(edited["fields"], json!({"qty":"4"}));
    host.ack_ui_action(&session, from_value(edited["eventId"].clone())?)?;
    let req = Uuid::new_v4();
    let tap = from_value(
        json!({"id":child["id"],"revision":1,"actionId":"add","fields":{"items":"4 pears"},"requestId":req}),
    )?;
    member.ui_remote_invoke(g, tap)?;
    host.apply_group_batch(g, actor, exchange(&member, &host, g)?)?;
    member.ui_delivered(g, req, true)?;
    let frame = host.next_ui_action(bot)?.unwrap();
    assert_eq!(frame["viewId"], "park");
    assert_eq!(frame["fields"], json!({"items":"4 pears"}));
    let target = frame["actorGrant"].as_str().unwrap();
    let mut feedback = json!({"id":"result","surface":"keyboard","feedbackOnly":true,
        "title":"List","fallback":"Done","blocks":[{"type":"text","text":"Done"}],
        "feedback":{"kind":"toast","text":"Done","requestId":req,"selectViewId":"missing"}});
    assert!(
        host.publish_ui(&session, &"c".repeat(64), target, &feedback, false)
            .is_err()
    );
    feedback["feedback"]["selectViewId"] = json!("park");
    host.publish_ui(&session, &"c".repeat(64), target, &feedback, false)?;
    assert_eq!(host.ui_device_views(g)?.len(), 2);
    assert!(
        host.ui_device_views(g)?
            .iter()
            .all(|v| v.get("feedback").is_none())
    );
    transfer(&host, &member, g)?;
    let views = member.ui_device_views(g)?;
    assert_eq!(views.len(), 3);
    let toast = views.iter().find(|v| v["feedbackOnly"] == true).unwrap();
    assert_eq!(toast["feedback"]["selectViewId"], "park");
    assert_eq!(toast["private"], true);
    let mut legacy = to_value(member.group_summary(host.account.id, &hello(g))?)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("ui_instances");
    let (page, _) = host.group_batch(g, actor, from_value(legacy)?)?;
    let downgraded = to_value(page)?;
    let views = downgraded["ui"]["Snapshot"]["views"].as_array().unwrap();
    assert_eq!(views.len(), 2);
    for p in views {
        assert_eq!(p["view"]["blocks"][0]["type"], "text");
        assert!(p["view"].get("instanceOf").is_none());
        let button = &p["view"]["blocks"][1]["blocks"][0];
        assert_eq!(button["actionId"], "toggle");
        assert_eq!(button["tile"]["detail"], "2 bottles");
        assert!(button["tile"].get("edit").is_none());
    }
    host.db
        .execute("UPDATE bot_ui_feedback SET expires=0", [])?;
    transfer(&host, &member, g)?;
    assert_eq!(member.ui_device_views(g)?.len(), 2);
    host.withdraw_ui(&session, &"d".repeat(64), dest, "tab", "shared")?;
    assert_eq!(host.shared_app_targets(&session)?, current);
    assert_eq!(host.ui_device_views(g)?[0]["id"], child["id"]);
    host.withdraw_ui(&session, &"e".repeat(64), dest, "tab", "park")?;
    assert_eq!(host.shared_app_targets(&session)?, current);
    assert!(host.ui_device_views(g)?.is_empty());
    Ok(())
}

#[test]
fn shared_changes_debounce_by_grant_without_posting() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    host.db.execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let mut member = Store::open(&root.path().join("member"), Some("Member"))?;
    let (_hub, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let actor = member.account.id;
    let g = &host.create_group(Some("Club"), &[actor])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    transfer(&host, &member, g)?;
    let history = count(&member, g)?;
    host.declare_group_app(
        &session,
        Some(("tasks".into(), "Tasks".into(), "Shared tasks".into(), false)),
        None,
    )?;
    let setup = |host: &Store, enabled| {
        let app = host.group_app_details(bot, Some(grant))?.unwrap();
        host.setup_group_app(from_value(json!({"requestId":Uuid::new_v4(),"group":g,"id":bot,"grant":grant,
          "groupApp":app["revision"],"botAdditionRevision":host.bot_addition_revision(g)?,"enabled":enabled}))?)
    };
    setup(&host, true)?;
    let current = host.shared_app_targets(&session)?;
    let dest = current["destinations"][0].as_str().unwrap();
    let tab = |cursor: i64| {
        json!({"surface":"tab","id":"tasks","title":"Tasks","cursor":cursor,
        "fallback":"Private task content","blocks":[{"type":"button","actionId":"edit","label":"Edit"}]})
    };
    host.publish_ui(&session, &"a".repeat(64), dest, &tab(1), false)?;
    transfer(&host, &member, g)?;
    let id = member.ui_device_views(g)?[0]["id"].clone();
    let phone = member.test_device()?;
    let laptop = member.test_device()?;
    let admin = host.test_device()?;
    let alerts = |enabled, seq| {
        from_value(json!({"action":"alerts","peer":g,"id":id,"enabled":enabled,"seq":seq}))
    };
    for store in [&host, &member] {
        store.db.execute(
            "INSERT INTO push_routes(device,route,credential,preview_key,inbox_key)
         SELECT id,'dummy',id,randomblob(32),randomblob(32) FROM devices",
            [],
        )?;
    }
    let queued = |store: &Store| {
        store.db.query_row(
            "SELECT count(*) FROM push_jobs WHERE bot_entry IS NOT NULL AND preview IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0),
        )
    };
    let read = |store: &Store, device: &str, rev| -> Result<()> {
        store.bot_ui_request(
            device,
            from_value(json!({"action":"seen","peer":g,"id":id,"revision":rev}))?,
        )?;
        Ok(())
    };
    let due = || {
        host.db
            .query_row("SELECT max(due) FROM group_app_changes", [], |r| {
                r.get::<_, Option<i64>>(0)
            })
    };
    let publish = |cursor, event| {
        host.publish_group_change(
            &session,
            &format!("{cursor:064x}"),
            dest,
            &tab(cursor),
            event,
        )
    };
    let tap = |by_owner: bool| -> Result<Uuid> {
        let req = Uuid::new_v4();
        let rev = host.ui_device_views(g)?[0]["revision"].clone();
        let action = from_value(
            json!({"id":id,"revision":rev,"actionId":"edit","fields":{},"requestId":req}),
        )?;
        if by_owner {
            host.ui_invoke(g, host.account.id, action)?;
        } else {
            transfer(&host, &member, g)?;
            member.ui_remote_invoke(g, action)?;
            host.apply_group_batch(g, actor, exchange(&member, &host, g)?)?;
            member.ui_delivered(g, req, true)?;
        }
        let frame = host.next_ui_action(bot)?.unwrap();
        Ok(from_value(frame["eventId"].clone())?)
    };
    let edit = |cursor, by_owner| -> Result<()> {
        let event = tap(by_owner)?;
        assert_eq!(publish(cursor, event)?, cursor);
        host.ack_ui_action(&session, event)?;
        Ok(())
    };
    let flush = || -> Result<()> {
        host.dispatch_group_changes(due()?.unwrap())?;
        transfer(&host, &member, g)?;
        assert_eq!(due()?, None);
        Ok(())
    };

    assert_eq!(due()?, None);
    assert_eq!(member.ui_device_views(g)?[0]["alerts"], false);
    member.bot_ui_request(&phone, alerts(true, 1)?)?;
    host.bot_ui_request(&admin, alerts(true, 1)?)?;
    let snapshot =
        || member.bot_ui_request(&laptop, from_value(json!({"action":"sync","peer":g}))?);
    assert_eq!(snapshot()?["views"][0]["alerts"], true);
    edit(2, true)?;
    let first = due()?.unwrap();
    assert!((44_000..=45_000).contains(&(first - now())));
    // Simulate 20 seconds between changes without sleeping.
    host.db
        .execute("UPDATE group_app_changes SET due=due-20000", [])?;
    let event = tap(true)?;
    assert_eq!(publish(3, event)?, 3);
    let end = due()?.unwrap();
    assert!(end >= first);
    host.ack_ui_action(&session, event)?;
    assert_eq!(publish(3, event)?, 3);
    assert!(publish(3, Uuid::new_v4()).is_err());
    assert_eq!(due()?, Some(end));
    host.dispatch_group_changes(end - 1)?;
    transfer(&host, &member, g)?;
    assert_eq!(snapshot()?["views"][0]["notify"], false);
    assert_eq!(queued(&member)?, 0);
    flush()?;
    transfer(&host, &member, g)?;
    assert_eq!(snapshot()?["views"][0]["notify"], true);
    assert_eq!(snapshot()?["views"][0]["unread"], true);
    assert_eq!(queued(&member)?, 2);
    assert_eq!(queued(&host)?, 0);
    assert_eq!(host.ui_device_views(g)?[0]["unread"], false);
    read(&member, &phone, 3)?;
    assert_eq!(queued(&member)?, 0);
    assert_eq!(snapshot()?["views"][0]["unread"], false);

    // Reverse the actor and then check a mixed burst excludes both editors.
    edit(4, false)?;
    flush()?;
    assert_eq!(queued(&host)?, 1);
    assert_eq!(queued(&member)?, 0);
    read(&host, &admin, 4)?;
    edit(5, true)?;
    edit(6, false)?;
    flush()?;
    assert_eq!(queued(&host)?, 0);
    assert_eq!(queued(&member)?, 0);

    // Looking at the live tab before delivery suppresses it on both devices.
    edit(7, true)?;
    transfer(&host, &member, g)?;
    read(&member, &phone, 7)?;
    flush()?;
    assert_eq!(snapshot()?["views"][0]["unread"], false);
    assert_eq!(queued(&member)?, 0);
    member.bot_ui_request(&phone, alerts(false, 2)?)?;
    edit(8, true)?;
    flush()?;
    assert_eq!(queued(&member)?, 0);
    member.bot_ui_request(&phone, alerts(true, 3)?)?;
    member
        .db
        .execute("INSERT INTO chat_mutes VALUES(?,-1)", [g])?;
    edit(9, true)?;
    flush()?;
    assert_eq!(queued(&member)?, 0);
    assert_eq!(snapshot()?["views"][0]["notify"], false);

    // No-op consumes its proof. Invalid, stale or acknowledged proofs let the
    // app repaint but cannot turn it into an alert.
    let event = tap(true)?;
    assert_eq!(
        host.publish_group_change(&session, &"b".repeat(64), dest, &tab(9), event)?,
        9
    );
    assert_eq!(publish(10, event)?, 10);
    host.ack_ui_action(&session, event)?;
    assert_eq!(publish(11, Uuid::new_v4())?, 11);
    let expired = tap(true)?;
    host.db.execute(
        "UPDATE bot_ui_actions SET created=created-61000 WHERE event=?",
        [expired.to_string()],
    )?;
    assert_eq!(publish(12, expired)?, 12);
    host.ack_ui_action(&session, expired)?;
    let acked = tap(true)?;
    host.ack_ui_action(&session, acked)?;
    assert_eq!(publish(13, acked)?, 13);
    assert_eq!(due()?, None);
    transfer(&host, &member, g)?;
    assert_eq!(snapshot()?["views"][0]["cursor"], 13);
    assert_eq!(count(&member, g)?, history);
    assert!(host.posting_seat(g, bot)?.unwrap().1.is_none());
    // A later silent repaint cancels rather than attaching the alert to
    // unrelated content. A restart after the delivery grace also stays quiet.
    edit(14, false)?;
    host.publish_ui(&session, &"c".repeat(64), dest, &tab(15), false)?;
    flush()?;
    assert_eq!(queued(&host)?, 0);
    edit(16, false)?;
    host.dispatch_group_changes(due()?.unwrap() + 300_001)?;
    assert_eq!(queued(&host)?, 0);
    assert_eq!(due()?, None);

    // A member removed and re-added during a pending window has a new
    // grant and must not receive the alert for the previous membership.
    edit(17, true)?;
    let deadline = due()?.unwrap();
    host.remove_group(g, actor)?;
    transfer_signal(&mut host, &member, g)?;
    host.add_group(g, &[actor])?;
    join(&mut host, &mut member, g)?;
    host.dispatch_group_changes(deadline)?;
    transfer(&host, &member, g)?;
    assert_eq!(member.ui_device_views(g)?[0]["unread"], false);
    host.ui_invoke(
        g,
        host.account.id,
        from_value(
            json!({"id":id,"revision":17,"actionId":"edit","fields":{},"requestId":Uuid::new_v4()}),
        )?,
    )?;
    let frame = host.next_ui_action(bot)?.unwrap();
    host.publish_group_change(
        &session,
        &"d".repeat(64),
        dest,
        &tab(18),
        from_value(frame["eventId"].clone())?,
    )?;
    let pending = || {
        host.db
            .query_row("SELECT count(*) FROM group_app_changes", [], |r| {
                r.get::<_, i64>(0)
            })
    };
    assert_eq!(pending()?, 1);
    setup(&host, false)?;
    assert_eq!(pending()?, 0);
    transfer(&host, &member, g)?;
    assert!(member.ui_device_views(g)?.is_empty());
    Ok(())
}

#[tokio::test]
async fn forwarded_app_interaction_waits_for_acceptance_and_stays_local() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    let mut member = Store::open(&root.path().join("member"), Some("Member"))?;
    let (_, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    let actor = member.account.id;
    pair(&host, &member)?;
    let g = host.create_group(Some("Shared"), &[actor])?;
    join(&mut host, &mut member, &g)?;
    host.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(&g, bot)?.unwrap();
    let dest = host.set_group_posting(&g, bot, grant, true, None)?.unwrap();
    let mut tab = json!({"id":"list","surface":"tab","title":"List","fallback":"List",
        "blocks":[{"type":"button","label":"Add","actionId":"add"}]});
    host.publish_ui(&session, &"a".repeat(64), &dest, &tab, false)?;
    let id = host.ui_device_views(&g)?[0]["id"].clone();
    let admin = host.test_device()?;
    host.bot_ui_request(
        &admin,
        from_value(json!({"action":"approve","peer":g,"id":id,"enabled":true}))?,
    )?;
    transfer(&host, &member, &g)?;
    let phone = member.test_device()?;
    let laptop = member.test_device()?;
    let tap = |request, revision| {
        from_value(json!({"action":"invoke","peer":g,"id":id,
        "actionId":"add","requestId":request,"revision":revision,"fields":{}}))
    };

    // A creator shopping in their own group gets the clock in this reply.
    // Even the next full projection must not share it with the other member.
    let local = host.bot_ui_request(&admin, tap(Uuid::new_v4(), 1)?)?;
    let local_at = local["views"][0]["interactedAt"].as_i64().unwrap();
    assert_eq!(local["views"][0]["unread"], false);
    assert_eq!(local["views"][0]["notify"], false);

    // The actor can be one repaint behind the creator. Transport succeeds
    // but a rejected action must not move the conversation.
    let stale = Uuid::new_v4();
    member.bot_ui_request(&phone, tap(stale, 1)?)?;
    let delayed = exchange(&member, &host, &g)?;
    tab["title"] = json!("New list");
    host.publish_ui(&session, &"b".repeat(64), &dest, &tab, false)?;
    let accepted = host.receive_group(&g, actor, delayed)?;
    assert!(!accepted);
    member.ui_delivered(&g, stale, accepted)?;
    assert!(member.ui_device_views(&g)?[0].get("interactedAt").is_none());
    transfer(&host, &member, &g)?;

    assert!(member.ui_device_views(&g)?[0].get("interactedAt").is_none());

    // Even a late positive acknowledgement cannot date an expired action.
    let expired = Uuid::new_v4();
    member.bot_ui_request(&phone, tap(expired, 2)?)?;
    member
        .db
        .execute("UPDATE group_ui_submissions SET created=created-61000", [])?;
    member.ui_delivered(&g, expired, true)?;
    assert!(member.ui_device_views(&g)?[0].get("interactedAt").is_none());

    // A quiet update can arrive ahead of a positive receipt for that view.
    let req = Uuid::new_v4();
    member.bot_ui_request(&phone, tap(req, 2)?)?;
    let retry = exchange(&member, &host, &g)?;
    let accepted = host.receive_group(&g, actor, exchange(&member, &host, &g)?)?;
    assert!(accepted);
    tab["title"] = json!("Shopping");
    host.publish_ui(&session, &"c".repeat(64), &dest, &tab, false)?;
    transfer(&host, &member, &g)?;
    // The first response was lost. A retry after the view changed must
    // confirm the original acceptance without queuing a second event.
    let replayed = host.receive_group(&g, actor, retry)?;
    assert!(replayed);
    let copies: i64 = host.db.query_row(
        "SELECT count(*) FROM bot_ui_actions WHERE actor=? AND request=?",
        params![actor.to_string(), req.to_string()],
        |row| row.get(0),
    )?;
    assert_eq!(copies, 1);
    member.ui_delivered(&g, req, replayed)?;
    let first = member.ui_device_views(&g)?[0]["interactedAt"]
        .as_i64()
        .unwrap();

    assert_eq!(host.ui_device_views(&g)?[0]["interactedAt"], local_at);

    // Exercise the two-byte acceptance response on an isolated loopback relay.
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", relay.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let creator = Participant::start(host, &relays).await?;
    let shopper = Participant::start(member, &relays).await?;
    let action = tap(Uuid::new_v4(), 3)?;
    shopper
        .db
        .run(move |s| s.bot_ui_request(&phone, action))
        .await?;
    let received = timeout(Duration::from_secs(12), async {
        loop {
            let sync = from_value(json!({"action":"sync","peer":g}))?;
            let token = laptop.clone();
            let page = shopper
                .db
                .run(move |s| s.bot_ui_request(&token, sync))
                .await?;
            if page["views"][0]["interactedAt"]
                .as_i64()
                .is_some_and(|t| t > first)
            {
                assert_eq!(page["views"][0]["unread"], false);
                return Ok::<_, anyhow::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    shopper.stop().await;
    creator.stop().await;
    relay.shutdown().await?;
    received??;
    Ok(())
}

#[test]
fn app_pack_transfer_follows_approved_view_and_membership() -> Result<()> {
    use crate::store::bot_ui::packs::{CHUNK, Frame, LIMIT};
    let root = tempfile::tempdir()?;
    let mut host = Store::open(&root.path().join("creator"), Some("Creator"))?;
    let mut member = Store::open(&root.path().join("other"), Some("Member"))?;
    let (_hub, session) = test_group_bot(&mut host, root.path())?;
    let bot = session.id;
    pair(&host, &member)?;
    let creator = host.account.id;
    let actor = member.account.id;
    let g = &host.create_group(Some("Routes"), &[actor])?;
    join(&mut host, &mut member, g)?;
    host.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = host.posting_seat(g, bot)?.unwrap();
    let dest = host.set_group_posting(g, bot, grant, true, None)?.unwrap();
    transfer(&host, &member, g)?;
    let mut bytes = br#"{"version":1,"rows":[{"id":"north","label":"North"}]}"#.to_vec();
    bytes.resize(CHUNK + 5, b' ');
    let hash = |data: &[u8]| {
        digest(data)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let pack = hash(&bytes);
    let tab = json!({"surface":"tab","title":"Routes","fallback":"Routes","id":"routes",
        "blocks":[{"type":"quickAdd","id":"find","field":"routes","actionId":"add","allowCustom":true,
            "placeholder":"Search","options":[],"recent":[],"collection":{"pack":pack}}]});
    assert!(crate::store::bot_ui::valid_ui_view(&tab));
    assert!(
        host.publish_ui(&session, &"a".repeat(64), &dest, &tab, false)
            .is_err()
    );
    let frame = |offset: usize| Frame {
        target: dest.clone(),
        pack: pack.clone(),
        size: bytes.len(),
        offset,
        data: STANDARD.encode(&bytes[offset..(offset + 32768).min(bytes.len())]),
    };
    for bad in [
        frame(32768),
        Frame {
            size: LIMIT + 1,
            ..frame(0)
        },
        Frame {
            data: "AA==".into(),
            ..frame(0)
        },
        Frame {
            size: 2,
            data: STANDARD.encode(b"{}"),
            ..frame(0)
        },
        Frame {
            size: 2,
            pack: hash(b"{}"),
            data: STANDARD.encode(b"{}"),
            ..frame(0)
        },
        Frame {
            target: "unknown".into(),
            ..frame(0)
        },
    ] {
        assert!(host.upload_pack(&session, None, bad).is_err());
    }
    let (start, _) = host.upload_pack(&session, None, frame(0))?;
    assert!(host.upload_pack(&session, start, frame(65536)).is_err());
    let mut state = None;
    for offset in (0..bytes.len()).step_by(32768) {
        let (next, ack) = host.upload_pack(&session, state, frame(offset))?;
        assert_eq!(
            ack,
            json!({"type":"pack","target":dest,"pack":pack,"offset":(offset+32768).min(bytes.len())})
        );
        state = next;
    }
    assert!(state.is_none());
    assert_eq!(
        host.upload_pack(&session, None, frame(0))?.1["offset"],
        bytes.len()
    );
    let revision = host.publish_ui(&session, &"a".repeat(64), &dest, &tab, false)?;
    // Staging several updates must evict unused uploads, never a pinned version.
    let capacity = crate::store::bot_ui::packs::PER_BOT;
    for n in 0..capacity {
        let update = serde_json::to_vec(
            &json!({"version":1,"rows":[{"id":"route","label":format!("Route {n}")}]}),
        )?;
        let candidate = Frame {
            target: dest.clone(),
            pack: hash(&update),
            size: update.len(),
            offset: 0,
            data: STANDARD.encode(&update),
        };
        assert!(host.upload_pack(&session, None, candidate)?.0.is_none());
    }
    assert_eq!(
        host.db
            .query_row("SELECT count(*) FROM bot_app_packs", [], |r| r
                .get::<_, u32>(0))?,
        capacity
    );
    let id = host.ui_device_views(g)?[0]["id"].clone();
    let device = host.test_device()?;
    let remote = member.test_device()?;
    let request = |offset: usize| json!({"action":"pack","peer":g,"id":id,"revision":revision,"pack":pack,"offset":offset});
    let read = |s: &Store, token: &str, cmd| s.bot_ui_request(token, from_value(cmd)?);
    assert!(read(&host, &device, request(0)).is_err());
    transfer(&host, &member, g)?;
    assert!(member.ui_replicas(g)?.is_empty());
    let approve = |enabled: bool| {
        host.bot_ui_request(
            &device,
            from_value(json!({"action":"approve","peer":g,"id":id,"enabled":enabled}))?,
        )
    };
    approve(true)?;
    let mut wrong = request(0);
    wrong["revision"] = json!(revision + 1);
    assert!(read(&host, &device, wrong).is_err());
    let mut wrong = request(0);
    wrong["pack"] = json!("a".repeat(64));
    assert!(read(&host, &device, wrong).is_err());
    assert!(read(&host, "bogus", request(0)).is_err());
    assert!(read(&host, &device, request(1)).is_err());
    assert!(read(&host, &device, request(CHUNK * 2)).is_err());
    let mut legacy = to_value(member.group_summary(creator, &hello(g))?)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("ui_packs");
    let (fallback, _) = host.group_batch(g, actor, from_value(legacy)?)?;
    assert!(!to_value(fallback)?.to_string().contains(&pack));
    member.apply_group_batch(g, creator, exchange(&host, &member, g)?)?;
    let first = exchange(&host, &member, g)?;
    assert!(member.apply_group_batch(g, actor, first.clone()).is_err());
    member.apply_group_batch(g, creator, first.clone())?;
    assert!(read(&member, &remote, request(0)).is_err());
    let mut bad = to_value(exchange(&host, &member, g)?)?;
    bad["ui"]["Pack"]["chunk"]["data"] = json!(STANDARD.encode(b"xxxxx"));
    assert!(
        member
            .apply_group_batch(g, creator, from_value(bad)?)
            .is_err()
    );
    transfer(&host, &member, g)?;
    for offset in [0, CHUNK] {
        let local = read(&host, &device, request(offset))?;
        assert_eq!(local, read(&member, &remote, request(offset))?);
        assert_eq!(
            local,
            json!({"pack":pack,"offset":offset,"size":bytes.len(),"data":STANDARD.encode(&bytes[offset..(offset+CHUNK).min(bytes.len())])})
        );
    }
    approve(false)?;
    transfer(&host, &member, g)?;
    member.apply_group_batch(g, creator, first)?;
    assert!(read(&member, &remote, request(0)).is_err());
    assert_eq!(
        member
            .db
            .query_row("SELECT count(*) FROM group_app_packs", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}
