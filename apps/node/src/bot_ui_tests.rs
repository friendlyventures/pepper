use super::*;
use crate::store::bot_messages::tests::fixture;

#[test]
fn browse_tiles_are_bounded_actions_not_fields() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let tile = json!({"type":"button","label":"Basil","actionId":"buy","tile":{"mask":"/".repeat(300),"checked":false}});
    let grid = json!({"type":"grid","browse":"trip","blocks":[tile]});
    let mut view =
        json!({"id":"trip","surface":"tab","title":"Trip","fallback":"List","blocks":[grid]});
    assert!(valid_ui_view(&view) && requires_tiles(&view));
    let mut action = Invoke {
        id: "test".into(),
        revision: 1,
        action_id: "buy".into(),
        request_id: Uuid::new_v4(),
        fields: BTreeMap::new(),
    };
    assert!(schema::allowed(&view, &action));
    action.fields.insert("trip".into(), "basil".into());
    assert!(!schema::allowed(&view, &action));
    // Underrun, overrun, invalid padding and a correct but too fragmented mask.
    for mask in [
        "A".repeat(300),
        "/".repeat(304),
        "=".repeat(300),
        STANDARD.encode([5; 2400]),
    ] {
        view["blocks"][0]["blocks"][0]["tile"]["mask"] = json!(mask);
        assert!(!valid_ui_view(&view));
    }
    view["blocks"] = json!([{"type":"divider"}]);
    view["menu"] = json!([{"label":"Items","blocks":[grid]}]);
    assert!(valid_ui_view(&view) && requires_tiles(&view));
    view["menu"][0]["blocks"][0]["blocks"][0] = json!({"type":"input","label":"Query","id":"name"});
    assert!(!valid_ui_view(&view));
}

fn sample() -> Value {
    json!({"id":"poll","surface":"message","title":"Choice","fallback":"Choose a route",
    "blocks":[{"type":"stack","blocks":[
        {"type":"input","id":"stop","label":"Stop","required":true},
        {"type":"choice","id":"route","label":"Route","options":[{"id":"north","label":"North"}]},
        {"type":"button","label":"Vote","actionId":"vote"},
        {"type":"button","label":"Reset","actionId":"reset","disabled":true}]}]})
}

fn vote(v: &Value) -> Invoke {
    Invoke {
        id: v["id"].as_str().unwrap().to_owned(),
        revision: v["revision"].as_i64().unwrap(),
        action_id: "vote".to_owned(),
        request_id: Uuid::new_v4(),
        fields: BTreeMap::from([
            ("route".into(), "north".into()),
            ("stop".into(), "Library".into()),
        ]),
    }
}

#[test]
fn direct_cards_require_a_current_recipient_dm_and_retire_with_its_grant() -> Result<()> {
    let (root, mut host, hub, first) = fixture()?;
    let bot = first.id;
    let peer = bot.to_string();
    drop(first);
    let mut guest = Store::open(&root.path().join("guest"), Some("Guest"))?;
    guest.bots = Some(hub.clone());
    let me = guest.account.id;
    let assign = |yes: bool| {
        hub.admin(
            "assign",
            json!({"id":bot,"people":[me],"assigned":yes}),
            &[hub.owner(), me],
        )
    };
    assign(true)?;
    let mut policy = hub.access(bot)?;
    policy.personal_apps = true;
    hub.set_access(bot, policy)?;
    let mut session = crate::store::bot_messages::tests::connect(&hub, bot)?;
    host.sync_bots()?;
    guest.sync_bots()?;
    let (sender, target) = guest.personal_ui_account(bot)?.unwrap();
    let (_, owner) = host.personal_ui_account(bot)?.unwrap();
    let key = "a".repeat(64);
    let mut card = sample();
    session.direct_cards = true;
    assert!(
        guest
            .publish_ui(&session, &key, &target, &card, true)
            .is_err()
    );
    guest.submit(bot, Uuid::new_v4(), "Track demo".into(), None)?;
    let mut dm = guest.next_worker_event(bot)?.unwrap();
    guest.route_direct_card(bot, &mut dm)?;
    assert_eq!(dm["target"], target);
    assert_eq!(dm["owner"], false);
    assert_eq!(dm["senderId"], sender);
    session.direct_cards = false;
    assert!(
        guest
            .publish_ui(&session, &key, &target, &card, true)
            .is_err()
    );
    session.direct_cards = true;
    assert!(
        host.publish_ui(&session, &key, &owner, &card, true)
            .is_err()
    );
    assert!(
        host.publish_ui(&session, &key, &target, &card, true)
            .is_err()
    );
    let mut invalid = card.clone();
    invalid["surface"] = json!("keyboard");
    assert!(
        guest
            .publish_ui(&session, &key, &target, &invalid, false)
            .is_err()
    );
    let mut archive = card.clone();
    archive["archive"] = json!(true);
    assert!(
        guest
            .publish_ui(&session, &key, &target, &archive, true)
            .is_err()
    );
    assert_eq!(guest.publish_ui(&session, &key, &target, &card, false)?, 1);
    let v = guest.ui_device_views(&peer)?.remove(0);
    assert_eq!(v["direct"], true);
    assert_eq!(v["createdMs"].as_i64().unwrap() / 1000, v["created"]);
    card["title"] = json!("Delivered");
    let update = "b".repeat(64);
    for _ in 0..2 {
        assert_eq!(
            guest.publish_ui(&session, &update, &target, &card, true)?,
            2
        );
    }
    let next = guest.ui_device_views(&peer)?.remove(0);
    assert_eq!(next["id"], v["id"]);
    assert_eq!(next["createdMs"], v["createdMs"]);
    guest.ui_invoke(&peer, me, vote(&next))?;
    assert!(guest.next_personal_action(bot, false)?.is_none());
    let action = guest.next_personal_action(bot, true)?.unwrap();
    assert_eq!(action["target"], target);
    assert_eq!(action["owner"], false);
    assert!(action.get("actorGrant").is_none());
    assert!(host.ui_device_views(&peer)?.is_empty());
    assign(false)?;
    assert!(
        guest
            .publish_ui(&session, &update, &target, &card, true)
            .is_err()
    );
    assert!(guest.ui_device_views(&peer)?.is_empty());
    assign(true)?;
    guest.sync_bots()?;
    let (_, fresh) = guest.personal_ui_account(bot)?.unwrap();
    assert_ne!(target, fresh);
    assert!(guest.next_personal_action(bot, true)?.is_none());
    assert!(
        guest
            .publish_ui(&session, &update, &target, &card, true)
            .is_err()
    );
    assert!(
        guest
            .publish_ui(&session, &"c".repeat(64), &fresh, &card, true)
            .is_err()
    );
    Ok(())
}

