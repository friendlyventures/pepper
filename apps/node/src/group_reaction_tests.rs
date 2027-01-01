use super::*;
use crate::store::group_device::Action;
use serde_json::{from_value, json, to_value};

#[tokio::test]
async fn multiple_reactions_preserve_signed_history_and_replay_on_paired_devices() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("peer");
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut peer = Store::open(&path, Some("Member"))?;
    let a = owner.account.id;
    let b = peer.account.id;
    pair(&owner, &peer)?;
    let group = owner.create_group(None, &[b])?;
    join(&mut owner, &mut peer, &group)?;
    owner.send_group(&group, Uuid::new_v4(), "Hi", None, None)?;
    transfer(&owner, &peer, &group)?;
    let phone = peer.test_device()?;
    let desktop = peer.test_device()?;
    let db = Shared::new(Store::open(&path, None)?);
    let before = db
        .group_action(desktop.clone(), Action::Sync { after: 0 })
        .await?;
    let id = from_value(before["messages"][0]["id"].clone())?;
    let target = MessageRef { sender: a, id };
    let set = |emoji: &str, selected: bool| {
        json!({"action":"reaction","group":group,"sender":a,"id":id,
       "emoji":emoji,"selected":selected,"requestId":Uuid::new_v4()})
    };
    let heart = set("❤️", true);
    let confetti = set("🎉", true);
    db.group_action(phone.clone(), from_value(heart.clone())?)
        .await?;
    let confirmed = db
        .group_action(phone.clone(), from_value(confetti.clone())?)
        .await?;
    assert_eq!(
        confirmed["reactions"],
        json!({"mine":"🎉","mineAll":["❤️","🎉"]})
    );
    let paired = db
        .group_action(
            desktop.clone(),
            Action::Sync {
                after: before["cursor"].as_i64().unwrap(),
            },
        )
        .await?;
    assert_eq!(paired["messages"][0]["reactions"], confirmed["reactions"]);
    let hello = Hello {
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
        group: group.clone(),
        signal: None,
    };
    let summary = owner.group_summary(b, &hello)?;
    let mut legacy = to_value(&summary)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("reaction_sets");
    let (batch, _) = peer.group_batch(&group, a, summary)?;
    let (old, _) = peer.group_batch(&group, a, from_value(legacy)?)?;
    let mut wire = to_value(&batch)?;
    assert_eq!(wire["posts"], to_value(&old)?["posts"]);
    assert!(to_value(&old)?.get("reaction_sets").is_none());
    // A valid annotation cannot be moved to a different signed post.
    let mut misplaced = wire.clone();
    let signed = misplaced["reaction_sets"]["1"].take();
    misplaced["reaction_sets"] = json!({"0":signed});
    assert!(
        owner
            .apply_group_batch(&group, b, from_value(misplaced)?)
            .is_err()
    );
    wire["reaction_sets"]["1"]["data"]["all"][0] = json!("🍰");
    assert!(
        owner
            .apply_group_batch(&group, b, from_value(wire)?)
            .is_err()
    );
    assert!(
        owner
            .group_source(&group, target)?
            .get("reactions")
            .is_none()
    );
    owner.apply_group_batch(&group, b, batch)?;
    let from_peer = owner.group_source(&group, target)?;
    assert_eq!(
        from_peer["reactions"],
        json!({"others":["❤️","🎉"],"reactors":[b,b]})
    );
    owner.group_reaction(&group, target, Some("❤️".into()), Target::Message)?;
    let left = db
        .group_action(desktop.clone(), from_value(set("🎉", false))?)
        .await?;
    assert_eq!(left["reactions"], json!({"mine":"❤️"}));
    drop(db);
    let db = Shared::new(Store::open(&path, None)?);
    assert_eq!(db.group_action(phone, from_value(confetti)?).await?, left);
    let no_replay = db.group_action(desktop, Action::Sync { after: 0 }).await?;
    assert_eq!(no_replay["messages"][0]["reactions"], left["reactions"]);
    transfer(&peer, &owner, &group)?;
    assert_eq!(
        owner.group_source(&group, target)?["reactions"],
        json!({"mine":"❤️","others":["❤️"],"reactors":[b]})
    );
    transfer(&owner, &peer, &group)?;
    // A legacy clear on the owner seat leaves the peer's selection alone.
    owner.select_group_reaction(
        &group,
        target,
        Some("🎉".into()),
        Target::Message,
        crate::store::reactions::Selection {
            selected: Some(true),
            request: Some(Uuid::new_v4()),
        },
    )?;
    owner.group_reaction(&group, target, None, Target::Message)?;
    transfer(&owner, &peer, &group)?;
    assert_eq!(
        peer.group_source(&group, target)?["reactions"],
        json!({"mine":"❤️"})
    );
    owner.group_delete(&group, target, true)?;
    transfer(&owner, &peer, &group)?;
    assert!(
        db.group_action(peer.test_device()?, from_value(heart)?)
            .await
            .is_err()
    );
    for account in [&owner, &peer] {
        assert!(account.group_source(&group, target).is_err());
        for table in ["group_reaction_sets", "reaction_requests"] {
            assert_eq!(
                account
                    .db
                    .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                        .get::<_, i64>(0))?,
                0
            );
        }
    }
    Ok(())
}
