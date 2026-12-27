//! Offline cleanup for a single, deliberately tagged owner-only acceptance run.
//! Ordinary bot removal must preserve transcripts and never calls this path.
use super::Store;
use crate::bots;
use anyhow::{Context, Result, ensure};
use iroh::EndpointId;
use rusqlite::{Transaction, TransactionBehavior};
use std::{
    fs::{self, OpenOptions},
    os::unix::fs::PermissionsExt,
    path::Path,
};
use uuid::Uuid;

pub(crate) fn purge(
    data: &Path,
    owner: EndpointId,
    bot: EndpointId,
    pilot: Uuid,
    apply: bool,
) -> Result<()> {
    ensure!(
        pilot.get_version_num() == 4 && owner != bot,
        "invalid pilot identity"
    );
    let dir = fs::symlink_metadata(data)?;
    ensure!(
        dir.is_dir()
            && dir.permissions().mode() & 0o077 == 0
            && fs::symlink_metadata(data.join("node.sqlite"))?.is_file()
            && fs::symlink_metadata(data.join("bots.sqlite"))?.is_file(),
        "expected an existing private node and bot registry"
    );
    let _lock = {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(data.join("serve.lock"))?;
        lock.try_lock()
            .context("stop the node before checking or purging a pilot")?;
        lock
    };
    // Check the creation request, not just the mutable display name. No other
    // account may ever have been assigned this bot, even if now unassigned.
    bots::verify_pilot(data, owner, bot, pilot)?;
    let store = Store::open(data, None)?;
    ensure!(
        store.account.id == owner && !store.is_deleted()?,
        "wrong or retired owner"
    );
    let tx = Transaction::new_unchecked(&store.db, TransactionBehavior::Immediate)?;
    remove_history(&store, bot, pilot)?;
    if !apply {
        tx.rollback()?;
        println!("Pilot {pilot} verified. No pilot data removed. Repeat with --apply to purge.");
        return Ok(());
    }

    // Two databases. Commit the archive first so a crash leaves the paused
    // credential and its proof of scope intact. Repeating the command with
    // no remaining transcript or group must then be safe.
    tx.commit()?;
    bots::purge(data, bot)
        .context("pilot history cleared; keep the node stopped and retry registry cleanup")?;
    println!("Purged pilot {pilot}.");
    Ok(())
}

