//! Selection is one intent, replication is a revisioned snapshot.
use super::*;
use crate::store::Store;
use serde_json::{from_value, json, to_value};

#[test]
fn multiple_reactions_survive_restart_retry_reorder_and_downgrade() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("reader");
    let mut reader = Store::open(&path, Some("Reader"))?;
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    let (a, b) = (author.account.id, reader.account.id);
    author.peer(b, "Reader")?;
    reader.peer(a, "Author")?;
    let phone = reader.test_device()?;
    let laptop = reader.test_device()?;
    let inbox = author.test_device()?;
    let id = author.submit(b, Uuid::new_v4(), "A".into(), None)?.id;
    reader.receive(a, &author.pending(b)?.unwrap())?;
    author.delivered(id)?;
    let set = |emoji: &str, selected: bool| json!({"peer":a,"reaction":{"sender":a,"id":id,"emoji":emoji,"selected":selected,"requestId":Uuid::new_v4()}});
    let route = "/v1/activity";
    let heart = json!({"peer":a,"reaction":{"sender":a,"id":id,"emoji":"❤️"}});
    reader.authorized_activity(&phone, route, heart.clone())?;
    let before = reader.sync_device(&laptop, 0)?;
    assert!(before.supports_multiple_reactions);
    // Reopen the pre-set schema with an unsent single reaction.
    reader.db.execute_batch(
        "DROP TRIGGER clear_reactions_mine; DROP TRIGGER clear_reactions_theirs;
        ALTER TABLE reactions DROP COLUMN mine_all; ALTER TABLE reactions DROP COLUMN theirs_all;",
    )?;
    drop(reader);
    let mut reader = Store::open(&path, None)?;
    let old = reader.next_activity(a)?.unwrap();
    let celebrate = set("🎉", true);
    let changed = reader.authorized_activity(&phone, route, celebrate.clone())?;
    assert_eq!(
        changed["reactions"],
        json!({"mine":"🎉","mineAll":["❤️","🎉"]})
    );
    reader.activity_sent(a, old)?;
    let paired = reader.sync_device(&laptop, before.cursor)?;
    assert_eq!(
        to_value(&paired.messages[0])?["reactions"],
        changed["reactions"]
    );
    let update = reader.next_activity(a)?.unwrap();
    let wire = to_value(&update)?;
    assert!(wire["reactions"][0]["reaction"].get("requestId").is_none());
    for bad in [
        json!(["🎉", "🎉"]),
        json!(["🤔", "x", "🎉"]),
        json!(["🎉", "❤️"]),
    ] {
        let mut invalid = wire.clone();
        invalid["reactions"][0]["all"] = bad;
        assert!(author.receive_activity(b, from_value(invalid)?).is_err());
    }
    author.receive_activity(b, from_value(wire.clone())?)?;
    let remote = author.sync_device(&inbox, 0)?;
    assert_eq!(
        to_value(&remote.messages[0])?["reactions"],
        json!({"theirs":"🎉","theirsAll":["❤️","🎉"]})
    );
    assert_eq!(remote.reaction_alerts.len(), 1);
    let remove = set("❤️", false);
    let left = reader.authorized_activity(&laptop, route, remove)?;
    assert_eq!(left["reactions"], json!({"mine":"🎉"}));
    reader.activity_sent(a, update)?;
    author.receive_activity(b, reader.next_activity(a)?.unwrap())?;
    author.receive_activity(b, from_value(wire)?)?;
    let remote = author.sync_device(&inbox, remote.cursor)?;
    assert_eq!(
        to_value(&remote.messages[0])?["reactions"],
        json!({"theirs":"🎉"})
    );
    assert_eq!(remote.reaction_alerts.len(), 1);
    let removed = reader.authorized_activity(&laptop, route, set("🎉", false))?;
    assert_eq!(removed, json!({"ok":true,"reactions":null}));
    author.receive_activity(b, reader.next_activity(a)?.unwrap())?;
    assert!(
        author
            .sync_device(&inbox, remote.cursor)?
            .reaction_alerts
            .is_empty()
    );
    drop(reader);
    let mut reader = Store::open(&path, None)?;
    let cursor = reader.sync_device(&phone, 0)?.cursor;
    assert_eq!(
        reader.authorized_activity(&phone, route, celebrate.clone())?,
        removed
    );
    assert_eq!(reader.sync_device(&phone, cursor)?.messages.len(), 0);
    let mut conflict = celebrate;
    conflict["reaction"]["selected"] = json!(false);
    assert!(reader.authorized_activity(&phone, route, conflict).is_err());
    reader.authorized_activity(&phone, route, heart.clone())?;
    reader.authorized_activity(&phone, route, set("🎊", true))?;
    // Old code updates only the scalar and revision.
    reader
        .db
        .execute("UPDATE reactions SET mine='👍',mine_rev=mine_rev+1", [])?;
    assert_eq!(
        to_value(&reader.sync_device(&phone, 0)?.messages[0])?["reactions"],
        json!({"mine":"👍"})
    );
    // A legacy client has only the replacement API. Its clear supersedes
    // every member of its side of the set, including the latest projection.
    let late = set("🥳", true);
    reader.authorized_activity(&phone, route, late.clone())?;
    let mut clear = heart;
    clear["reaction"]["emoji"] = json!(null);
    reader.authorized_activity(&laptop, route, clear)?;
    assert_eq!(
        reader.authorized_activity(&phone, route, late.clone())?,
        removed
    );
    reader.delete_message(from_value(json!({"sender":a,"id":id,"scope":"me"}))?)?;
    assert!(reader.authorized_activity(&phone, route, late).is_err());
    assert!(reader.sync_device(&laptop, 0)?.messages.is_empty());
    assert_eq!(
        reader
            .db
            .query_row("SELECT count(*) FROM reaction_requests", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[test]
fn multiple_reactions_validate_each_intent_and_bound_each_target() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let me = owner.account.id;
    let id = owner.submit(me, Uuid::new_v4(), "Saved".into(), None)?.id;
    let route = "/v1/activity";
    let set = |emoji: &str, selected: bool| json!({"peer":me,"reaction":{"id":id,"sender":me,"emoji":emoji,"requestId":Uuid::new_v4(),"selected":selected}});
    for key in ["emoji", "selected", "requestId"] {
        let mut item = set("❤️", true);
        item["reaction"][key] = json!(null);
        assert!(owner.device_activity(route, item.clone()).is_err());
        item["reaction"].as_object_mut().unwrap().remove(key);
        assert!(owner.device_activity(route, item).is_err());
    }
    for emoji in ["👍", "👍🏻", "❤️", "😁", "👩🏽‍💻", "🤯", "🎉", "💯"] {
        owner.device_activity(route, set(emoji, true))?;
    }
    let cursor = owner.sync(0)?.cursor;
    let noop = set("👍🏻", true);
    owner.device_activity(route, noop.clone())?;
    assert!(owner.sync(cursor)?.messages.is_empty());
    let ninth = set("🎄", true);
    assert!(owner.device_activity(route, ninth.clone()).is_err());
    owner.device_activity(route, set("👍🏻", false))?;
    owner.device_activity(route, noop)?;
    owner.device_activity(route, ninth)?;
    assert_eq!(
        to_value(&owner.sync(cursor)?.messages[0])?["reactions"]["mineAll"],
        json!(["👍", "❤️", "😁", "👩🏽‍💻", "🤯", "🎉", "💯", "🎄"])
    );
    assert!(owner.waiting_activity()?.is_empty());
    Ok(())
}
