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
    member.ui_delivered(g, req)?;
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
    member.bot_ui_request(&phone, tap)?;
    let old = legacy(&member, &host)?;
    assert!(old["ui"]["Action"].get("seen_cursor").is_none());
    assert_eq!(old["ui"]["Action"]["invoke"]["requestId"], json!(req));
    let action = exchange(&member, &host, g)?;
    let mut wrong = to_value(&action)?;
    wrong["ui"]["Action"]["seen_cursor"] = json!(8);
    host.apply_group_batch(g, actor, from_value(wrong)?)?;
    assert!(host.next_ui_action(bot)?.is_none());
    host.apply_group_batch(g, actor, action)?;
    member.ui_delivered(g, req)?;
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
    assert_eq!(alert["private"], true);
    assert_eq!(alert["notify"], true);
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
    assert_eq!(count(&member, g)?, history);
    Ok(())
}