#[test]
fn direct_cards_cannot_cross_owner_alias_or_reappear_after_app_only() -> Result<()> {
    let (_root, mut host, hub, mut session) = fixture()?;
    let bot = session.id;
    let peer = bot.to_string();
    session.direct_cards = true;
    let (_, target) = host.personal_ui_account(bot)?.unwrap();
    host.submit(bot, Uuid::new_v4(), "Track demo".into(), None)?;
    let mut dm = host.next_worker_event(bot)?.unwrap();
    host.route_direct_card(bot, &mut dm)?;
    assert_eq!(dm["owner"], true);
    assert_eq!(dm["target"], target);
    let card = sample();
    host.publish_ui(&session, &"a".repeat(64), &target, &card, false)?;
    let key = "b".repeat(64);
    assert!(
        host.withdraw_ui(&session, &key, "owner", "message", "poll")
            .is_err()
    );
    let view = host.ui_device_views(&peer)?.remove(0);
    host.ui_invoke(&peer, hub.owner(), vote(&view))?;
    assert!(host.next_ui_action(bot)?.is_none());
    let mut tab = card.clone();
    tab["surface"] = json!("tab");
    tab["appOnly"] = json!(true);
    host.publish_ui(&session, &key, &target, &tab, false)?;
    assert!(host.next_personal_action(bot, true)?.is_none());
    let new_key = "c".repeat(64);
    assert!(
        host.publish_ui(&session, &new_key, &target, &card, true)
            .is_err()
    );
    host.withdraw_ui(&session, &new_key, &target, "tab", "poll")?;
    assert!(host.ui_device_views(&peer)?.is_empty());
    let mut replay = host.next_worker_event(bot)?.unwrap();
    host.route_direct_card(bot, &mut replay)?;
    assert!(replay.get("target").is_none());
    assert!(
        host.publish_ui(&session, &"d".repeat(64), &target, &card, true)
            .is_err()
    );
    Ok(())
}

