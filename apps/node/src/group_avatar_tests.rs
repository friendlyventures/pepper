use super::*;
use crate::bots::Hub;
use serde_json::{Value, from_value, json};

fn portrait(owner: &mut Store, bot: EndpointId, photo: Option<String>) -> Result<()> {
    let hub = owner.bots.as_ref().unwrap();
    hub.admin(
        "edit",
        json!({"id":bot,"name":"Scout","description":"Test","photo":photo}),
        &[owner.account.id],
    )?;
    owner.sync_bots()
}

fn choose(store: &Store, g: &str, bot: EndpointId) -> Result<()> {
    store.use_bot_photo(
        g,
        bot,
        &store.bot_addition_revision(g)?,
        &store.group_photo_revision(g)?,
    )
}

#[tokio::test]
async fn paired_creator_can_follow_a_seat_and_cancel_a_late_retry() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("Owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let (hub, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = owner.create_group(Some("Family"), &[])?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    assert!(choose(&owner, &g, bot).is_err());
    portrait(&mut owner, bot, photo(11)?)?;
    let before = count(&owner, &g)?;
    let profile = hub.access(bot)?;
    let phone = owner.test_device()?;
    let tablet = owner.test_device()?;
    let db = Shared::new(owner);
    let sync = async |token: &str| -> Result<Value> {
        let page = db
            .group_action(
                token.to_owned(),
                from_value(json!({"action":"sync","after":0}))?,
            )
            .await?;
        Ok(page["groups"][0]["group"].clone())
    };
    let group = sync(&phone).await?;
    assert_eq!(group["members"][1]["bot"]["canUseGroupPhoto"], true);
    assert!(group.get("photoBot").is_none());
    let input = json!({"action":"useBotPhoto","group":g,"id":bot,"botAdditionRevision":group["botAdditionRevision"],"photoRevision":group["photoRevision"]});
    db.group_action(phone.clone(), from_value(input.clone())?)
        .await?;
    let followed = sync(&tablet).await?;
    assert_eq!(followed["photoBot"], json!(bot));
    assert_ne!(group["photoRevision"], followed["photoRevision"]);
    assert!((1..1 << 53).contains(&followed["photoVersion"].as_i64().unwrap()));
    db.group_action(tablet.clone(), from_value(input.clone())?)
        .await?;
    assert_eq!(sync(&phone).await?, followed);
    assert_eq!(hub.access(bot)?, profile);
    drop(db);
    drop(hub);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(Hub::open(
        root.path(),
        owner.account.id,
        "Operator",
        vec![],
    )?);
    owner.sync_bots()?;
    assert_eq!(owner.group_photo_source(&g)?, Some(bot.to_string()));
    portrait(&mut owner, bot, None)?;
    assert_eq!(owner.group_photo(&g)?, (None, 0));
    assert_eq!(owner.group_photo_source(&g)?, Some(bot.to_string()));
    portrait(&mut owner, bot, photo(23)?)?;
    assert_eq!(owner.group_photo(&g)?.0, photo(23)?);
    portrait(&mut owner, bot, None)?;
    owner.set_group_photo(&g, None)?;
    portrait(&mut owner, bot, photo(80)?)?;
    assert!(owner.group_photo_source(&g)?.is_none());
    assert_eq!(owner.group_photo(&g)?, (None, 0));
    assert_eq!(count(&owner, &g)?, before);
    let db = Shared::new(owner);
    assert!(db.group_action(phone, from_value(input)?).await.is_err());
    Ok(())
}

#[test]
fn peers_receive_snapshots_and_an_offline_custom_replacement_ends_following() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("Owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("Reader"), Some("Reader"))?;
    let (_, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    pair(&owner, &peer)?;
    let g = owner.create_group(Some("Group"), &[peer.account.id])?;
    join(&mut owner, &mut peer, &g)?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    portrait(&mut owner, bot, photo(12)?)?;
    transfer(&owner, &peer, &g)?;
    choose(&peer, &g, bot)?;
    transfer(&peer, &owner, &g)?;
    assert_eq!(owner.group_photo_source(&g)?, Some(bot.to_string()));
    assert_eq!(peer.group_photo(&g)?, owner.group_photo(&g)?);
    let count_before = count(&peer, &g)?;
    portrait(&mut owner, bot, None)?;
    transfer(&owner, &peer, &g)?;
    assert_eq!(peer.group_photo(&g)?, (None, 0));
    portrait(&mut owner, bot, photo(55)?)?;
    transfer(&owner, &peer, &g)?;
    assert_eq!(peer.group_photo(&g)?.0, photo(55)?);
    // Even an identical custom image from a peer is a new explicit choice.
    let prior = owner.group_photo_revision(&g)?;
    peer.set_group_photo(&g, photo(55)?)?;
    transfer(&peer, &owner, &g)?;
    assert_ne!(owner.group_photo_revision(&g)?, prior);
    assert!(owner.group_photo_source(&g)?.is_none());
    portrait(&mut owner, bot, photo(66)?)?;
    transfer(&owner, &peer, &g)?;
    assert_eq!(peer.group_photo(&g)?.0, photo(55)?);
    assert_eq!(count(&peer, &g)?, count_before);
    Ok(())
}

#[test]
fn revocation_and_reinvite_cannot_restore_old_group_photo() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("Owner"), Some("Owner"))?;
    let (hub, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = owner.create_group(Some("Crew"), &[])?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    portrait(&mut owner, bot, photo(120)?)?;
    let before = owner.bot_addition_revision(&g)?;
    choose(&owner, &g, bot)?;
    owner.remove_group(&g, bot)?;
    assert_eq!(owner.group_photo(&g)?, (None, 0));
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    assert!(
        owner
            .use_bot_photo(&g, bot, &before, &owner.group_photo_revision(&g)?)
            .is_err()
    );
    assert!(owner.group_photo_source(&g)?.is_none());
    choose(&owner, &g, bot)?;
    for mode in ["none", "all"] {
        let mut policy = serde_json::to_value(hub.access(bot)?)?;
        policy["groupMode"] = json!(mode);
        hub.set_access(bot, from_value(policy)?)?;
        owner.sync_bots()?;
        assert!(owner.group_photo_source(&g)?.is_none());
        assert_eq!(owner.group_photo(&g)?, (None, 0));
    }
    choose(&owner, &g, bot)?;
    owner.set_group_photo(&g, photo(75)?)?;
    owner.remove_group(&g, bot)?;
    assert_eq!(owner.group_photo(&g)?.0, photo(75)?);
    Ok(())
}