fn remove_history(store: &Store, bot: EndpointId, pilot: Uuid) -> Result<()> {
    let db = &store.db;
    let unread_before = store.unread_revision()?;
    let title = format!("Bot pilot {pilot}");
    let mut matches = db.prepare("SELECT id FROM group_chats WHERE title=? LIMIT 2")?;
    let groups = matches
        .query_map([title], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ensure!(groups.len() <= 1, "ambiguous pilot group");
    if let Some(group) = groups.first() {
        store.purge_pilot_group(group, bot)?;
    }
    ensure!(
        !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_bots WHERE id=?1)
             OR EXISTS(SELECT 1 FROM bot_events WHERE bot=?1 AND group_id IS NOT NULL)",
            [bot.to_string()],
            |r| r.get::<_, bool>(0)
        )?,
        "bot has history outside its pilot group"
    );
    store.purge_bot(bot)?;
    if store.unread_revision()? != unread_before {
        super::push::queue_refresh(db, super::now())?;
    }

    // Both feeds allocate positions from the current tip. Lower only the
    // checkpoints beyond the new tip so a client syncing after a burst of
    // new traffic cannot skip messages at reused positions.
    db.execute(
        "UPDATE devices SET issued_cursor=(SELECT coalesce(max(changed),0) FROM messages)
         WHERE issued_cursor>(SELECT coalesce(max(changed),0) FROM messages)",
        [],
    )?;
    db.execute(
        "UPDATE group_device_cursors SET issued=(SELECT cursor FROM group_high)
         WHERE issued>(SELECT cursor FROM group_high)",
        [],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;
    use serde_json::json;

    #[test]
    fn purge_is_scoped_and_rewinds_paired_devices_before_positions_are_reused() -> Result<()> {
        let root = tempfile::tempdir()?;
        let data = root.path().join("owner");
        let mut store = Store::open(&data, Some("Owner"))?;
        let owner = store.account.id;
        let pilot = Uuid::new_v4();
        let title = format!("Bot pilot {pilot}");
        let token = store.test_device()?;
        let kept = store.submit(owner, Uuid::new_v4(), "keep".into(), None)?;
        let marker = store.sync_device(&token, 0)?.cursor;

        let hub = bots::Hub::open(&data, owner, "Owner", vec![])?;
        let run = |action, body| hub.admin(action, body, &[owner]);
        let created = run(
            "create",
            json!({"requestId":pilot,"name":title,"description":""}),
        )?;
        let bot: EndpointId = serde_json::from_value(created["id"].clone())?;
        let detail = run("detail", json!({"id":bot}))?;
        let session = hub
            .authenticate(detail["token"].as_str().unwrap(), "direct")
            .ok()
            .context("connect pilot")?;
        run("assign", json!({"id":bot,"people":[owner],"assigned":true}))?;
        store.bots = Some(hub.clone());
        store.sync_bots()?;
        store.submit(bot, Uuid::new_v4(), "test".into(), None)?;
        let event = store.next_bot_event(bot)?.context("missing test event")?;
        let event_id = serde_json::from_value(event["eventId"].clone())?;
        store.reply_bot_event(bot, event_id, "pilot", "response", session.generation)?;
        store.create_group(Some(&title), &[])?;
        assert!(purge(&data, owner, bot, pilot, true).is_err());
        run("pause", json!({"id":bot,"paused":true}))?;
        run(
            "assign",
            json!({"id":bot,"people":[owner],"assigned":false}),
        )?;
        store.sync_bots()?;
        let last = store.sync_device(&token, marker)?.cursor;
        // An offline phone can still have a badge from a previous run.
        store.db.execute(
            "INSERT INTO push_routes(device,route,credential,badge) SELECT id,?1,?1,1 FROM devices",
            ["test"],
        )?;
        let had_unread = store.sync(0)?.unread_count > 0;
        drop(store);
        let serving = fs::File::create(data.join("serve.lock"))?;
        serving.try_lock()?;
        assert!(purge(&data, owner, bot, pilot, true).is_err());
        drop(serving);
        assert!(purge(&data, owner, bot, Uuid::new_v4(), true).is_err());
        purge(&data, owner, bot, pilot, false)?;
        assert_eq!(Store::open(&data, None)?.sync(0)?.messages.len(), 3);
        purge(&data, owner, bot, pilot, true)?;
        let mut store = Store::open(&data, None)?;
        let remaining = store.sync(0)?;
        assert_eq!(remaining.messages.len(), 1);
        assert_eq!(remaining.messages[0].id, kept.id);
        assert_eq!(remaining.unread_count, 0);
        assert_eq!(
            store.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM push_jobs WHERE badge_only)",
                [],
                |r| r.get::<_, bool>(0)
            )?,
            had_unread
        );
        assert!(!store.has_bot_contact(bot)?);
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM group_chats", [], |r| r
                    .get::<_, i64>(0))?,
            0
        );
        assert!(hub.profile(bot)?.is_none());
        assert!(data.join("bot-keys").read_dir()?.next().is_none());
        let next = store.submit(owner, Uuid::new_v4(), "next".into(), None)?;
        let rewind = store.sync_device(&token, last)?;
        assert_eq!((rewind.rewind_from, rewind.cursor), (Some(last), marker));
        let page = store.sync_device(&token, rewind.cursor)?;
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].id, next.id);
        Ok(())
    }

    #[test]
    fn a_matching_title_never_authorizes_deleting_a_human_group() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut store = Store::open(&root.path().join("owner"), Some("Owner"))?;
        let human = SecretKey::generate().public();
        store.peer(human, "Person")?;
        let pilot = Uuid::new_v4();
        let group = store.create_group(Some(&format!("Bot pilot {pilot}")), &[human])?;
        let tx = store.db.unchecked_transaction()?;
        assert!(remove_history(&store, SecretKey::generate().public(), pilot).is_err());
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM group_members WHERE group_id=?",
                [group],
                |r| r.get::<_, i64>(0)
            )?,
            2
        );
        Ok(())
    }
}