#[test]
fn personal_tabs_bind_grants_actions_seen_and_feedback_to_one_archive() -> Result<()> {
    let (root, mut host, hub, first) = fixture()?;
    let bot = first.id;
    let peer = bot.to_string();
    let mut guest = Store::open(&root.path().join("guest"), Some("Guest"))?;
    guest.bots = Some(hub.clone());
    let me = guest.account.id;
    let people = [hub.owner(), me];
    let assign = |assigned: bool| {
        hub.admin(
            "assign",
            json!({"id":bot,"people":[me],"assigned":assigned}),
            &people,
        )
    };
    assign(true)?;
    guest.sync_bots()?;
    assert!(guest.personal_ui_account(bot)?.is_none());
    let mut policy = hub.access(bot)?;
    policy.personal_apps = true;
    hub.set_access(bot, policy)?;
    let details = hub.admin("detail", json!({"id":bot}), &people)?;
    let session = hub
        .authenticate(details["token"].as_str().unwrap(), "direct")
        .unwrap();
    host.sync_bots()?;
    guest.sync_bots()?;
    let (owner_sender, owner) = host.personal_ui_account(bot)?.unwrap();
    let (sender, target) = guest.personal_ui_account(bot)?.unwrap();
    assert_ne!(sender, owner_sender);
    assert_ne!(target, owner);
    let mut tab = sample();
    tab["surface"] = json!("tab");
    tab["cursor"] = json!(2);
    tab["appOnly"] = json!(true);
    let key = "a".repeat(64);
    for invalid in ["owner", &owner] {
        assert!(
            guest
                .publish_ui(&session, &key, invalid, &tab, false)
                .is_err()
        );
    }
    assert!(
        host.publish_ui(&session, &key, &target, &tab, false)
            .is_err()
    );
    assert!(
        guest
            .publish_ui(&session, &key, &target, &sample(), false)
            .is_err()
    );
    // The new owner address preserves the original tab and read identity.
    host.publish_ui(&session, &key, "owner", &tab, false)?;
    let original = host.app_only_tab(bot)?.unwrap();
    assert_eq!(
        host.publish_ui(&session, &"b".repeat(64), &owner, &tab, false)?,
        1
    );
    assert_eq!(host.app_only_tab(bot)?.unwrap(), original);
    tab["title"] = json!("Guest only");
    assert_eq!(guest.publish_ui(&session, &key, &target, &tab, false)?, 1);
    let id = guest.app_only_tab(bot)?.unwrap();
    assert_ne!(original, id);
    assert!(guest.ui_views(&peer, hub.owner())?.is_empty());
    assert_eq!(host.ui_views(&peer, hub.owner())?[0]["title"], "Choice");
    assert!(
        guest
            .submit(bot, Uuid::new_v4(), "Hidden".into(), None)
            .is_err()
    );

    let view = guest.ui_views(&peer, me)?.remove(0);
    guest.ui_queue_seen(&peer, &id, 1, 2)?;
    guest.ui_invoke_seen(&peer, me, vote(&view), Some(2))?;
    assert!(guest.next_ui_action(bot)?.is_none());
    assert!(guest.next_ui_seen(bot)?.is_none());
    assert!(host.next_personal_action(bot, false)?.is_none());
    assert!(host.next_personal_seen(bot)?.is_none());
    let action = guest.next_personal_action(bot, false)?.unwrap();
    for frame in [&action, &guest.next_personal_seen(bot)?.unwrap()] {
        assert_eq!(frame["target"], target);
        assert_eq!(frame["senderId"], sender);
        assert_eq!(frame["owner"], false);
        assert_eq!(frame["seenCursor"], 2);
        assert!(frame.get("actorGrant").is_none());
    }
    let notice = json!({"noticeFor":"poll","text":"Vote received",
        "feedback":{"kind":"toast","text":"Recorded","requestId":action["requestId"]}});
    let notice_key = "c".repeat(64);
    assert!(
        host.publish_app_notice(&session, &notice_key, &owner, &notice, true)
            .is_err()
    );
    assert_eq!(
        guest.publish_app_notice(&session, &notice_key, &target, &notice, true)?,
        1
    );
    assert!(
        guest
            .ui_views(&peer, me)?
            .iter()
            .any(|v| v["feedback"] == notice["feedback"])
    );
    assert_eq!(host.ui_views(&peer, hub.owner())?.len(), 1);

    guest.block_bot(bot, true)?;
    assert!(guest.personal_ui_account(bot)?.is_none());
    assert!(
        guest
            .publish_app_notice(&session, &notice_key, &target, &notice, true)
            .is_err()
    );
    guest.block_bot(bot, false)?;
    let (same, fresh) = guest.personal_ui_account(bot)?.unwrap();
    assert_eq!(same, sender);
    assert_ne!(fresh, target);
    assert!(
        guest
            .publish_ui(&session, &key, &target, &tab, false)
            .is_err()
    );
    assert!(guest.next_personal_action(bot, false)?.is_none());
    assert!(guest.next_personal_seen(bot)?.is_none());
    assert!(guest.ui_views(&peer, me)?.is_empty());
    guest.publish_ui(&session, &"d".repeat(64), &fresh, &tab, false)?;
    assign(false)?;
    // A client that has not synced yet cannot retain a revoked assignment.
    assert!(guest.personal_ui_account(bot)?.is_none());
    assert!(guest.ui_views(&peer, me)?.is_empty());
    assert!(
        guest
            .withdraw_ui(&session, &"e".repeat(64), &fresh, "tab", "poll")
            .is_err()
    );
    assert_eq!(host.app_only_tab(bot)?.unwrap(), original);
    Ok(())
}

#[test]
fn view_and_action_validation_rejects_unsafe_or_ambiguous_inputs() {
    let view = sample();
    assert!(valid_ui_view(&view));
    for block in [
        json!({"type":"link","label":"Visit","url":"http://example.com"}),
        json!({"type":"link","label":"Visit","url":"https://a@example.com"}),
        json!({"type":"text","text":"Hello","script":"run"}),
        json!({"type":"toggle","id":"stop","label":"Stop"}),
        json!({"type":"chart","label":"Points","values":[0,1],"labels":["a"]}),
        json!({"type":"progress","label":"Total","value":2}),
    ] {
        let mut bad = view.clone();
        bad["blocks"].as_array_mut().unwrap().push(block);
        assert!(!valid_ui_view(&bad));
    }
    let mut section = view.clone();
    section["blocks"] = json!([{"type":"section","label":"Today","collapsed":true,"blocks":[{"type":"button","label":"Open","actionId":"show"}]}]);
    assert!(valid_ui_view(&section));
    section["blocks"][0]["blocks"] = view["blocks"].clone();
    assert!(!valid_ui_view(&section));
    let mut too_deep = view;
    for _ in 0..4 {
        too_deep["blocks"] = json!([{"type":"row","blocks":too_deep["blocks"]}]);
    }
    assert!(!valid_ui_view(&too_deep));
}

#[test]
fn app_only_owner_tab_blocks_new_messages_and_keeps_history_until_withdrawal() -> Result<()> {
    let (_root, mut store, _hub, session) = fixture()?;
    let bot = session.id;
    let me = store.account.id;
    let peer = bot.to_string();
    let submit = Uuid::new_v4();
    let prior = store.submit(bot, submit, "Original".into(), None)?;
    let mut app = sample();
    app["appOnly"] = json!(true);
    assert!(!valid_ui_view(&app));
    app["surface"] = json!("keyboard");
    assert!(!valid_ui_view(&app));
    app["surface"] = json!("tab");
    assert_eq!(
        store.publish_ui(&session, &"a".repeat(64), "owner", &app, false)?,
        1
    );
    let v = store.ui_views(&peer, me)?.remove(0);
    assert_eq!(v["supportsAppOnly"], true);
    assert_eq!(v["appOnly"], true);
    assert_eq!(
        store.submit(bot, submit, "Original".into(), None)?.id,
        prior.id
    );
    let denied = store
        .submit(bot, Uuid::new_v4(), "New".into(), None)
        .err()
        .unwrap();
    assert!(matches!(
        denied.downcast_ref::<Denied>(),
        Some(Denied::BotAppOnly)
    ));
    assert_eq!(store.sync(0)?.messages.len(), 1);
    let mut other = app.clone();
    other["id"] = json!("other");
    assert!(
        store
            .publish_ui(&session, &"b".repeat(64), "owner", &other, false)
            .is_err()
    );
    app.as_object_mut().unwrap().remove("appOnly");
    assert!(
        store
            .publish_ui(&session, &"c".repeat(64), "owner", &app, false)
            .is_err()
    );
    store.ui_invoke(&peer, me, vote(&v))?;
    let action = store.next_ui_action(bot)?.unwrap();
    assert!(
        store
            .publish_ui(
                &session,
                &"d".repeat(64),
                action["actorGrant"].as_str().unwrap(),
                &other,
                false
            )
            .is_err()
    );
    store.withdraw_ui(&session, &"e".repeat(64), "owner", "tab", "poll")?;
    store.submit(bot, Uuid::new_v4(), "Chat again".into(), None)?;
    assert_eq!(store.sync(0)?.messages.len(), 2);
    Ok(())
}