#[test]
fn legacy_photo_converges_and_repairs_source_without_clobbering_a_later_edit() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("Owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("Peer"), Some("Peer"))?;
    let (_, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    pair(&owner, &peer)?;
    let g = owner.create_group(Some("Group"), &[peer.account.id])?;
    join(&mut owner, &mut peer, &g)?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    portrait(&mut owner, bot, photo(25)?)?;
    transfer(&owner, &peer, &g)?;
    choose(&owner, &g, bot)?;
    let hello: Hello =
        from_value(json!({"group":g,"bots":true,"bot_posts":true,"attachments":true}))?;
    let summary = || peer.group_summary(owner.account.id, &hello);
    let mut legacy = serde_json::to_value(summary()?)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("avatar_source");
    let (batch, _) = owner.group_batch(&g, peer.account.id, from_value(legacy)?)?;
    assert!(
        serde_json::to_value(&batch)?["avatar"]["data"]
            .get("source")
            .is_none()
    );
    peer.apply_group_batch(&g, owner.account.id, batch)?;
    assert_eq!(peer.group_photo(&g)?, owner.group_photo(&g)?);
    assert!(peer.group_photo_source(&g)?.is_none());
    let (repair, _) = owner.group_batch(&g, peer.account.id, summary()?)?;
    assert!(serde_json::to_value(&repair)?["avatar"]["data"]["source"].is_object());
    peer.apply_group_batch(&g, owner.account.id, repair.clone())?;
    assert_eq!(peer.group_photo_source(&g)?, Some(bot.to_string()));
    peer.set_group_photo(&g, photo(25)?)?;
    peer.apply_group_batch(&g, owner.account.id, repair)?;
    assert!(peer.group_photo_source(&g)?.is_none());
    transfer(&peer, &owner, &g)?;
    assert!(owner.group_photo_source(&g)?.is_none());
    Ok(())
}

#[test]
fn same_clock_and_pixels_resolve_to_one_seat_even_after_a_missed_revocation() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("Owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("Peer"), Some("Peer"))?;
    let (hub, first, _) = assigned_group_bot(&mut owner, root.path())?;
    let me = owner.account.id;
    let created = hub.admin(
        "create",
        json!({"requestId":Uuid::new_v4(),"name":"Other","description":"Test"}),
        &[me],
    )?;
    let second: EndpointId = from_value(created["id"].clone())?;
    hub.admin(
        "assign",
        json!({"id":second,"people":[me],"assigned":true}),
        &[me],
    )?;
    owner.sync_bots()?;
    pair(&owner, &peer)?;
    let g = owner.create_group(Some("Group"), &[peer.account.id])?;
    join(&mut owner, &mut peer, &g)?;
    for bot in [first, second] {
        owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
        portrait(&mut owner, bot, photo(25)?)?;
    }
    transfer(&owner, &peer, &g)?;
    choose(&peer, &g, first)?;
    choose(&owner, &g, second)?;
    assert_eq!(owner.group_photo(&g)?, peer.group_photo(&g)?);
    assert_ne!(
        owner.group_photo_revision(&g)?,
        peer.group_photo_revision(&g)?
    );
    transfer(&owner, &peer, &g)?;
    transfer(&peer, &owner, &g)?;
    let linked = owner.group_photo_source(&g)?.unwrap();
    assert_eq!(peer.group_photo_source(&g)?.unwrap(), linked);
    assert_eq!(
        owner.group_photo_revision(&g)?,
        peer.group_photo_revision(&g)?
    );
    let bot = linked.parse()?;
    for mode in ["none", "all"] {
        let mut policy = serde_json::to_value(hub.access(bot)?)?;
        policy["groupMode"] = json!(mode);
        hub.set_access(bot, from_value(policy)?)?;
    }
    owner.sync_bots()?;
    transfer(&owner, &peer, &g)?;
    for member in [&owner, &peer] {
        assert!(member.group_photo_source(&g)?.is_none());
        assert_eq!(member.group_photo(&g)?, (None, 0));
    }
    Ok(())
}