#[test]
fn owner_actions_replay_until_ack_and_do_not_write_chat_messages() -> Result<()> {
    let (_root, mut store, _hub, session) = fixture()?;
    let bot = session.id;
    let peer = bot.to_string();
    let me = store.account.id;
    let mut view = sample();
    let publish =
        |k: &str, v: &Value, notify| store.publish_ui(&session, &k.repeat(64), "owner", v, notify);
    assert_eq!(publish("a", &view, true)?, 1);
    assert_eq!(publish("a", &view, true)?, 1);
    assert_eq!(publish("b", &view, false)?, 1);
    assert!(publish("a", &view, false).is_err());
    let first = store.ui_views(&peer, me)?.remove(0);
    let action = vote(&first);
    for (k, v) in [("route", "west"), ("stop", ""), ("other", "injected")] {
        let mut bad = action.clone();
        bad.fields.insert(k.into(), v.into());
        assert!(store.ui_invoke(&peer, me, bad).is_err());
    }
    let mut bad = action.clone();
    bad.action_id = "reset".into();
    assert!(store.ui_invoke(&peer, me, bad).is_err());
    store.ui_invoke(&peer, me, action.clone())?;
    let frame = store.next_ui_action(bot)?.unwrap();
    assert_eq!(store.next_ui_action(bot)?.unwrap(), frame);
    assert_eq!(frame["fields"]["stop"], "Library");
    assert_eq!(frame["senderId"], store.bot_references(bot, me, None).1);
    assert!(frame.get("destinationId").is_none());
    assert!(!frame.to_string().contains(&me.to_string()));
    store.ack_ui_action(&session, serde_json::from_value(frame["eventId"].clone())?)?;
    view["title"] = json!("Round 2");
    assert_eq!(publish("c", &view, false)?, 2);
    assert_eq!(publish("a", &sample(), true)?, 1);
    let second = store.ui_views(&peer, me)?.remove(0);
    assert_eq!(second["id"], first["id"]);
    assert_eq!(second["revision"], 2);
    store.ui_invoke(&peer, me, action)?;
    assert!(store.next_ui_action(bot)?.is_none());
    assert!(store.ui_invoke(&peer, me, vote(&first)).is_err());
    assert_eq!(
        store.withdraw_ui(&session, &"d".repeat(64), "owner", "message", "poll")?,
        3
    );
    assert!(store.ui_views(&peer, me)?.is_empty());
    assert_eq!(publish("e", &view, false)?, 1);
    let fresh = store.ui_views(&peer, me)?.remove(0);
    assert_ne!(fresh["id"], first["id"]);
    store.ui_invoke(&peer, me, vote(&fresh))?;
    store.block_bot(bot, true)?;
    store.block_bot(bot, false)?;
    assert!(store.ui_views(&peer, me)?.is_empty());
    assert!(store.next_ui_action(bot)?.is_none());
    assert!(store.sync(0)?.messages.is_empty());
    Ok(())
}

#[tokio::test]
async fn private_grants_do_not_cross_group_members_or_renewed_memberships() -> Result<()> {
    let (root, mut store, hub, session) = fixture()?;
    let bot = session.id;
    let me = store.account.id;
    let group = store.create_bot_group(bot, "Poll", Uuid::new_v4())?;
    let db = Shared::new(Store::open(&root.path().join("archive"), None)?);
    hub.attach(&db).await?;
    db.admin_add_group_bot(bot, group.clone(), Uuid::new_v4())
        .await?;
    let seat = store.posting_seat(&group, bot)?.unwrap().0;
    let dest = store
        .set_group_posting(&group, bot, seat, true, None)?
        .unwrap();
    let actor = SecretKey::generate().public();
    store.db.execute(
        "INSERT INTO group_members VALUES(?,?,'Peer',0,1,?,NULL)",
        params![group, actor.to_string(), Uuid::new_v4().to_string()],
    )?;
    let view = sample();
    store.publish_ui(&session, &"a".repeat(64), &dest, &view, false)?;
    let card = store.ui_views(&group, actor)?.remove(0);
    let request = vote(&card);
    store.ui_invoke(&group, actor, request.clone())?;
    let frame = store.next_ui_action(bot)?.unwrap();
    assert_eq!(frame["destinationId"], dest);
    let target = frame["actorGrant"].as_str().unwrap();
    let mut keyboard = sample();
    keyboard["surface"] = json!("keyboard");
    keyboard["open"] = json!(true);
    assert!(
        store
            .publish_ui(&session, &"b".repeat(64), &dest, &keyboard, true)
            .is_err()
    );
    store.publish_ui(&session, &"c".repeat(64), target, &keyboard, true)?;
    let private = store.ui_views(&group, actor)?.pop().unwrap();
    assert_eq!(private["private"], true);
    assert_eq!(private["open"], true);
    assert_eq!(private["openRequestId"], request.request_id.to_string());
    assert_eq!(store.ui_views(&group, me)?.len(), 1);
    assert!(store.ui_invoke(&group, me, vote(&private)).is_err());
    store.db.execute(
        "UPDATE bot_ui_actions SET created=?",
        [now() - OPEN_WINDOW - 1000],
    )?;
    assert!(
        store
            .publish_ui(&session, &"d".repeat(64), target, &keyboard, false)
            .is_err()
    );
    store.publish_ui(&session, &"e".repeat(64), target, &view, false)?;
    store.db.execute(
        "UPDATE group_members SET grant=? WHERE group_id=? AND id=?",
        params![Uuid::new_v4().to_string(), group, actor.to_string()],
    )?;
    assert_eq!(store.ui_views(&group, actor)?.len(), 1);
    assert!(
        store
            .publish_ui(&session, &"f".repeat(64), target, &view, true)
            .is_err()
    );
    assert!(store.ui_invoke(&group, actor, vote(&private)).is_err());
    assert!(store.next_ui_action(bot)?.is_none());
    let mut tab = sample();
    tab["surface"] = json!("tab");
    tab["appOnly"] = json!(true);
    store.publish_ui(&session, &"0".repeat(64), &dest, &tab, false)?;
    let raw = store.ui_views(&group, me)?.pop().unwrap();
    assert_eq!(raw["supportsAppOnly"], true);
    assert!(raw.get("appOnly").is_none());
    assert!(store.app_only_tab(bot)?.is_none());
    store.set_group_posting(&group, bot, seat, false, Some(&dest))?;
    assert!(store.ui_views(&group, me)?.is_empty());
    assert!(store.ui_invoke(&group, me, vote(&card)).is_err());
    Ok(())
}

#[test]
fn archived_card_owns_one_fallback_and_cannot_resurrect_after_deletion() -> Result<()> {
    let (_root, mut store, _hub, session) = fixture()?;
    let bot = session.id;
    let peer = bot.to_string();
    let me = store.account.id;
    let mut card = sample();
    card["archive"] = json!(true);
    let first = card.clone();
    let key = "a".repeat(64);
    assert!(
        store
            .publish_ui(&session, &key, "owner", &card, false)
            .is_err()
    );
    assert_eq!(store.publish_ui(&session, &key, "owner", &card, true)?, 1);
    assert_eq!(store.publish_ui(&session, &key, "owner", &card, true)?, 1);
    assert!(
        store
            .publish_ui(&session, &"c".repeat(64), "owner", &sample(), true)
            .is_err()
    );
    card["title"] = json!("Saved");
    card["fallback"] = json!("UI updated");
    assert_eq!(
        store.publish_ui(&session, &"b".repeat(64), "owner", &card, false)?,
        2
    );
    let messages = store.sync(0)?.messages;
    assert_eq!(messages.len(), 1);
    let m = &messages[0];
    assert_eq!(m.sender, bot);
    assert_eq!(m.body, first["fallback"]);
    let v = store.ui_views(&peer, me)?.remove(0);
    assert_eq!(v["id"], m.id.to_string());
    assert_eq!(v["archive"], true);
    assert_eq!(v["notify"], false);
    store.delete_message(serde_json::from_value(
        json!({"sender":bot,"id":m.id,"scope":"me"}),
    )?)?;
    assert!(store.ui_views(&peer, me)?.is_empty());
    assert_eq!(store.publish_ui(&session, &key, "owner", &first, true)?, 1);
    assert!(
        store
            .publish_ui(&session, &"d".repeat(64), "owner", &first, true)
            .is_err()
    );
    assert!(store.ui_views(&peer, me)?.is_empty());
    assert!(store.sync(0)?.messages.is_empty());
    Ok(())
}

#[test]
fn first_archived_feedback_uses_the_dm_id_and_rolls_back_invalid_results() -> Result<()> {
    let (_root, store, _hub, session) = fixture()?;
    let peer = session.id.to_string();
    let me = store.account.id;
    store.publish_ui(&session, &"a".repeat(64), "owner", &sample(), false)?;
    let action = vote(&store.ui_views(&peer, me)?[0]);
    store.ui_invoke(&peer, me, action.clone())?;
    let mut card = sample();
    card["id"] = json!("receipt");
    card["archive"] = json!(true);
    card["feedback"] = json!({"kind":"toast","text":"Recorded","requestId":Uuid::new_v4()});
    let key = "b".repeat(64);
    assert!(
        store
            .publish_ui(&session, &key, "owner", &card, true)
            .is_err()
    );
    assert!(store.sync(0)?.messages.is_empty());
    assert_eq!(store.ui_views(&peer, me)?.len(), 1);
    card["feedback"]["requestId"] = json!(action.request_id);
    for _ in 0..2 {
        assert_eq!(store.publish_ui(&session, &key, "owner", &card, true)?, 1);
    }
    let messages = store.sync(0)?.messages;
    assert_eq!(messages.len(), 1);
    let views = store.ui_views(&peer, me)?;
    let receipt = views
        .iter()
        .find(|v| v["id"] == messages[0].id.to_string())
        .unwrap();
    assert_eq!(receipt["feedback"], card["feedback"]);
    Ok(())
}

#[test]
fn feedback_survives_a_silent_refresh_but_cannot_be_replayed_or_renewed() -> Result<()> {
    let (_root, store, _hub, session) = fixture()?;
    let peer = session.id.to_string();
    let me = store.account.id;
    let mut tab = sample();
    tab["surface"] = json!("tab");
    let publish = |k: &str, v: &Value| store.publish_ui(&session, &k.repeat(64), "owner", v, false);
    publish("a", &tab)?;
    let action = vote(&store.ui_views(&peer, me)?[0]);
    store.ui_invoke(&peer, me, action.clone())?;
    let frame = store.next_ui_action(session.id)?.unwrap();
    assert_eq!(frame["requestId"], json!(action.request_id));
    store.ack_ui_action(&session, serde_json::from_value(frame["eventId"].clone())?)?;
    let mut confirmed = tab.clone();
    confirmed["feedback"] = json!({"kind":"toast","text":"Recorded","requestId":Uuid::new_v4()});
    assert!(publish("b", &confirmed).is_err());
    confirmed["feedback"]["requestId"] = frame["requestId"].clone();
    assert_eq!(publish("b", &confirmed)?, 2);
    assert!(publish("c", &confirmed).is_err());
    tab["title"] = json!("Refreshed");
    assert_eq!(publish("c", &tab)?, 3);
    let latest = store.ui_views(&peer, me)?.remove(0);
    assert_eq!(latest["title"], "Refreshed");
    assert_eq!(latest["feedback"], confirmed["feedback"]);
    let expired = vote(&latest);
    store.ui_invoke(&peer, me, expired.clone())?;
    store
        .db
        .execute("UPDATE bot_ui_feedback SET expires=0", [])?;
    store
        .db
        .execute("UPDATE bot_ui_actions SET created=created-61000", [])?;
    assert_eq!(publish("b", &confirmed)?, 2);
    assert!(store.ui_views(&peer, me)?[0].get("feedback").is_none());
    confirmed["feedback"]["requestId"] = json!(expired.request_id);
    assert!(publish("d", &confirmed).is_err());
    Ok(())
}

#[test]
fn menu_actions_are_local_to_their_form() {
    let mut view = sample();
    view["surface"] = json!("tab");
    view["revision"] = json!(1);
    let mut action = vote(&view);
    view.as_object_mut().unwrap().remove("revision");
    view["menu"] = json!([
        {"label":"Edit","blocks":[{"type":"row","blocks":[
            {"type":"toggle","id":"stop","label":"Stop here"},
            {"type":"button","label":"Apply","actionId":"apply"}]}]},
        {"label":"Add","actionId":"add","prompt":{"title":"New stop","field":"stop","label":"Name","submit":"Add"}},
        {"label":"Cancel","actionId":"cancel","confirm":"Cancel?","destructive":true}
    ]);
    assert!(valid_ui_view(&view));
    assert!(valid_ui_action(&view, &action));
    action.action_id = "apply".into();
    assert!(!valid_ui_action(&view, &action));
    action.fields.remove("route");
    assert!(!valid_ui_action(&view, &action));
    action.fields.insert("stop".into(), "true".into());
    assert!(valid_ui_action(&view, &action));
    action.action_id = "cancel".into();
    assert!(!valid_ui_action(&view, &action));
    action.fields.clear();
    assert!(valid_ui_action(&view, &action));
    action.action_id = "add".into();
    assert!(!valid_ui_action(&view, &action));
    for bad in [" hi".to_owned(), "".to_owned(), "é".repeat(2049)] {
        action.fields.insert("stop".into(), bad);
        assert!(!valid_ui_action(&view, &action));
    }
    action.fields.insert("stop".into(), "Library".into());
    assert!(valid_ui_action(&view, &action));
    for replacement in [
        json!({"label":"Danger","actionId":"reset"}),
        json!({"label":"Danger","actionId":"apply"}),
        json!({"label":" Add ","actionId":"remove"}),
        json!({"label":"Bad","actionId":"yes","blocks":[{"type":"divider"}]}),
        json!({"label":"Huge","blocks":vec![json!({"type":"divider"});124]}),
    ] {
        view["menu"][2] = replacement;
        assert!(!valid_ui_view(&view));
    }
}

#[test]
fn app_images_require_a_bounded_baseline_jpeg_across_the_entire_view() -> Result<()> {
    use base64::engine::general_purpose::STANDARD;
    let encode = |width: u16, height: u16| {
        let mut bytes = vec![];
        jpeg_encoder::Encoder::new(&mut bytes, 70)
            .encode(
                &vec![128; usize::from(width) * usize::from(height)],
                width,
                height,
                jpeg_encoder::ColorType::Luma,
            )
            .unwrap();
        bytes
    };
    let mut view = sample();
    view["surface"] = json!("tab");
    let jpeg = encode(64, 32);
    view["blocks"] = json!([{"type":"article","title":"Today","source":"Journal","url":"https://example.org/news","image":STANDARD.encode(&jpeg)}]);
    assert!(valid_ui_view(&view));
    let mut wrong_process = jpeg.clone();
    let frame = jpeg.windows(2).position(|b| b == [0xff, 0xc0]).unwrap();
    wrong_process[frame + 1] = 0xc1;
    for invalid in [
        STANDARD.encode(encode(1025, 1)),
        STANDARD.encode(&jpeg[..jpeg.len() - 2]),
        STANDARD.encode(wrong_process),
        STANDARD.encode([&jpeg[..], &jpeg[..]].concat()),
        "https://example.org/file.jpg".into(),
    ] {
        view["blocks"][0]["image"] = json!(invalid);
        assert!(!valid_ui_view(&view));
    }
    let image =
        json!({"type":"image","alt":"Test image","image":STANDARD.encode(encode(1024,1024))});
    view["blocks"] = json!([image.clone()]);
    view["menu"] = json!([{"label":"More","blocks":[image.clone()]}]);
    assert!(valid_ui_view(&view));
    view["menu"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(image);
    assert!(!valid_ui_view(&view));
    Ok(())
}

#[test]
fn segments_cannot_hide_submissions_or_escape_a_tab_cursor() {
    let mut view = sample();
    view["surface"] = json!("tab");
    view["cursor"] = json!(2);
    view["blocks"] = json!([{"type":"segments","id":"period","options":[
        {"id":"day","label":"Today","blocks":[{"type":"text","text":"Current","newSince":2}]},
        {"id":"prior","label":"Yesterday","blocks":[{"type":"article","title":"Walk","source":"Local","newSince":1}]}
    ]}]);
    assert!(valid_ui_view(&view) && requires_activity(&view));
    let nested = view["blocks"][0].clone();
    for invalid in [
        nested,
        json!({"type":"button","label":"Join","actionId":"join"}),
        json!({"type":"input","label":"Name","id":"name"}),
        json!({"type":"article","title":"Too soon","source":"Local","newSince":3}),
        json!({"type":"text","text":"Too soon","newSince":3}),
    ] {
        view["blocks"][0]["options"][1]["blocks"] = json!([{"type":"stack","blocks":[invalid]}]);
        assert!(!valid_ui_view(&view));
    }
}

#[test]
fn seen_events_coalesce_without_acknowledging_a_newer_visit() -> Result<()> {
    let (_root, store, _hub, session) = fixture()?;
    let bot = session.id;
    let peer = bot.to_string();
    let mut tab = sample();
    tab["surface"] = json!("tab");
    tab["cursor"] = json!(2);
    let publish = |k: &str, v: &Value| store.publish_ui(&session, &k.repeat(64), "owner", v, false);
    publish("a", &tab)?;
    let id = store.ui_views(&peer, store.account.id)?[0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    store.ui_queue_seen(&peer, &id, 1, 2)?;
    let prior = store.next_ui_seen(bot)?.unwrap();
    assert_eq!(prior["kind"], "seen");
    tab["cursor"] = json!(1);
    assert!(publish("b", &tab).is_err());
    tab["cursor"] = json!(3);
    publish("b", &tab)?;
    store.ui_queue_seen(&peer, &id, 2, 3)?;
    store.ack_ui_action(&session, serde_json::from_value(prior["eventId"].clone())?)?;
    let current = store.next_ui_seen(bot)?.unwrap();
    assert_eq!(current["seenCursor"], 3);
    assert_ne!(current["eventId"], prior["eventId"]);
    let mut action = vote(&store.ui_views(&peer, store.account.id)?[0]);
    assert!(
        store
            .ui_invoke_seen(&peer, store.account.id, action.clone(), Some(4))
            .is_err()
    );
    action.request_id = Uuid::new_v4();
    store.ui_invoke_seen(&peer, store.account.id, action, Some(3))?;
    assert_eq!(store.next_ui_action(bot)?.unwrap()["seenCursor"], 3);
    store.withdraw_ui(&session, &"c".repeat(64), "owner", "tab", "poll")?;
    assert!(store.next_ui_seen(bot)?.is_none());
    Ok(())
}

#[test]
fn notices_are_scoped_to_a_live_tab_and_never_replace_its_revision() -> Result<()> {
    let (_root, store, _hub, session) = fixture()?;
    let peer = session.id.to_string();
    let me = store.account.id;
    let mut tab = sample();
    tab["surface"] = json!("tab");
    let publish = |k: &str, v: &Value| store.publish_ui(&session, &k.repeat(64), "owner", v, false);
    let send = |k: &str, text: &str, notify| {
        store.publish_app_notice(
            &session,
            &k.repeat(64),
            "owner",
            &json!({"noticeFor":"poll","text":text}),
            notify,
        )
    };
    assert!(send("b", "New", true).is_err());
    publish("a", &tab)?;
    assert!(send("b", "New", false).is_err());
    assert_eq!(send("b", "New", true)?, 1);
    assert_eq!(send("b", "New", true)?, 1);
    assert!(send("b", "Different", true).is_err());
    assert_eq!(send("c", "More", true)?, 2);
    let views = store.ui_views(&peer, me)?;
    assert_eq!(views.len(), 2);
    let notice = views.iter().find(|v| v["noticeFor"] == "poll").unwrap();
    assert_eq!(notice["fallback"], "More");
    assert_eq!(
        views.iter().find(|v| v["surface"] == "tab").unwrap()["revision"],
        1
    );
    assert!(store.sync(0)?.messages.is_empty());
    let mut spoof = sample();
    spoof["id"] = notice["viewId"].clone();
    assert!(publish("d", &spoof).is_err());
    assert!(
        store
            .withdraw_ui(
                &session,
                &"d".repeat(64),
                "owner",
                "message",
                spoof["id"].as_str().unwrap()
            )
            .is_err()
    );
    let mut exclusive = tab.clone();
    exclusive["id"] = json!("different");
    exclusive["appOnly"] = json!(true);
    publish("d", &exclusive)?;
    assert!(send("e", "Hidden", true).is_err());
    store.withdraw_ui(&session, &"e".repeat(64), "owner", "tab", "poll")?;
    assert_eq!(store.ui_views(&peer, me)?.len(), 1);
    Ok(())
}

#[test]
fn group_app_quick_add_is_first_and_submits_a_single_private_field() {
    let quick = json!({"type":"quickAdd","id":"find","actionId":"add","field":"items",
        "placeholder":"Search or add","allowCustom":true,"options":[{"label":"Milk","aliases":["whole milk"],"value":"Milk","detail":"Dairy"}],
        "recent":["Bread"]});
    let button = json!({"type":"button","actionId":"cancel","label":"Cancel"});
    let view = json!({"id":"shared","surface":"tab","title":"Shop","fallback":"Shop","blocks":[quick,button]});
    assert!(valid_ui_view(&view) && requires_instances(&view));
    let mut action = Invoke {
        id: "test".into(),
        revision: 1,
        action_id: "add".into(),
        request_id: Uuid::new_v4(),
        fields: BTreeMap::new(),
    };
    assert!(!valid_ui_action(&view, &action));
    for item in ["", " ", "x\ny", " 2 kg"] {
        action.fields.insert("items".into(), item.into());
        assert!(!valid_ui_action(&view, &action));
    }
    action.fields.insert("items".into(), "2 kg apples".into());
    assert!(valid_ui_action(&view, &action));
    action.fields.insert("find".into(), "draft".into());
    assert!(!valid_ui_action(&view, &action));
    action.fields.remove("find");
    action.action_id = "cancel".into();
    assert!(!valid_ui_action(&view, &action));
    action.fields.clear();
    assert!(valid_ui_action(&view, &action));
    for invalid in [
        json!([button, quick]),
        json!([quick, quick]),
        json!([{"type":"section","label":"List","blocks":[quick]}]),
        json!([quick,{"type":"button","actionId":"add","label":"Other"}]),
    ] {
        let mut clone = view.clone();
        clone["blocks"] = invalid;
        assert!(!valid_ui_view(&clone));
    }
}

#[test]
fn group_app_naming_accepts_an_explicit_blank_without_a_prefilled_value() {
    let mut view = json!({"surface":"tab","title":"Name","id":"shared","fallback":"Name",
    "blocks":[{"type":"input","label":"List name","placeholder":"Groceries","id":"name","submitActionId":"create"},
    {"type":"button","label":"Create","actionId":"create"}],
    "menu":[{"label":"Add","actionId":"new","prompt":{"title":"New","field":"name","label":"Name","allowEmpty":true,"placeholder":"Groceries 2","submit":"Create"}}]});
    assert!(valid_ui_view(&view) && requires_instances(&view));
    let mut action = Invoke {
        id: "id".into(),
        revision: 1,
        action_id: "create".into(),
        request_id: Uuid::new_v4(),
        fields: BTreeMap::new(),
    };
    assert!(valid_ui_action(&view, &action));
    action.action_id = "new".into();
    assert!(!valid_ui_action(&view, &action));
    action.fields.insert("name".into(), "".into());
    assert!(valid_ui_action(&view, &action));
    view["menu"][0]["prompt"]
        .as_object_mut()
        .unwrap()
        .remove("allowEmpty");
    assert!(!valid_ui_action(&view, &action));
    view["blocks"][1]["confirm"] = json!("Confirm?");
    assert!(!valid_ui_view(&view));
}

#[test]
fn tile_edit_uses_a_unique_prompt_scope_on_enabled_tab_buttons() {
    let edit = json!({"actionId":"qty.1","prompt":{"title":"Edit basil","label":"Quantity","field":"qty","value":"3 bunches","submit":"Save"}});
    let tile = json!({"type":"button","label":"Basil","actionId":"toggle.1","tile":{"edit":edit}});
    let input = json!({"type":"input","id":"name","label":"List name","required":true});
    let grid = json!({"type":"grid","browse":"items","blocks":[tile]});
    let mut v = json!({"surface":"tab","id":"food","title":"Food","fallback":"Items","blocks":[grid,input]});
    assert!(valid_ui_view(&v) && requires_instances(&v) && requires_tiles(&v));
    let mut action = Invoke {
        id: "test".into(),
        revision: 1,
        request_id: Uuid::new_v4(),
        action_id: "qty.1".into(),
        fields: BTreeMap::new(),
    };
    assert!(!valid_ui_action(&v, &action));
    for wrong in ["", " ", "4\nkg", "3 kg ", &"🌿".repeat(1025)] {
        action.fields.insert("qty".into(), wrong.into());
        assert!(!valid_ui_action(&v, &action));
    }
    action.fields.insert("qty".into(), "¼ kg".into());
    assert!(valid_ui_action(&v, &action));
    action.fields.insert("name".into(), "Draft".into());
    assert!(!valid_ui_action(&v, &action));
    action.action_id = "toggle.1".into();
    assert!(!valid_ui_action(&v, &action));
    action.fields.remove("qty");
    assert!(valid_ui_action(&v, &action));
    let clash = json!({"type":"button","label":"Conflict","actionId":"qty.1"});
    for blocks in [
        json!([grid, clash]),
        json!([clash, grid]),
        json!([tile, tile]),
    ] {
        let mut with_duplicate = v.clone();
        with_duplicate["blocks"] = blocks;
        assert!(!valid_ui_view(&with_duplicate));
    }
    for key in ["field", "value", "label", "title", "submit"] {
        let mut invalid = v.clone();
        invalid["blocks"][0]["blocks"][0]["tile"]["edit"]["prompt"]
            .as_object_mut()
            .unwrap()
            .remove(key);
        assert!(!valid_ui_view(&invalid));
    }
    v["blocks"][0]["blocks"][0]["disabled"] = json!(true);
    assert!(valid_ui_view(&v) && !valid_ui_action(&v, &action));
    action.action_id = "qty.1".into();
    action.fields = BTreeMap::from([("qty".into(), "3".into())]);
    assert!(!valid_ui_action(&v, &action));
    v["surface"] = json!("message");
    assert!(!valid_ui_view(&v));
    v["surface"] = json!("tab");
    v["blocks"] = json!([input]);
    v["menu"] = json!([{"label":"Options","blocks":[tile]}]);
    assert!(!valid_ui_view(&v));
}
