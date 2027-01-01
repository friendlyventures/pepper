use super::*;
use crate::store::reactions::Target;
use crate::{federation, node, store::Shared};
use iroh::Endpoint;
use iroh_relay::server::{RelayConfig, Server, ServerConfig};
use pepper_relays::Relays;
use tokio::time::{Duration, timeout};

#[path = "group_avatar_tests.rs"]
mod group_avatar;
#[path = "group_bot_addition_tests.rs"]
mod group_bot_addition;
#[path = "group_contact_tests.rs"]
mod group_contacts;
#[path = "group_voice_tests.rs"]
mod group_voice;

fn pair(creator: &Store, member: &Store) -> Result<()> {
    creator.peer(member.account.id, &member.account.name)?;
    member.peer(creator.account.id, &creator.account.name)
}

fn additional_account(data: &std::path::Path, name: &str) -> Result<Store> {
    let key = SecretKey::generate();
    let path = data.join("people").join(key.public().to_string());
    Store::open_with_key(&path, Some((name, key)))
}

fn transfer_signal(from: &mut Store, to: &Store, g: &str) -> Result<Hello> {
    let job = from
        .group_jobs()?
        .into_iter()
        .find(|j| j.peer == to.account.id && j.hello.group == g && j.hello.is_signal())
        .unwrap();
    let hello = job.hello.clone();
    assert!(matches!(
        to.group_summary(from.account.id, &hello)?,
        Summary::Done
    ));
    from.finish_group_job(job, Some(false))?;
    Ok(hello)
}

fn transfer(from: &Store, to: &Store, g: &str) -> Result<()> {
    let request = Hello {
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
        group: g.to_string(),
        signal: None,
    };
    loop {
        let summary = to.group_summary(from.account.id, &request)?;
        let (batch, more) = from.group_batch(g, to.account.id, summary)?;
        to.apply_group_batch(g, from.account.id, batch)?;
        if !more {
            return Ok(());
        }
    }
}

fn join(from: &mut Store, to: &mut Store, g: &str) -> Result<()> {
    transfer_signal(from, to, g)?;
    assert!(to.joined(g).is_err());
    to.respond_group(g, true)?;
    transfer_signal(to, from, g)?;
    transfer(from, to, g)
}

fn count(s: &Store, g: &str) -> Result<i64> {
    Ok(s.db.query_row(
        "SELECT count(*) FROM group_messages WHERE group_id=?",
        [g],
        |r| r.get(0),
    )?)
}

fn photo(level: u8) -> Result<Option<String>> {
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[level; 160 * 160],
        160,
        160,
        jpeg_encoder::ColorType::Luma,
    )?;
    Ok(Some(STANDARD.encode(jpeg)))
}

#[tokio::test]
async fn paired_devices_reconcile_partial_reads_without_a_new_message() -> Result<()> {
    use crate::store::group_device::Action;
    use serde_json::json;

    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut reader = Store::open(&root.path().join("reader"), Some("Reader"))?;
    pair(&owner, &reader)?;
    let peer = owner.account.id;
    let me = reader.account.id;
    let group = owner.create_group(None, &[me])?;
    join(&mut owner, &mut reader, &group)?;
    let mut direct = vec![];
    for _ in 0..127 {
        owner.submit(me, Uuid::new_v4(), "DM".into(), None)?;
        let id = reader.receive(peer, &owner.pending(me)?.unwrap())?;
        owner.delivered(id)?;
        direct.push(id.to_string());
    }
    direct.reverse();
    for body in ["older", "newer"] {
        owner.send_group(&group, Uuid::new_v4(), body, None, None)?;
        transfer(&owner, &reader, &group)?;
    }
    let phone = reader.test_device()?;
    let laptop = reader.test_device()?;
    let db = Shared::new(reader);
    let first = db.sync_device(phone.clone(), 0, None).await?;
    assert!(first.more && first.unread_ids.is_none());
    let page = db.sync_device(phone.clone(), first.cursor, None).await?;
    let groups = db
        .group_action(phone.clone(), Action::Sync { after: 0 })
        .await?;
    assert_eq!(groups["unreadRevision"], page.unread_revision);
    let older = &groups["messages"][0]["id"];
    let newer = &groups["messages"][1]["id"];
    let ids = page.unread_ids.unwrap();
    assert_eq!(page.unread_count, 129);
    assert_eq!(ids[&peer.to_string()], direct[..126]);
    assert_eq!(json!(ids[&group]), json!([newer, older]));

    // Reading the newer message twice must leave its older neighbor unread.
    for _ in 0..2 {
        db.group_action(
            laptop.clone(),
            serde_json::from_value(json!({"action":"read","group":group,"ids":[newer]}))?,
        )
        .await?;
    }
    let after = groups["cursor"].as_i64().unwrap();
    let groups = db
        .group_action(phone.clone(), Action::Sync { after })
        .await?;
    let next = db
        .sync_device(phone, page.cursor, Some(page.unread_revision))
        .await?;
    assert_eq!(next.cursor, page.cursor);
    assert_eq!(groups["cursor"], after);
    assert!(next.unread_revision > page.unread_revision);
    assert_eq!(groups["unreadRevision"], next.unread_revision);
    assert_eq!(groups["unreadByPeer"][&group], 1);
    assert_eq!(next.unread_count, 128);
    let ids = next.unread_ids.unwrap();
    assert_eq!(ids[&peer.to_string()], direct);
    assert_eq!(json!(ids[&group]), json!([older]));
    Ok(())
}

#[tokio::test]
async fn group_creation_syncs_inbox_time_before_any_messages() -> Result<()> {
    use crate::store::group_device::Action;
    use serde_json::json;

    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    pair(&owner, &peer)?;
    let phone = owner.test_device()?;
    let laptop = owner.test_device()?;
    let db = Shared::new(owner);
    let start = now();
    let create = serde_json::from_value(json!({"action":"create","members":[peer.account.id]}))?;
    let group = db.group_action(phone.clone(), create).await?;
    let finish = now();
    let first = db.group_action(phone, Action::Sync { after: 0 }).await?;
    drop(db);

    let db = Shared::new(Store::open(&path, None)?);
    let paired = db
        .group_action(laptop.clone(), Action::Sync { after: 0 })
        .await?;
    let created = group["connectedAt"].as_i64().expect("inbox creation time");
    assert!((start..=finish).contains(&created));
    for page in [first, paired] {
        assert_eq!(page["groups"][0]["id"], group["id"]);
        assert_eq!(page["groups"][0]["connectedAt"], created);
        assert_eq!(page["messages"], json!([]));
        assert_eq!(page["cursor"], 0);
    }

    // Simulate an archive from before we recorded group creation.
    db.with_store(|s| {
        s.db.execute_batch("ALTER TABLE group_chats DROP COLUMN created")?;
        Ok(())
    })
    .await?;
    drop(db);
    let upgraded = Shared::new(Store::open(&path, None)?);
    let page = upgraded
        .group_action(laptop, Action::Sync { after: 0 })
        .await?;
    assert_eq!(page["groups"][0]["id"], group["id"]);
    assert!(page["groups"][0].get("connectedAt").is_none());
    Ok(())
}

#[tokio::test]
async fn group_creation_commits_avatar_and_invitations_together() -> Result<()> {
    use serde_json::{from_value, json};

    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    pair(&owner, &peer)?;
    let token = owner.test_device()?;
    let db = Shared::new(owner);
    let page = serde_json::to_value(db.sync_device(token.clone(), 0, None).await?)?;
    assert_eq!(page["canCreateGroupPhoto"], true);
    let create = |portrait| {
        from_value(json!({"action":"create","members":[peer.account.id],"photo":portrait}))
    };
    assert!(
        db.group_action(token.clone(), create("bad")?)
            .await
            .is_err()
    );
    let sync = from_value(json!({"action":"sync","after":0}))?;
    assert_eq!(
        db.group_action(token.clone(), sync).await?["groups"],
        json!([])
    );
    db.with_store(|owner| {
        assert!(owner.group_jobs()?.is_empty());
        Ok(())
    })
    .await?;

    let portrait = photo(77)?.unwrap();
    let chat = db.group_action(token, create(&portrait)?).await?;
    let group = chat["id"].as_str().unwrap();
    let version = chat["group"]["photoVersion"].as_i64().unwrap();
    assert!(version > 0 && !chat.to_string().contains(&portrait));
    drop(db);
    let mut owner = Store::open(&path, None)?;
    assert!(peer.group_photo(group).is_err());
    join(&mut owner, &mut peer, group)?;
    assert_eq!(peer.group_photo(group)?, (Some(portrait), version));
    assert_eq!(count(&peer, group)?, 0);
    Ok(())
}

#[test]
fn group_avatars_converge_without_requiring_a_new_post_format() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut editor = Store::open(&root.path().join("editor"), Some("Editor"))?;
    let path = root.path().join("late");
    let mut late = Store::open(&path, Some("Late"))?;
    pair(&owner, &editor)?;
    pair(&owner, &late)?;
    let g = owner.create_group(None, &[editor.account.id, late.account.id])?;
    let hello = Hello {
        group: g.clone(),
        signal: None,
        forwards: true,
        caption_reactions: true,
        png_photos: true,
        extended_media: true,
        paired_media: true,
        large_video: true,
        bots: true,
        bot_posts: true,
        bot_edits: true,
        attachments: true,
    };
    join(&mut owner, &mut editor, &g)?;
    editor.set_group_photo(&g, photo(42)?)?;
    // An authenticated peer's bad counter must not lock out local edits.
    let tx = editor.db.unchecked_transaction()?;
    tx.execute(
        "UPDATE group_avatars SET clock=? WHERE group_id=?",
        params![9_007_199_254_740_991i64, g],
    )?;
    let (poisoned, _) = editor.group_batch(
        &g,
        owner.account.id,
        owner.group_summary(editor.account.id, &hello)?,
    )?;
    tx.rollback()?;
    assert!(
        owner
            .apply_group_batch(&g, editor.account.id, poisoned)
            .is_err()
    );
    assert_eq!(owner.group_photo(&g)?, (None, 0));

    editor.send_group(&g, Uuid::new_v4(), "normal chat".into(), None, None)?;
    let mut legacy = serde_json::to_value(owner.group_summary(editor.account.id, &hello)?)?;
    legacy["Progress"].as_object_mut().unwrap().remove("avatar");
    let (batch, _) = editor.group_batch(&g, owner.account.id, serde_json::from_value(legacy)?)?;
    assert!(serde_json::to_value(&batch)?.get("avatar").is_none());
    owner.apply_group_batch(&g, editor.account.id, batch)?;
    assert_eq!(count(&owner, &g)?, 1);
    assert_eq!(owner.group_photo(&g)?, (None, 0));
    transfer(&editor, &owner, &g)?;
    assert_eq!(owner.group_photo(&g)?.0, photo(42)?);
    assert!(owner.group_summary(late.account.id, &hello).is_err());
    assert!(late.group_photo(&g).is_err());
    join(&mut owner, &mut late, &g)?;
    transfer(&owner, &editor, &g)?;
    assert_eq!(late.group_photo(&g)?, editor.group_photo(&g)?);

    // Concurrent replacement and removal, with a signed stale batch arriving last.
    editor.set_group_photo(&g, photo(80)?)?;
    let (delayed, _) = editor.group_batch(
        &g,
        owner.account.id,
        owner.group_summary(editor.account.id, &hello)?,
    )?;
    let mut tampered = serde_json::to_value(&delayed)?;
    tampered["avatar"]["data"]["photo"] = serde_json::json!(photo(99)?);
    assert!(
        owner
            .apply_group_batch(&g, editor.account.id, serde_json::from_value(tampered)?)
            .is_err()
    );
    late.set_group_photo(&g, None)?;
    transfer(&late, &owner, &g)?;
    owner.apply_group_batch(&g, editor.account.id, delayed)?;
    transfer(&owner, &editor, &g)?;
    assert_eq!(editor.group_photo(&g)?, (None, 0));
    drop(late);
    let late = Store::open(&path, None)?;
    assert_eq!(late.group_photo(&g)?, (None, 0));
    owner.remove_group(&g, late.account.id)?;
    assert!(owner.group_summary(late.account.id, &hello).is_err());
    transfer_signal(&mut owner, &late, &g)?;
    assert!(late.group_photo(&g).is_err());
    assert!(late.set_group_photo(&g, photo(88)?).is_err());
    owner.set_group_photo(&g, photo(99)?)?;
    transfer(&owner, &editor, &g)?;
    assert_eq!(editor.group_photo(&g)?.0, photo(99)?);
    Ok(())
}

#[test]
fn voice_transcript_requires_the_original_grants_even_when_history_replays() -> Result<()> {
    use crate::store::{Outgoing, transcripts};
    use serde_json::{from_value, json, to_value};

    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut reader = Store::open(&root.path().join("reader"), Some("Reader"))?;
    let mut late = Store::open(&root.path().join("late"), Some("Late"))?;
    pair(&owner, &reader)?;
    pair(&owner, &late)?;
    let (a, b, c) = (owner.account.id, reader.account.id, late.account.id);
    let g = owner.create_group(None, &[b, c])?;
    join(&mut owner, &mut reader, &g)?;
    owner.set_transcript_sharing(from_value(json!({"enabled":true,"revision":0}))?)?;
    // A millisecond of silent mono PCM with the canonical voice header.
    let mut wav =
        b"RIFFD\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80>\0\0\0}\0\0\x02\0\x10\0data \0\0\0"
            .to_vec();
    wav.resize(76, 0);
    let memo = from_value(
        json!({"kind":"voice","durationMs":1,"size":wav.len(),"jpeg":STANDARD.encode(wav)}),
    )?;
    owner.submit_content(
        &g,
        Uuid::new_v4(),
        Outgoing {
            voice_transcript_revision: Some(1),
            body: String::new(),
            image: Some(memo),
            reply_to: None,
            mentions: vec![],
        },
        Kind::Message,
    )?;
    let id: String = owner
        .db
        .query_row("SELECT id FROM group_messages", [], |r| r.get(0))?;
    // A new seat receives the old signed post. It must not get the later annotation.
    join(&mut owner, &mut late, &g)?;
    assert_eq!(count(&late, &g)?, 1);
    owner.publish_transcript(from_value(
        json!({"sender":a,"recipient":g,"id":id,"text":"fixture"}),
    )?)?;
    assert_eq!(owner.waiting_transcripts()?, HashSet::from([b]));
    assert!(owner.next_transcript(c)?.is_none());
    owner.park_transcripts(b)?;
    assert!(owner.waiting_transcripts()?.is_empty());
    owner.observe_media(b, Some(crate::store::peer_media::MediaSupport::local()))?;
    assert_eq!(owner.waiting_transcripts()?, HashSet::from([b]));
    let (generation, record) = owner.next_transcript(b)?.unwrap();
    let delayed = to_value(&record)?;
    assert!(late.receive_transcript(a, record).is_err());
    transfer(&owner, &reader, &g)?;
    let mut wrong = delayed.clone();
    wrong["original"] = json!(vec![0_u8; 32]);
    assert!(reader.receive_transcript(a, from_value(wrong)?).is_err());
    assert!(
        reader
            .receive_transcript(c, from_value(delayed.clone())?)
            .is_err()
    );
    owner.transcript_ack(c, generation)?;
    assert!(owner.next_transcript(b)?.is_some());
    reader.receive_transcript(a, from_value(delayed.clone())?)?;
    let cursor = reader.db.total_changes();
    reader.receive_transcript(a, from_value(delayed.clone())?)?;
    assert_eq!(reader.db.total_changes(), cursor);
    assert_eq!(
        transcripts::lookup(&reader.db, &a.to_string(), &id, &g)?,
        Some(Some("fixture".into()))
    );
    // Lose the ACK, remove the reader, then invite the same account again.
    owner.remove_group(&g, b)?;
    assert!(
        !owner
            .db
            .query_row("SELECT EXISTS(SELECT 1 FROM transcript_outbox)", [], |r| {
                r.get::<_, bool>(0)
            },)?
    );
    transfer_signal(&mut owner, &reader, &g)?;
    owner.add_group(&g, &[b])?;
    join(&mut owner, &mut reader, &g)?;
    assert!(owner.waiting_transcripts()?.is_empty());
    assert!(owner.next_transcript(b)?.is_none());
    assert!(reader.receive_transcript(a, from_value(delayed)?).is_err());
    assert!(transcripts::lookup(&reader.db, &a.to_string(), &id, &g)?.is_none());
    Ok(())
}

#[test]
fn prior_invite_needs_attachment_support_only_after_the_first_file() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    pair(&owner, &peer)?;
    for with_file in [false, true] {
        let g = owner.create_group(None, &[peer.account.id])?;
        transfer_signal(&mut owner, &peer, &g)?;
        peer.respond_group(&g, true)?;
        if with_file {
            let file = serde_json::from_str(
                r#"{"kind":"file","name":"file.txt","size":3,"jpeg":"YWJj"}"#,
            )?;
            owner.send_group(&g, Uuid::new_v4(), "", None, Some(file))?;
        }
        let mut reply = peer
            .group_jobs()?
            .into_iter()
            .find(|j| j.hello.group == g && j.hello.is_signal())
            .unwrap()
            .hello;
        reply.attachments = false;
        assert_eq!(
            owner.group_summary(peer.account.id, &reply).is_ok(),
            !with_file
        );
        if with_file {
            transfer_signal(&mut peer, &owner, &g)?;
            transfer(&owner, &peer, &g)?;
            assert_eq!(count(&peer, &g)?, 1);
        }
    }
    Ok(())
}

#[test]
fn group_read_time_is_the_last_actual_read_even_when_receipts_arrive_out_of_order() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut early = Store::open(&root.path().join("early"), Some("Early"))?;
    let mut late = Store::open(&root.path().join("late"), Some("Late"))?;
    pair(&owner, &early)?;
    pair(&owner, &late)?;
    let g = owner.create_group(None, &[early.account.id, late.account.id])?;
    join(&mut owner, &mut early, &g)?;
    join(&mut owner, &mut late, &g)?;
    owner.send_group(&g, Uuid::new_v4(), "Hello", None, None)?;
    transfer(&owner, &early, &g)?;
    transfer(&owner, &late, &g)?;
    let id: String = owner
        .db
        .query_row("SELECT id FROM group_messages", [], |r| r.get(0))?;
    let target = MessageRef {
        sender: owner.account.id,
        id: id.parse()?,
    };
    let at = now();
    let mark = |s: &mut Store, time| {
        s.group_receipts(
            &g,
            &[target.id],
            true,
            [(target.id, time)].into(),
            Default::default(),
        )
    };
    mark(&mut early, at - 1000)?;
    mark(&mut late, at)?;
    mark(&mut early, i64::MAX)?;
    late.transfer_typing(&g, &mut owner)?;
    assert!(owner.group_source(&g, target)?.get("readAt").is_none());
    early.transfer_typing(&g, &mut owner)?;
    let shown = owner.group_source(&g, target)?;
    assert_eq!(shown["status"], "read");
    assert_eq!(shown["readAt"], at);
    assert!(early.group_source(&g, target)?.get("readAt").is_none());
    // A mixed-version group cannot establish a last read time.
    owner.db.execute(
        "UPDATE group_receipts SET read_at=NULL WHERE peer=?",
        [early.account.id.to_string()],
    )?;
    let mixed = owner.group_source(&g, target)?;
    assert_eq!(mixed["status"], "read");
    assert!(mixed.get("readAt").is_none());
    Ok(())
}

#[test]
fn group_typing_ends_only_for_the_new_messages_author() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    let mut reader = Store::open(&root.path().join("reader"), Some("Reader"))?;
    pair(&owner, &author)?;
    pair(&owner, &reader)?;
    let g = owner.create_group(None, &[author.account.id, reader.account.id])?;
    join(&mut owner, &mut author, &g)?;
    join(&mut owner, &mut reader, &g)?;
    transfer(&owner, &author, &g)?;
    author.transfer_typing(&g, &mut reader)?;
    owner.transfer_typing(&g, &mut reader)?;
    let typing = reader.group_typers()?;
    let members = &typing.members[&g];
    assert_eq!(members.len(), 2);
    assert!((1..=6000).contains(&members[&author.account.id.to_string()]));
    assert!((1..=6000).contains(&members[&owner.account.id.to_string()]));
    assert_eq!(typing.remaining[&g], *members.values().max().unwrap());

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
        group: g.clone(),
        signal: None,
    };
    // The owner's batch relays the author's message while the owner is typing.
    author.send_group(&g, Uuid::new_v4(), "Hello", None, None)?;
    transfer(&author, &owner, &g)?;
    for remaining in [true, false] {
        if !remaining {
            owner.send_group(&g, Uuid::new_v4(), "Hi", None, None)?;
        }
        let (batch, _) = owner.group_batch(
            &g,
            reader.account.id,
            reader.group_summary(owner.account.id, &hello)?,
        )?;
        reader.receive_group(&g, owner.account.id, batch)?;
        let typing = reader.group_typers()?;
        assert_eq!(typing.remaining.contains_key(&g), remaining);
        if remaining {
            let members = &typing.members[&g];
            assert_eq!(members.len(), 1);
            assert_eq!(members[&owner.account.id.to_string()], typing.remaining[&g]);
        } else {
            assert!(typing.members.is_empty());
        }
    }
    Ok(())
}

#[test]
fn deleted_payloads_stay_gone_on_replay_and_offline_forwarding() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    let mut reader = Store::open(&root.path().join("reader"), Some("Reader"))?;
    pair(&owner, &author)?;
    pair(&owner, &reader)?;
    let g = owner.create_group(None, &[author.account.id, reader.account.id])?;
    join(&mut owner, &mut author, &g)?;
    join(&mut owner, &mut reader, &g)?;
    transfer(&owner, &author, &g)?;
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
        group: g.clone(),
        signal: None,
    };
    let submission = Uuid::new_v4();
    author.send_group(&g, submission, "private caption", None, None)?;
    let (original, _) = author.group_batch(
        &g,
        owner.account.id,
        owner.group_summary(author.account.id, &hello)?,
    )?;
    let target = MessageRef {
        sender: author.account.id,
        id: original.posts[0].data.id,
    };
    owner.receive_group(&g, author.account.id, original.clone())?;
    owner.group_delete(&g, target, false)?;
    assert_eq!(count(&owner, &g)?, 0);
    assert_eq!(count(&author, &g)?, 1);
    // The moderator saw the original but never saw the pending edit.
    author.group_edit(&g, target.id, "private edit", 0)?;
    owner.group_delete(&g, target, true)?;
    author.group_delete(&g, target, true)?;
    author.group_delete(&g, target, true)?;
    assert!(
        author
            .send_group(&g, submission, "private caption", None, None)
            .is_err()
    );
    transfer(&author, &owner, &g)?;
    transfer(&owner, &author, &g)?;
    owner.receive_group(&g, author.account.id, original)?;
    author.send_group(&g, Uuid::new_v4(), "new private text", None, None)?;
    let id = author
        .db
        .query_row("SELECT id FROM group_messages", [], |r| {
            r.get::<_, String>(0)
        })?
        .parse()?;
    author.group_delete(
        &g,
        MessageRef {
            sender: author.account.id,
            id,
        },
        true,
    )?;
    author.send_group(&g, Uuid::new_v4(), "after", None, None)?;
    transfer(&author, &owner, &g)?;
    let (page, _) = owner.group_batch(
        &g,
        reader.account.id,
        reader.group_summary(owner.account.id, &hello)?,
    )?;
    let wire = serde_json::to_string(&page)?;
    assert!(!wire.contains("private"));
    let mut forged = page.clone();
    let stub = forged
        .posts
        .iter_mut()
        .find(|p| matches!(p.data.kind, Kind::Redacted { legacy: true, .. }))
        .unwrap();
    stub.data.operation = Uuid::new_v4();
    assert!(reader.receive_group(&g, owner.account.id, forged).is_err());
    assert_eq!(count(&reader, &g)?, 0);
    reader.receive_group(&g, owner.account.id, page)?;
    assert_eq!(count(&reader, &g)?, 1);
    for s in [&owner, &author, &reader] {
        assert_eq!(
            s.db.query_row(
                "SELECT COUNT(*) FROM group_posts WHERE instr(CAST(wire AS TEXT),'private')>0",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        assert_eq!(
            s.db.query_row("SELECT body FROM group_messages", [], |r| r
                .get::<_, String>(0))?,
            "after"
        );
    }
    assert!(reader.group_delete(&g, target, true).is_err());
    assert!(
        reader
            .submit_post(
                &g,
                Uuid::new_v4(),
                "",
                None,
                None,
                Kind::Delete {
                    target,
                    legacy: vec![]
                }
            )
            .is_err()
    );
    Ok(())
}

#[test]
fn moderator_delete_covers_late_edits_and_rejects_post_revocation_commands() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    pair(&owner, &author)?;
    let g = owner.create_group(None, &[author.account.id])?;
    join(&mut owner, &mut author, &g)?;
    author.send_group(&g, Uuid::new_v4(), "original", None, None)?;
    transfer(&author, &owner, &g)?;
    let target = MessageRef {
        sender: author.account.id,
        id: author
            .db
            .query_row("SELECT id FROM group_messages", [], |r| {
                r.get::<_, String>(0)
            })?
            .parse()?,
    };
    author.group_edit(&g, target.id, "racing edit", 0)?;
    // Recreate the upgrade from an archive that predates the payload index.
    author
        .db
        .execute_batch("DROP TABLE group_payloads; DROP TABLE group_payload_migration;")?;
    author.db.execute_batch(SCHEMA)?;
    owner.group_delete(&g, target, true)?;
    transfer(&owner, &author, &g)?;
    transfer(&author, &owner, &g)?;
    for store in [&author, &owner] {
        assert_eq!(count(store, &g)?, 0);
        assert!(!store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_posts
             WHERE instr(CAST(wire AS TEXT),'racing edit')>0)",
            [],
            |r| r.get::<_, bool>(0)
        )?);
    }
    author.send_group(&g, Uuid::new_v4(), "keep", None, None)?;
    transfer(&author, &owner, &g)?;
    let id = author
        .db
        .query_row("SELECT id FROM group_messages", [], |r| {
            r.get::<_, String>(0)
        })?
        .parse()?;
    let other = owner.create_group(Some("different"), &[])?;
    author.group_delete(&g, MessageRef { id, ..target }, true)?;
    let proof = deletion::proofs(&author.db, &g, MessageRef { id, ..target })?
        .unwrap()
        .remove(0);
    assert!(owner.accept_delete(&other, &proof).is_err());
    owner.remove_group(&g, author.account.id)?;
    assert!(owner.accept_delete(&g, &proof).is_err());
    assert_eq!(count(&owner, &g)?, 1);
    Ok(())
}

#[tokio::test]
async fn album_caption_reactions_keep_signed_group_history_compatible() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let g = a.create_group(None, &[b.account.id])?;
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&root.path().join("a"), None)?);
    let member = b.test_device()?;
    join(&mut a, &mut b, &g)?;
    let submission: Uuid = "bd0a888c-1cbe-8a20-9fe2-68c9d531af40".parse()?;
    let upload = from_value(json!({"width":160,"height":160,"jpeg":photo(1)?}))?;
    a.send_group(&g, submission, "Caption", None, Some(upload))?;
    transfer(&a, &b, &g)?;
    let target = MessageRef {
        sender: a.account.id,
        id: a
            .db
            .query_row("SELECT id FROM group_messages", [], |r| {
                r.get::<_, String>(0)
            })?
            .parse()?,
    };
    let react = json!({"action":"reaction","group":g,"sender":target.sender,"id":target.id,"target":"caption","emoji":"🔥"});
    // This Shared has no capability probe, like an unreachable member.
    assert!(
        db.group_action(phone.clone(), from_value(react.clone())?)
            .await
            .is_err()
    );
    assert!(!a.group_has_caption_reactions(&g)?);
    b.group_reaction(&g, target, Some("🔥".into()), Target::Caption)?;
    b.group_reaction(&g, target, Some("👍".into()), Target::Message)?;
    let mut old = a.group_summary(
        b.account.id,
        &Hello {
            group: g.clone(),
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
        },
    )?;
    if let Summary::Progress {
        caption_reactions, ..
    } = &mut old
    {
        *caption_reactions = false;
    }
    assert!(b.group_batch(&g, a.account.id, old).is_err());
    transfer(&b, &a, &g)?;
    assert_eq!(a.sync_device(&phone, 0)?.reaction_alerts.len(), 2);
    // The first signed reaction establishes support for the chat; no new
    // network handshake is required to react while the author is offline.
    db.group_action(phone.clone(), from_value(react)?).await?;
    let item = a.group_source(&g, target)?;
    assert_eq!(item["captionReactions"]["others"], json!(["🔥"]));
    assert_eq!(item["captionReactions"]["mine"], "🔥");
    assert_eq!(item["reactions"]["others"], json!(["👍"]));
    b.group_reaction(&g, target, None, Target::Message)?;
    transfer(&b, &a, &g)?;
    let item = a.group_source(&g, target)?;
    assert!(item.get("reactions").is_none());
    assert_eq!(item["captionReactions"]["others"], json!(["🔥"]));
    assert_eq!(a.sync_device(&phone, 0)?.reaction_alerts.len(), 1);
    transfer(&a, &b, &g)?;
    assert_eq!(b.sync_device(&member, 0)?.reaction_alerts.len(), 0);
    a.group_delete(&g, target, true)?;
    transfer(&a, &b, &g)?;
    assert!(b.group_source(&g, target).is_err());
    assert!(a.sync_device(&phone, 0)?.reaction_alerts.is_empty());
    Ok(())
}

#[tokio::test]
async fn large_video_requires_support_for_pending_invites_and_history_replay() -> Result<()> {
    use crate::store::large_files::{CHUNK_BYTES, put};
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("a");
    let mut a = Store::open(&path, Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (me, peer) = (a.account.id, b.account.id);
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&path, None)?);
    let g = a.create_group(None, &[peer])?;
    transfer_signal(&mut a, &b, &g)?;
    b.respond_group(&g, true)?;

    // The invitation is already in flight. Publish the first large movie
    // while the group still contains only the owner. Reuse one padding page.
    let id = Uuid::new_v4();
    let size = 65 * CHUNK_BYTES;
    let clip = include_bytes!("../tests/fixtures/clip.mp4");
    let mut page = vec![0; CHUNK_BYTES as usize];
    page[..clip.len()].copy_from_slice(clip);
    page[clip.len() + 4..clip.len() + 8].copy_from_slice(b"free");
    for offset in (0..size).step_by(page.len()) {
        put(&a.db, id, size, offset, &page)?;
        if offset == 0 {
            page.fill(0);
        }
    }
    db.group_action(
        phone.clone(),
        from_value(json!({
            "action":"send", "group":g, "submissionId":id, "body":"",
            "image":{"kind":"video","width":32,"height":24,"size":size,"uploadId":id}
        }))?,
    )
    .await?;
    assert!(a.group_has_large_video(&g)?);
    let mut hello = b
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.group == g && job.hello.is_signal())
        .unwrap()
        .hello;
    hello.large_video = false;
    assert!(a.group_summary(peer, &hello).is_err());
    transfer_signal(&mut b, &a, &g)?;
    hello.signal = None;
    let mut old = b.group_summary(me, &hello)?;
    if let Summary::Progress { large_video, .. } = &mut old {
        *large_video = false;
    }
    assert!(a.group_batch(&g, peer, old).is_err());
    // A disconnected member cannot silently fall back to the smaller format.
    assert!(
        db.probe_extended_media(phone, None, Some(g), false, true)
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn extended_media_history_requires_support_even_for_late_joins() -> Result<()> {
    check_photo_history(false).await?;
    check_photo_history(true).await
}

async fn check_photo_history(paired: bool) -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("a");
    let mut a = Store::open(&path, Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (me, peer) = (a.account.id, b.account.id);
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&path, None)?); // No capability probe.
    let g = a.create_group(None, &[peer])?;
    transfer_signal(&mut a, &b, &g)?;
    b.respond_group(&g, true)?;
    let image = if paired {
        let clip = include_bytes!("../tests/fixtures/clip.mp4");
        let jpeg = images::motion_fixture(clip);
        json!({"width":32,"height":24,"size":jpeg.len(),"motionSize":clip.len(),"jpeg":STANDARD.encode(jpeg)})
    } else {
        let png = crate::store::activity::test_png(2560, 32)?;
        json!({"width":2560,"height":32,"size":STANDARD.decode(&png)?.len(),"jpeg":png})
    };
    let send = || {
        from_value(json!({
            "action":"send", "group":g, "submissionId":Uuid::new_v4(), "body":"A photo",
            "image":image
        }))
    };
    db.group_action(phone.clone(), send()?).await?;
    assert!(a.group_has_extended_media(&g)?);
    let mut hello = b
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.group == g && job.hello.is_signal())
        .unwrap()
        .hello;
    hello.extended_media = paired;
    hello.paired_media = false;
    assert!(a.group_summary(peer, &hello).is_err());
    transfer_signal(&mut b, &a, &g)?;
    hello.signal = None;
    let mut old = b.group_summary(me, &hello)?;
    if let Summary::Progress {
        extended_media,
        paired_media,
        ..
    } = &mut old
    {
        *extended_media = paired;
        *paired_media = false;
    }
    assert!(a.group_batch(&g, peer, old).is_err());
    transfer(&a, &b, &g)?;
    assert!(b.group_has_extended_media(&g)?);
    assert_eq!(b.group_has_paired_media(&g)?, paired);
    // A member can go offline with or without a recent capability snapshot.
    // Group admission and actual delivery still enforce the format.
    db.probe_extended_media(phone.clone(), None, Some(g.clone()), paired, false)
        .await?;
    db.group_action(phone.clone(), send()?).await?;
    a.observe_media(peer, None)?;
    db.probe_extended_media(phone.clone(), None, Some(g.clone()), paired, false)
        .await?;
    db.group_action(phone, send()?).await?;
    assert_eq!(count(&a, &g)?, 3);
    Ok(())
}

#[tokio::test]
async fn png_history_requires_support_for_posts_forwards_and_late_joins() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("a");
    let mut a = Store::open(&path, Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (me, peer) = (a.account.id, b.account.id);
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&path, None)?); // No capability probe.
    let g = a.create_group(None, &[peer])?;
    join(&mut a, &mut b, &g)?;
    let png = crate::store::activity::test_png(160, 160)?;
    for bytes in [photo(3)?.unwrap(), png.clone()] {
        let upload = json!({"width":160,"height":160,"jpeg":bytes});
        let saved = a.submit_message(
            me,
            Uuid::new_v4(),
            "".into(),
            None,
            Some(from_value(upload.clone())?),
        )?;
        let hash = digest(&STANDARD.decode(&bytes)?)
            .map(|v| format!("{v:02x}"))
            .concat();
        let reference = json!({"width":160,"height":160,"sha256":hash});
        let send = |image, operation| {
            from_value(
                json!({"action":"send","group":g,"submissionId":operation,"body":"","image":image}),
            )
        };
        let forward = |recipient: &str, hide: bool| {
            from_value(json!({
                "source":me,"message":{"sender":me,"id":saved.id},"recipient":recipient,
                "expectedEditedAt":0,"hideSender":hide,"hideCaption":false,"id":Uuid::new_v4()
            }))
        };
        if bytes != png {
            db.group_action(phone.clone(), send(reference, Uuid::new_v4())?)
                .await?;
            db.forward(phone.clone(), forward(&g, true)?).await?;
            continue;
        }
        for image in [upload.clone(), reference] {
            // Legacy progress with no advertised capabilities.
            a.observe_media(peer, None)?;
            let operation = Uuid::new_v4();
            let request = send(image, operation)?;
            let reply = db.group_action(phone.clone(), request).await?;
            let id = from_value(reply["message"]["id"].clone())?;
            let target = MessageRef { sender: me, id };
            let jpeg = a.group_image(&g, target)?;
            assert!(jpeg.starts_with("/9j/"));
            transfer(&a, &b, &g)?;
            assert_eq!(b.group_image(&g, target)?, jpeg);
            // The transfer learned PNG support. Retrying the original
            // bytes still returns the already signed JPEG and stable ID.
            let retry = db
                .group_action(phone.clone(), send(upload.clone(), operation)?)
                .await?;
            assert_eq!(retry["message"]["id"], reply["message"]["id"]);
        }
        a.observe_media(peer, None)?;
        db.forward(phone.clone(), forward(&g, true)?).await?;
        db.forward(phone.clone(), forward(&g, false)?).await?;
        assert_eq!(count(&a, &g)?, 6);
        assert!(!a.group_has_png_photos(&g)?);

        // An invitation made before the first PNG cannot bypass admission.
        let late = a.create_group(None, &[peer])?;
        transfer_signal(&mut a, &b, &late)?;
        b.respond_group(&late, true)?;
        db.forward(phone.clone(), forward(&late, true)?).await?;
        let mut hello = b
            .group_jobs()?
            .into_iter()
            .find(|job| job.hello.group == late && job.hello.is_signal())
            .unwrap()
            .hello;
        hello.png_photos = false;
        assert!(a.group_summary(peer, &hello).is_err());
        transfer_signal(&mut b, &a, &late)?;
        hello.signal = None;
        let mut old = b.group_summary(me, &hello)?;
        if let Summary::Progress { png_photos, .. } = &mut old {
            *png_photos = false;
        }
        assert!(a.group_batch(&late, peer, old).is_err());
        transfer(&a, &b, &late)?;
        let id: String = b.db.query_row(
            "SELECT id FROM group_messages WHERE group_id=?",
            [&late],
            |r| r.get(0),
        )?;
        assert_eq!(
            b.group_image(
                &late,
                MessageRef {
                    sender: me,
                    id: id.parse()?
                }
            )?,
            png
        );
        assert!(b.group_has_png_photos(&late)?);
    }
    Ok(())
}

// A peer can have queued a valid envelope before the receiver restarts.
// Exercise storage independently of capability probes, including an already
// signed group batch, under an isolated launcher's rollback floor.
#[tokio::test]
async fn probation_guards_new_media_without_hiding_history() -> Result<()> {
    use serde_json::{from_value, json};
    use std::{env, fs};

    let clip = include_bytes!("../tests/fixtures/clip.mp4");
    let bytes = images::motion_fixture(clip);
    let upload = || {
        from_value(json!({"width":32,"height":24,"size":bytes.len(),
        "motionSize":clip.len(),"jpeg":STANDARD.encode(&bytes)}))
    };
    const CASE: &str = "PEPPER_TEST_MEDIA_TRIAL";
    let Some(g) = env::var(CASE).ok() else {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let mut a = Store::open(&root.join("a"), Some("A"))?;
        let mut b = Store::open(&root.join("b"), Some("B"))?;
        pair(&a, &b)?;
        let peer = b.account.id;
        let g = a.create_group(None, &[peer])?;
        join(&mut a, &mut b, &g)?;
        a.submit_message(peer, Uuid::new_v4(), String::new(), None, Some(upload()?))?;
        a.send_group(&g, Uuid::new_v4(), "", None, Some(upload()?))?;
        let hello = a
            .group_jobs()?
            .into_iter()
            .find(|j| !j.hello.is_signal())
            .unwrap()
            .hello;
        let summary = b.group_summary(a.account.id, &hello)?;
        let (batch, _) = a.group_batch(&g, peer, summary)?;
        fs::write(root.join("batch"), serde_json::to_vec(&batch)?)?;
        drop((a, b));
        fs::write(
            root.join("status.json"),
            r#"{"current":"0.71.0","phase":"checking","automatic":true,"hour":1}"#,
        )?;
        for current in ["0.68.1", "0.69.0", "0.70.0", "0.71.0"] {
            fs::write(
                root.join("journal.json"),
                json!({"status":{"current":current,"phase":"restarting"},"trial":"0.72.0"})
                    .to_string(),
            )?;
            let status = std::process::Command::new(env::current_exe()?)
                .arg("probation_guards_new_media_without_hiding_history")
                .env(CASE, &g)
                .env("PEPPER_UPDATE_STATUS", root.join("status.json"))
                .status()?;
            ensure!(status.success(), "media rollback floor {current}");
        }
        return Ok(());
    };
    let path = std::path::PathBuf::from(env::var("PEPPER_UPDATE_STATUS")?);
    let root = path.parent().unwrap();
    let journal: serde_json::Value = serde_json::from_slice(&fs::read(root.join("journal.json"))?)?;
    let current = journal["status"]["current"].as_str().unwrap();
    let paired = current == "0.71.0";
    let extended = current != "0.68.1";
    let mut a = Store::open(&root.join("a"), None)?;
    let mut b = Store::open(&root.join("b"), None)?;
    let (me, peer) = (a.account.id, b.account.id);
    let wire = a.pending(peer)?.unwrap();
    let target = MessageRef {
        sender: me,
        id: a.sync(0)?.messages[0].id,
    };
    assert_eq!(a.device_image(None, target, true)?, STANDARD.encode(&bytes));
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&root.join("a"), None)?);
    let forward = from_value(
        json!({"source":peer,"message":target,"recipient":me,"id":Uuid::new_v4(),
        "expectedEditedAt":0,"hideSender":true,"hideCaption":false,"paired":true}),
    )?;
    assert_eq!(db.forward(phone, forward).await.is_ok(), paired);
    assert_eq!(
        a.submit_message(me, Uuid::new_v4(), String::new(), None, Some(upload()?))
            .is_ok(),
        paired
    );
    assert_eq!(
        a.send_group(&g, Uuid::new_v4(), "", None, Some(upload()?))
            .is_ok(),
        paired
    );
    assert_eq!(b.receive(me, &wire).is_ok(), paired);
    let batch = serde_json::from_slice(&fs::read(root.join("batch"))?)?;
    assert_eq!(b.apply_group_batch(&g, me, batch).is_ok(), paired);
    assert_eq!(count(&b, &g)?, i64::from(paired));
    let data = photo(3)?.unwrap();
    let mut plain =
        json!({"width":160,"height":160,"jpeg":data,"size":STANDARD.decode(&data)?.len()});
    assert_eq!(
        b.submit_message(
            peer,
            Uuid::new_v4(),
            String::new(),
            None,
            Some(from_value(plain.clone())?)
        )
        .is_ok(),
        extended
    );
    plain.as_object_mut().unwrap().remove("size");
    b.submit_message(
        peer,
        Uuid::new_v4(),
        String::new(),
        None,
        Some(from_value(plain)?),
    )?;
    Ok(())
}

#[test]
fn album_pushes_keep_original_ids_and_send_encrypted_thumbnails() -> Result<()> {
    let root = tempfile::tempdir()?;
    // Maximum-length sender and group names leave less room for the JPEG.
    let author = "Alice".repeat(20);
    let title = "Weekend 📷".repeat(8) + "2026";
    let mut a = Store::open(&root.path().join("a"), Some(&author))?;
    let mut b = Store::open(&root.path().join("b"), Some("Bob"))?;
    pair(&a, &b)?;
    let (sender, peer) = (a.account.id, b.account.id);
    let g = a.create_group(Some(&title), &[peer])?;
    join(&mut a, &mut b, &g)?;
    push::tests::subscribe_photos(&mut b)?;
    let mut jpeg = Vec::new();
    let pixels: Vec<u8> = (0u32..384 * 512 * 3)
        .map(|i| (i.wrapping_mul(2654435761) >> 24) as u8)
        .collect();
    jpeg_encoder::Encoder::new(&mut jpeg, 68).encode(
        &pixels,
        384,
        512,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let photo = || {
        serde_json::from_value(serde_json::json!({
            "width":384, "height":512, "jpeg":STANDARD.encode(&jpeg)
        }))
    };
    let parts = [
        "bd0a888c-1cbe-8a20-9fe2-68c9d531af40",
        "bd0a888c-1cbe-8a21-9fe2-68c9d531af40",
    ];
    for (index, part) in parts.iter().enumerate() {
        let caption = if index == 0 { "Photo" } else { "" };
        let sent = a.submit_message(peer, part.parse()?, caption.into(), None, Some(photo()?))?;
        b.receive(sender, &a.pending(peer)?.unwrap())?;
        a.delivered(sent.id)?;
        a.send_group(&g, part.parse()?, caption, None, Some(photo()?))?;
    }
    transfer(&a, &b, &g)?;
    let direct = b.sync(0)?.messages;
    assert_eq!(direct.len(), 2);
    for group in [None, Some(g.as_str())] {
        for (index, dm) in direct.iter().enumerate() {
            let payload = push::tests::take_photo(&b.db)?;
            assert_eq!(payload["groupId"].as_str(), group);
            assert_eq!(payload["sender"], author);
            assert_eq!(payload["groupName"].as_str(), group.map(|_| title.as_str()));
            assert_eq!(payload["body"], "Photo");
            let msg = &payload["message"];
            let photo = &msg["photo"];
            assert_eq!(photo["width"], 384);
            assert_eq!(photo["height"], 512);
            assert_eq!(photo["captioned"].as_bool().unwrap_or_default(), index == 0);
            let id = if group.is_some() {
                b.db.query_row("SELECT id FROM group_messages WHERE group_id=? ORDER BY cursor LIMIT 1 OFFSET ?", params![g,crate::sql_numbers::SqlUnsigned(index)], |r| r.get::<_, String>(0))?
            } else {
                dm.id.to_string()
            };
            assert_eq!(msg["id"], id);
            assert!(id.contains(&format!("-8a2{index}-")));
        }
    }
    Ok(())
}

#[test]
fn photo_sets_survive_direct_and_group_delivery_without_aliasing() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (sender, peer) = (a.account.id, b.account.id);
    let g = a.create_group(None, &[peer])?;
    join(&mut a, &mut b, &g)?;
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[120; 12],
        2,
        2,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let photo = || {
        serde_json::from_value(serde_json::json!({
            "width": 2, "height": 2, "jpeg": STANDARD.encode(&jpeg)
        }))
    };
    let parts: [Uuid; 2] = [
        "bd0a888c-1cbe-8a20-9fe2-68c9d531af40".parse()?,
        "bd0a888c-1cbe-8a21-9fe2-68c9d531af40".parse()?,
    ];
    // Reuse the same submission IDs in a different conversation. Each
    // recipient must get a coherent set, with independent message IDs.
    for part in parts {
        let sent = a.submit_message(peer, part, String::new(), None, Some(photo()?))?;
        let wire = a.pending(peer)?.unwrap();
        assert_eq!(b.receive(sender, &wire)?, sent.id);
        a.delivered(sent.id)?;
        a.send_group(&g, part, "", None, Some(photo()?))?;
    }
    transfer(&a, &b, &g)?;
    let direct = b.sync(0)?.messages;
    assert_eq!(direct.len(), 2);
    // Two direct and two group messages retain the same photo once per account.
    for store in [&a, &b] {
        assert_eq!(
            store
                .db
                .query_row("SELECT sum(length(bytes)) FROM media_blobs", [], |r| {
                    crate::sql_numbers::get_unsigned::<usize>(r, 0)
                })?,
            jpeg.len()
        );
    }
    assert!(direct.iter().all(|m| m.submission_id.is_none()));
    let grouped =
        b.db.prepare("SELECT id FROM group_messages ORDER BY cursor")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|row| Ok(row?.parse::<Uuid>()?))
            .collect::<Result<Vec<_>>>()?;
    assert_eq!(grouped.len(), 2);
    for [first, second] in [[direct[0].id, direct[1].id], [grouped[0], grouped[1]]] {
        assert_ne!(first, parts[0]);
        assert_eq!(first.get_variant(), uuid::Variant::RFC4122);
        assert_eq!(&first.as_bytes()[6..8], &[0x8a, 0x20]);
        let mut expected = first.into_bytes();
        expected[7] = 0x21;
        assert_eq!(second.into_bytes(), expected);
    }
    assert_ne!(direct[0].id, grouped[0]);

    // A second device may have edited the caption before the first retries.
    a.edit_message(serde_json::from_value(serde_json::json!({
        "id": direct[0].id, "body": "Updated", "expectedEditedAt": 0
    }))?)?;
    let retried = a.submit_message(peer, parts[0], String::new(), None, Some(photo()?))?;
    assert_eq!(retried.id, direct[0].id);
    assert_eq!(retried.body, "Updated");
    a.group_edit(&g, grouped[0], "Updated", 0)?;
    a.send_group(&g, parts[0], "", None, Some(photo()?))?;
    assert_eq!(count(&a, &g)?, 2);

    let target = MessageRef {
        sender,
        id: grouped[0],
    };
    a.group_delete(&g, target, true)?;
    transfer(&a, &b, &g)?;
    assert!(
        a.send_group(&g, parts[0], "", None, Some(photo()?))
            .is_err()
    );
    assert!(b.group_image(&g, target).is_err());
    assert_eq!(count(&b, &g)?, 1);
    assert_eq!(b.sync(0)?.messages.len(), 2);
    Ok(())
}

#[test]
fn group_media_migration_preserves_hidden_replay_and_collects_last_copy() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (sender, peer) = (a.account.id, b.account.id);
    let g = a.create_group(None, &[peer])?;
    join(&mut a, &mut b, &g)?;
    for caption in ["first", "second"] {
        let file =
            serde_json::from_str(r#"{"kind":"file","name":"file.txt","size":3,"jpeg":"YWJj"}"#)?;
        a.send_group(&g, Uuid::new_v4(), caption, None, Some(file))?;
    }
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
        group: g.clone(),
        signal: None,
    };
    let original = a
        .group_batch(&g, peer, b.group_summary(sender, &hello)?)?
        .0
        .posts;
    let first = MessageRef {
        sender,
        id: original[0].data.id,
    };
    let second = MessageRef {
        sender,
        id: original[1].data.id,
    };
    a.group_delete(&g, first, false)?;

    // Recreate the old inline format including a post hidden on this account.
    let tx = a.db.transaction()?;
    tx.execute("DELETE FROM group_media", [])?;
    for post in &original {
        tx.execute(
            "UPDATE group_posts SET wire=? WHERE group_id=? AND grant=? AND seq=?",
            params![
                serde_json::to_vec(post)?,
                g,
                post.data.grant.to_string(),
                post.data.sequence
            ],
        )?;
    }
    migrate_media(&tx)?;
    tx.commit()?;
    let migrated = a
        .group_batch(&g, peer, b.group_summary(sender, &hello)?)?
        .0
        .posts;
    assert_eq!(
        serde_json::to_vec(&original)?,
        serde_json::to_vec(&migrated)?
    );
    assert_eq!(a.group_image(&g, second)?, "YWJj");
    assert!(a.group_image(&g, first).is_err());
    a.group_delete(&g, second, true)?;
    // The hidden message must be replayable for B but no longer grants
    // reuse to A by hash, even though the archive still contains its bytes.
    assert!(crate::store::media::visible(&a.db, &digest(b"abc"))?.is_none());
    transfer(&a, &b, &g)?;
    assert_eq!(b.group_image(&g, first)?, "YWJj");
    assert!(b.group_image(&g, second).is_err());
    a.group_delete(&g, first, true)?;
    transfer(&a, &b, &g)?;
    for store in [&a, &b] {
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM media_blobs", [], |r| {
                    crate::sql_numbers::get_unsigned::<usize>(r, 0)
                })?,
            0
        );
    }
    Ok(())
}

#[test]
fn clips_survive_direct_repair_and_group_catchup() -> Result<()> {
    use serde_json::json;
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (author, reader) = (a.account.id, b.account.id);

    let encoded = images::test_clip();
    let media = |kind: &str| {
        serde_json::from_value::<images::Upload>(
            json!({"kind":kind,"width":32,"height":24,"jpeg":encoded}),
        )
    };

    let sent = a.submit_message(
        reader,
        Uuid::new_v4(),
        String::new(),
        None,
        Some(media("video")?),
    )?;
    let target = MessageRef {
        sender: author,
        id: sent.id,
    };
    let wire = a.pending(reader)?.unwrap();
    assert!(b.receive(author, &wire[..wire.len() - 1]).is_err());
    b.receive(author, &wire)?;
    assert_eq!(
        serde_json::to_value(b.sync(0)?)?["messages"][0]["image"],
        json!({"kind":"video","width":32,"height":24})
    );
    assert!(b.message_image(target)? == encoded);
    a.delivered(sent.id)?;
    let repair = a.repair_batch(reader, None)?;
    let bytes = serde_json::to_vec(&repair)?.len();
    assert!(bytes > encoded.len() && bytes <= crate::store::repair::MAX_RESPONSE);
    assert!(!b.apply_repair(author, repair)?);

    let g = a.create_group(None, &[reader])?;
    join(&mut a, &mut b, &g)?;
    a.send_group(&g, Uuid::new_v4(), "", None, Some(media("gif")?))?;
    a.send_group(&g, Uuid::new_v4(), "after", None, None)?;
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
        group: g.clone(),
        signal: None,
    };
    let (page, more) = a.group_batch(&g, reader, b.group_summary(author, &hello)?)?;
    assert!(more && page.posts.len() == 1);
    let target = MessageRef {
        sender: author,
        id: page.posts[0].data.id,
    };
    let serialized = serde_json::to_vec(&page)?;
    assert!(serialized.len() <= MAX_RESPONSE);
    b.receive_group(&g, author, serde_json::from_slice(&serialized)?)?;
    assert!(b.group_image(&g, target)? == encoded);
    transfer(&a, &b, &g)?;
    assert_eq!(count(&b, &g)?, 2);
    a.group_delete(&g, target, true)?;
    transfer(&a, &b, &g)?;
    for store in [&a, &b] {
        assert!(store.group_image(&g, target).is_err());
        assert!(
            store
                .db
                .query_row("SELECT max(length(wire)) FROM group_posts", [], |r| r
                    .get::<_, i64>(0))?
                < 4096
        );
        assert_eq!(count(store, &g)?, 1);
    }
    Ok(())
}

#[test]
fn consent_capacity_and_cancellation_survive_replays() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("owner");
    let mut a = Store::open(&data, Some("Creator"))?;
    let mut b = additional_account(&data, "Member")?;
    let id = b.account.id;
    assert!(a.create_group(None, &[]).is_err());
    assert!(a.create_group(Some("  "), &[]).is_err());
    let solo = a.create_group(Some(" Notes "), &[])?;
    assert_eq!(a.current(&solo)?.title.as_deref(), Some("Notes"));
    assert!(a.add_group(&solo, &[id]).is_err());
    pair(&a, &b)?;
    assert!(a.add_group(&solo, &[id, id]).is_err());
    let mut contacts = vec![id];
    for _ in 0..9 {
        let next = SecretKey::generate().public();
        a.peer(next, "Friend")?;
        contacts.push(next);
    }
    assert!(a.add_group(&solo, &contacts).is_err());
    a.add_group(&solo, &contacts[..9])?;
    assert!(a.add_group(&solo, &contacts[9..]).is_err());
    let stale = a
        .group_jobs()?
        .into_iter()
        .find(|j| j.peer == id)
        .unwrap()
        .hello;
    a.remove_group(&solo, id)?;
    transfer_signal(&mut a, &b, &solo)?;
    b.group_summary(a.account.id, &stale)?;
    assert!(b.respond_group(&solo, true).is_err());
    assert!(transfer(&a, &b, &solo).is_err());
    a.add_group(&solo, &[id])?;
    join(&mut a, &mut b, &solo)?;
    assert!(b.remove_group(&solo, a.account.id).is_err());
    assert!(b.add_group(&solo, &contacts[9..]).is_err());
    a.remove_group(&solo, id)?;
    assert!(transfer(&a, &b, &solo).is_err());
    transfer_signal(&mut a, &b, &solo)?;
    assert!(
        b.send_group(&solo, Uuid::new_v4(), "denied", None, None)
            .is_err()
    );
    Ok(())
}

#[test]
fn mutes_expire_locally_and_stale_edits_cannot_resurrect_removed_chats() -> Result<()> {
    use crate::store::mutes;
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let path = root.path().join("member");
    let mut a = Store::open(&root.path().join("owner"), Some("A"))?;
    let mut b = Store::open(&path, Some("B"))?;
    pair(&a, &b)?;
    let group = a.create_group(None, &[b.account.id])?;
    join(&mut a, &mut b, &group)?;
    let dm = a.account.id.to_string();
    let phone = b.test_device()?;
    let deadline = now() + 60_000;
    let edit = |seq: i64| {
        from_value(json!({"changes":[
            {"peer":dm,"seq":seq,"until":deadline},
            {"peer":group,"seq":seq+1,"until":-1}
        ]}))
    };
    b.update_mutes(&phone, edit(1)?)?;
    drop(b);
    let mut b = Store::open(&path, None)?;
    let laptop = b.test_device()?;
    let page = b.sync_device(&laptop, 0)?.mutes.unwrap();
    assert_eq!(page.peers[&dm], deadline);
    assert_eq!(page.peers[&group], -1);
    assert!(
        a.sync_device(&a.test_device()?, 0)?
            .mutes
            .unwrap()
            .peers
            .is_empty()
    );
    assert!(mutes::is_muted(&b.db, &dm, deadline - 1)?);
    assert!(!mutes::is_muted(&b.db, &dm, deadline)?);
    // An offline timer already expired must not clear a live indefinite mute.
    b.update_mutes(
        &laptop,
        from_value(json!({"changes":[
            {"peer":group,"seq":5,"until":1}
        ]}))?,
    )?;
    let device = b.devices()?[0].0.clone();
    let active = b.mute_snapshot(&device, deadline)?;
    assert_eq!(to_value(active.peers)?, json!({(group.clone()):-1}));
    a.remove_group(&group, b.account.id)?;
    transfer_signal(&mut a, &b, &group)?;
    let departed = b.sync_device(&phone, 0)?.mutes.unwrap();
    assert!(departed.scopes.is_empty() && !departed.peers.contains_key(&group));
    a.add_group(&group, &[b.account.id])?;
    join(&mut a, &mut b, &group)?;
    b.retire_peer(a.account.id)?;
    // Never submitted before departure. A seq alone cannot catch this.
    b.update_mutes(&phone, edit(3)?)?;
    let rejoined = b.sync_device(&phone, 0)?.mutes.unwrap();
    assert!(rejoined.peers.is_empty());
    assert_eq!(rejoined.ack, 4);
    let scope = &rejoined.scopes[&group];
    b.update_mutes(
        &laptop,
        from_value(json!({"changes":[
            {"peer":group,"seq":6,"until":-1,"scope":scope}
        ]}))?,
    )?;
    b.update_mutes(
        &phone,
        from_value(json!({"changes":[
            {"peer":group,"seq":5,"until":0}
        ]}))?,
    )?;
    assert_eq!(b.sync_device(&phone, 0)?.mutes.unwrap().peers[&group], -1);
    Ok(())
}

#[test]
fn account_pins_merge_offline_devices_and_forget_removed_chats() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let path = root.path().join("member");
    let mut a = Store::open(&root.path().join("owner"), Some("A"))?;
    let mut b = Store::open(&path, Some("B"))?;
    pair(&a, &b)?;
    let group = a.create_group(None, &[b.account.id])?;
    join(&mut a, &mut b, &group)?;
    let (dm, saved) = (a.account.id, b.account.id);
    let (phone, laptop) = (b.test_device()?, b.test_device()?);
    let pins =
        |s: &Store, token: &str| -> Result<_> { Ok(to_value(s.sync_device(token, 0)?.pins)?) };
    let initial = json!({"changes":[
        {"peer":dm,"seq":1,"pinned":true,"legacy":true},
        {"peer":group,"seq":2,"pinned":true,"legacy":true},
        {"peer":saved,"seq":3,"pinned":false}
    ]});
    b.update_pins(&phone, from_value(initial.clone())?)?;
    assert_eq!(pins(&b, &laptop)?, json!({"peers":[dm,group],"ack":0}));
    b.update_pins(
        &laptop,
        from_value(json!({"changes":[
            {"peer":saved,"seq":2,"pinned":true,"legacy":true},
            {"peer":group,"seq":3,"pinned":true,"legacy":true},
            {"peer":dm,"seq":5,"pinned":false}
        ]}))?,
    )?;
    drop(b);
    let mut b = Store::open(&path, None)?;
    b.update_pins(&phone, from_value(initial)?)?;
    assert_eq!(pins(&b, &phone)?, json!({"peers":[group],"ack":3}));
    let repin = json!({"changes":[
        {"peer":dm,"seq":4,"pinned":true},
        {"peer":group,"seq":5,"pinned":true},
        {"peer":saved,"seq":6,"pinned":true}
    ]});
    b.update_pins(&phone, from_value(repin.clone())?)?;
    assert_eq!(
        pins(&b, &laptop)?,
        json!({"peers":[group,dm,saved],"ack":5})
    );
    b.update_pins(
        &laptop,
        from_value(json!({"changes":[
            {"peer":saved,"seq":6,"pinned":false}
        ]}))?,
    )?;
    // A lost response must not replay the earlier explicit pin over a later unpin.
    b.update_pins(&phone, from_value(repin)?)?;
    assert_eq!(pins(&b, &phone)?, json!({"peers":[group,dm],"ack":6}));
    // Neither moving a removed pin nor targeting one may undo the other
    // device's unpin or silently reinterpret the missing anchor as the end.
    b.update_pins(
        &laptop,
        from_value(json!({"changes":[
            {"peer":saved,"seq":7,"pinned":true,"move":{"before":group}},
            {"peer":group,"seq":8,"pinned":true,"move":{"before":saved}}
        ]}))?,
    )?;
    assert_eq!(pins(&b, &laptop)?, json!({"peers":[group,dm],"ack":8}));
    b.leave_group(&group)?;
    b.retire_peer(dm)?;
    b.update_pins(
        &phone,
        from_value(json!({"changes":[
            {"peer":group,"seq":7,"pinned":true},
            {"peer":dm,"seq":8,"pinned":true},
            {"peer":"unknown","seq":9,"pinned":true},
            {"peer":saved,"seq":10,"pinned":true}
        ]}))?,
    )?;
    assert_eq!(pins(&b, &phone)?, json!({"peers":[saved],"ack":10}));
    assert_eq!(pins(&a, &a.test_device()?)?, json!({"peers":[],"ack":0}));
    Ok(())
}

#[test]
fn bounded_history_is_atomic_and_replay_safe() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("A"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    pair(&a, &b)?;
    let (author, reader) = (a.account.id, b.account.id);
    let g = a.create_group(None, &[reader])?;
    join(&mut a, &mut b, &g)?;
    let first = Uuid::new_v4();
    a.send_group(&g, first, "hello", None, None)?;
    for i in 1..=PAGE_SIZE {
        a.send_group(&g, Uuid::new_v4(), &i.to_string(), None, None)?;
    }
    a.send_group(&g, first, "hello", None, None)?;
    assert!(a.send_group(&g, first, "changed", None, None).is_err());
    let request = Hello {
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
        group: g.clone(),
        signal: None,
    };
    assert!(
        a.group_summary(SecretKey::generate().public(), &request)
            .is_err()
    );
    let mut fork = b.group_summary(author, &request)?;
    if let Summary::Progress { head, .. } = &mut fork {
        *head = [9; 32];
    }
    assert!(a.group_batch(&g, reader, fork).is_err());
    let (page, more) = a.group_batch(&g, reader, b.group_summary(author, &request)?)?;
    assert!(more);
    assert_eq!(page.posts.len(), PAGE_SIZE);
    let mut bad = page.clone();
    bad.posts[1].data.body = "forged".into();
    assert!(b.receive_group(&g, author, bad).is_err());
    let mut gap = page.clone();
    gap.posts.remove(0);
    assert!(b.receive_group(&g, author, gap).is_err());
    assert_eq!(count(&b, &g)?, 0);
    b.receive_group(&g, author, page.clone())?;
    b.receive_group(&g, author, page.clone())?;
    let mut fork = page;
    let mut post = fork.posts[0].data.clone();
    post.body = "different signed bytes".into();
    fork.posts[0] = Signed::new(&a.key, POST, post)?;
    assert!(b.receive_group(&g, author, fork).is_err());
    transfer(&a, &b, &g)?;
    assert_eq!(count(&b, &g)?, PAGE_SIZE as i64 + 1);
    b.leave_group(&g)?;
    transfer_signal(&mut b, &a, &g)?;
    assert!(!member(&a.db, &g, reader)?);
    a.add_group(&g, &[reader])?;
    join(&mut a, &mut b, &g)?;
    assert_eq!(count(&b, &g)?, PAGE_SIZE as i64 + 1);
    b.db.execute("INSERT INTO retirement VALUES(1,0)", [])?;
    assert_eq!(count(&b, &g)?, 0);
    assert!(b.group_jobs()?.is_empty());
    a.retire_peer(reader)?;
    assert!(a.group_summary(reader, &request).is_err());
    a.expire_group_seats()?;
    assert!(!member(&a.db, &g, reader)?);
    assert_eq!(count(&a, &g)?, PAGE_SIZE as i64 + 1);
    Ok(())
}

#[test]
fn delivery_recovers_from_peer_prefix_and_respects_original_grants() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("Author"))?;
    let mut b = Store::open(&root.path().join("b"), Some("B"))?;
    let mut c = Store::open(&root.path().join("c"), Some("C"))?;
    pair(&a, &b)?;
    pair(&a, &c)?;
    let g = a.create_group(None, &[b.account.id, c.account.id])?;
    join(&mut a, &mut b, &g)?;
    join(&mut a, &mut c, &g)?;
    transfer(&a, &b, &g)?;
    let status = |s: &Store, body: &str| -> Result<(String, i64)> {
        Ok(s.db.query_row(
            "SELECT status,cursor FROM group_messages WHERE body=?",
            [body],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    };
    a.send_group(&g, Uuid::new_v4(), "first", None, None)?;
    let initial = status(&a, "first")?;
    assert_eq!(initial.0, "sent");

    // The transfer helper delivers the bytes but drops the final "ok".
    // C gets the original from B, without talking directly to A.
    transfer(&a, &b, &g)?;
    transfer(&b, &c, &g)?;
    transfer(&a, &b, &g)?;
    assert_eq!(status(&a, "first")?, initial);
    let request = Hello {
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
        group: g.clone(),
        signal: None,
    };
    let mut invalid = c.group_summary(a.account.id, &request)?;
    if let Summary::Progress { tips, .. } = &mut invalid {
        tips[0].1.digest[0] ^= 1;
    }
    assert!(a.group_batch(&g, c.account.id, invalid).is_err());
    assert_eq!(status(&a, "first")?, initial);
    transfer(&a, &c, &g)?;
    let delivered = status(&a, "first")?;
    assert_eq!(delivered.0, "delivered");
    assert!(delivered.1 > initial.1);
    transfer(&a, &c, &g)?;
    assert_eq!(status(&a, "first")?, delivered);

    // A missing original recipient cannot be replaced by a new grant for
    // the same account, even once the new member has the entire history.
    a.send_group(&g, Uuid::new_v4(), "old membership", None, None)?;
    transfer(&a, &b, &g)?;
    transfer(&a, &b, &g)?;
    a.remove_group(&g, c.account.id)?;
    transfer_signal(&mut a, &c, &g)?;
    a.add_group(&g, &[c.account.id])?;
    join(&mut a, &mut c, &g)?;
    transfer(&a, &c, &g)?;
    assert_eq!(status(&a, "old membership")?.0, "sent");
    a.send_group(&g, Uuid::new_v4(), "new membership", None, None)?;
    for peer in [&b, &c] {
        transfer(&a, peer, &g)?;
        transfer(&a, peer, &g)?;
    }
    assert_eq!(status(&a, "new membership")?.0, "delivered");
    assert_eq!(status(&a, "old membership")?.0, "sent");
    Ok(())
}

struct Participant {
    db: Shared,
    endpoint: Endpoint,
    listener: tokio::task::JoinHandle<()>,
    dispatch: tokio::task::JoinHandle<Result<()>>,
}

impl Participant {
    async fn start(store: Store, relays: &Relays) -> Result<Self> {
        let endpoint = federation::bind(store.key.clone(), relays.clone(), false).await?;
        timeout(Duration::from_secs(10), endpoint.online()).await?;
        let db = Shared::new(store);
        let listener = tokio::spawn(federation::listen(db.clone(), endpoint.clone()));
        let dispatch = tokio::spawn(federation::dispatch_groups(
            db.clone(),
            endpoint.clone(),
            relays.clone(),
        ));
        Ok(Self {
            db,
            endpoint,
            listener,
            dispatch,
        })
    }
    async fn wait(&self, g: &str, n: i64) -> Result<()> {
        timeout(Duration::from_secs(15), async {
            loop {
                let group = g.to_owned();
                if self.db.run(move |s| count(s, &group)).await? == n {
                    return Ok::<_, anyhow::Error>(());
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await?
    }
    async fn stop(self) {
        self.dispatch.abort();
        self.listener.abort();
        let _ = self.dispatch.await;
        let _ = self.listener.await;
        self.endpoint.close().await;
    }
}

#[tokio::test]
async fn offline_creator_recovers_signed_photo_from_restarted_non_author() -> Result<()> {
    recover_from_peer(false).await
}

#[tokio::test]
async fn same_host_members_replicate_without_sharing_archives_or_dm_grants() -> Result<()> {
    recover_from_peer(true).await
}

async fn recover_from_peer(shared_host: bool) -> Result<()> {
    let root = tempfile::tempdir()?;
    let owner_dir = root.path().join("creator");
    let peer_dir = root.path().join("peer");
    let mut owner = Store::open(&owner_dir, Some("Creator"))?;
    let (mut author, mut peer) = if shared_host {
        // Two tenants on the same node. The host account is outside the group.
        Store::open(&peer_dir, Some("Host"))?;
        (
            additional_account(&peer_dir, "Author")?,
            additional_account(&peer_dir, "Peer")?,
        )
    } else {
        (
            Store::open(&root.path().join("author"), Some("Author"))?,
            Store::open(&peer_dir, Some("Peer"))?,
        )
    };
    let (b, c) = (author.account.id, peer.account.id);
    pair(&owner, &author)?;
    pair(&owner, &peer)?;

    let group = owner.create_group(None, &[b, c])?;
    join(&mut owner, &mut author, &group)?;
    join(&mut owner, &mut peer, &group)?;
    transfer(&owner, &author, &group)?;
    drop(owner);
    // No creator endpoint at all. The two other members have no DM grants.
    assert!(!author.trusted(c)? && !peer.trusted(b)?);
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let relays = Relays::configured(vec![url]).unwrap();
    let author = Participant::start(author, &relays).await?;
    let peer = Participant::start(peer, &relays).await?;
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[120; 12],
        2,
        2,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let photo = serde_json::from_value(serde_json::json!({
        "width": 2, "height": 2, "jpeg": STANDARD.encode(&jpeg)
    }))?;
    let operation = Uuid::new_v4();

    let g = group.clone();
    author
        .db
        .run(move |s| {
            s.send_group(&g, Uuid::new_v4(), "hello", None, None)?;
            s.send_group(&g, operation, "caption", None, Some(photo))?;
            Ok(())
        })
        .await?;
    peer.wait(&group, 2).await?;
    // No devices are running. Both posts must be confirmed by the peer's
    // storage ACK, but the offline creator is still missing.
    timeout(Duration::from_secs(5), async {
        loop {
            let stored = author
                .db
                .run(move |s| {
                    Ok(s.db.query_row(
                        "SELECT count(*) FROM group_messages m
                         JOIN group_receipts r ON r.message=m.id
                         WHERE r.peer=? AND r.phase=1 AND m.status='sent'",
                        [c.to_string()],
                        |row| row.get::<_, i64>(0),
                    )?)
                })
                .await?;
            if stored == 2 {
                return Ok::<_, anyhow::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await??;
    let g = group.clone();
    peer.db
        .run(move |s| {
            assert!(s.submit(b, Uuid::new_v4(), "private".into(), None).is_err());
            let id: String = s.db.query_row(
                "SELECT id FROM group_messages WHERE operation=?",
                [operation.to_string()],
                |r| r.get(0),
            )?;
            s.send_group(
                &g,
                Uuid::new_v4(),
                "got it",
                Some(MessageRef {
                    sender: b,
                    id: id.parse()?,
                }),
                None,
            )?;
            s.rename_group(&g, "Trip")?;
            Ok(())
        })
        .await?;
    author.wait(&group, 3).await?;
    author
        .db
        .run(move |s| {
            assert!(!s.trusted(c)? && s.sync(0)?.messages.is_empty());
            Ok(())
        })
        .await?;
    author.stop().await;
    peer.stop().await;

    if shared_host {
        let host = node::account(&peer_dir, None)?;
        assert!(host.joined(&group).is_err());
        assert_eq!(count(&host, &group)?, 0);
    }
    let peer =
        Participant::start(node::account(&peer_dir, shared_host.then_some(c))?, &relays).await?;
    let owner = Participant::start(Store::open(&owner_dir, None)?, &relays).await?;
    owner.wait(&group, 3).await?;
    owner.stop().await;
    peer.stop().await;
    relay.shutdown().await?;
    let owner = Store::open(&owner_dir, None)?;
    let (id, body, author): (String, String, String) = owner.db.query_row(
        "SELECT id,body,sender FROM group_messages WHERE operation=?",
        [operation.to_string()],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    assert_eq!(author, b.to_string());
    assert_eq!(body, "caption");
    let target = MessageRef {
        sender: b,
        id: id.parse()?,
    };
    assert_eq!(STANDARD.decode(owner.group_image(&group, target)?)?, jpeg);
    let reply: String = owner.db.query_row(
        "SELECT reply FROM group_messages WHERE sender=?",
        [c.to_string()],
        |r| r.get(0),
    )?;
    assert_eq!(serde_json::from_str::<MessageRef>(&reply)?, target);
    let name: String =
        owner
            .db
            .query_row("SELECT title FROM group_chats WHERE id=?", [&group], |r| {
                r.get(0)
            })?;
    assert_eq!(name, "Trip");
    assert!(owner.sync(0)?.messages.is_empty());
    Ok(())
}

#[test]
fn rich_group_cards_keep_the_post_chain_compatible_and_bind_images_to_the_author() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("Owner"))?;
    let mut b = Store::open(&root.path().join("b"), Some("Writer"))?;
    let mut c = Store::open(&root.path().join("c"), Some("Reader"))?;
    pair(&a, &b)?;
    pair(&a, &c)?;
    let g = a.create_group(None, &[b.account.id, c.account.id])?;
    join(&mut a, &mut b, &g)?;
    join(&mut a, &mut c, &g)?;
    transfer(&a, &b, &g)?;
    let href = "https://example.org/product?s=&igrules=true";
    b.send_group(&g, Uuid::new_v4(), href, None, None)?;
    let id =
        b.db.query_row("SELECT id FROM group_messages", [], |r| {
            r.get::<_, String>(0)
        })?
        .parse()?;
    let target = MessageRef {
        sender: b.account.id,
        id,
    };
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[120; 12],
        2,
        2,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let card = json!({"href":href,"title":"Title","image":{"width":2,"height":2,"jpeg":STANDARD.encode(jpeg)}});
    b.group_preview(&g, id, Some(from_value(card.clone())?))?;
    b.send_group(&g, Uuid::new_v4(), "next post", None, None)?;
    transfer(&b, &a, &g)?;
    assert_eq!(a.change_target(&g, target)?["linkPreview"], card);
    let request = Hello {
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
        group: g.clone(),
        signal: None,
    };
    let summary = c.group_summary(a.account.id, &request)?;
    let mut legacy = to_value(&summary)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("rich_previews");
    let (text_only, _) = a.group_batch(&g, c.account.id, from_value(legacy)?)?;
    assert!(!serde_json::to_string(&text_only)?.contains("jpeg"));
    let (batch, _) = a.group_batch(&g, c.account.id, summary)?;
    assert_eq!(to_value(&text_only)?["posts"], to_value(&batch)?["posts"]);
    let mut tampered = to_value(&batch)?;
    let (_, art) = tampered["thumbnails"]
        .as_object_mut()
        .unwrap()
        .iter_mut()
        .next()
        .unwrap();
    art["data"]["image"]["jpeg"] = json!("a");
    assert!(
        c.receive_group(&g, a.account.id, from_value(tampered)?)
            .is_err()
    );
    assert_eq!(count(&c, &g)?, 0);
    c.receive_group(&g, a.account.id, from_value(to_value(batch)?)?)?;
    assert_eq!(c.change_target(&g, target)?["linkPreview"], card);
    assert_eq!(count(&c, &g)?, 2);
    b.group_preview(&g, id, None)?;
    transfer(&b, &c, &g)?;
    assert_eq!(c.change_target(&g, target)?["linkPreviewRemoved"], true);
    assert_eq!(
        c.db.query_row("SELECT count(thumbnail) FROM group_changes", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[test]
fn quick_reactions_follow_my_active_choices_across_chats_and_devices() -> Result<()> {
    use serde_json::json;
    let root = tempfile::tempdir()?;
    let path = root.path().join("alice");
    let mut a = Store::open(&path, Some("Alice"))?;
    let mut b = Store::open(&root.path().join("bob"), Some("Bob"))?;
    pair(&a, &b)?;
    let (me, peer) = (a.account.id, b.account.id);
    let (phone, desktop) = (a.test_device()?, a.test_device()?);
    let defaults = ["❤️", "👍", "😁", "🎉", "🤯", "👎", "💯"];
    let g = a.create_group(None, &[peer])?;
    join(&mut a, &mut b, &g)?;
    a.send_group(&g, Uuid::new_v4(), "one", None, None)?;
    let id: String =
        a.db.query_row("SELECT id FROM group_messages", [], |r| r.get(0))?;
    let target = MessageRef {
        sender: me,
        id: id.parse()?,
    };
    transfer(&a, &b, &g)?;
    b.group_reaction(&g, target, Some("🙏".into()), Target::Message)?;
    transfer(&b, &a, &g)?;

    let dm = a.submit(peer, Uuid::new_v4(), "two".into(), None)?;
    let react = |peer: EndpointId, id: Uuid, emoji: Option<&str>| json!({"peer":peer,"reaction":{"sender":me,"id":id,"emoji":emoji}});
    for _ in 0..3 {
        a.authorized_activity(&phone, "/v1/activity", react(peer, dm.id, Some("🙏")))?;
    }
    // A peer's choice and idempotent retries must not promote a one-off.
    assert_eq!(a.sync_device(&desktop, 0)?.quick_reactions, defaults);
    a.group_reaction(&g, target, Some("🙏".into()), Target::Message)?;
    let ranked = ["🙏", "❤️", "👍", "😁", "🎉", "🤯", "👎"];
    let page = a.sync_device(&desktop, 0)?;
    assert_eq!(
        serde_json::to_value(&page)?["quickReactions"],
        json!(ranked)
    );
    assert_eq!(b.sync(0)?.quick_reactions, defaults);
    drop(a);
    let mut a = Store::open(&path, None)?;
    assert_eq!(
        a.sync_device(&desktop, page.cursor)?.quick_reactions,
        ranked
    );
    a.group_reaction(&g, target, Some("🔥".into()), Target::Message)?;
    assert_eq!(
        a.sync_device(&desktop, page.cursor)?.quick_reactions,
        defaults
    );
    let saved = a.submit(me, Uuid::new_v4(), "three".into(), None)?;
    a.device_activity("/v1/activity", react(me, saved.id, Some("🙏")))?;
    assert_eq!(a.sync_device(&phone, 0)?.quick_reactions, ranked);
    a.device_activity("/v1/activity", react(me, saved.id, None))?;
    assert_eq!(a.sync_device(&desktop, 0)?.quick_reactions, defaults);
    Ok(())
}

#[test]
fn group_interactions_are_author_scoped_and_order_independent() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("Owner"))?;
    let mut b = Store::open(&root.path().join("b"), Some("Writer"))?;
    let mut c = Store::open(&root.path().join("c"), Some("Reader"))?;
    pair(&a, &b)?;
    pair(&a, &c)?;
    let g = a.create_group(None, &[b.account.id, c.account.id])?;
    join(&mut a, &mut b, &g)?;
    join(&mut a, &mut c, &g)?;
    transfer(&a, &b, &g)?;
    b.send_group(&g, Uuid::new_v4(), "https://example.com/", None, None)?;
    let id: String =
        b.db.query_row("SELECT id FROM group_messages", [], |r| r.get(0))?;
    let target = MessageRef {
        sender: b.account.id,
        id: id.parse()?,
    };
    let card =
        |href: &str| serde_json::from_value(serde_json::json!({"href":href,"title":"Example"}));
    assert!(
        b.group_preview(&g, target.id, Some(card("https://wrong.example.com/")?))
            .is_err()
    );
    b.group_preview(&g, target.id, Some(card("https://example.com/")?))?;
    transfer(&b, &a, &g)?;
    assert!(a.group_edit(&g, target.id, "Forged", 0).is_err());
    assert!(a.group_preview(&g, target.id, None).is_err());
    assert!(
        a.group_reaction(&g, target, Some("hello".into()), Target::Message)
            .is_err()
    );
    a.group_reaction(&g, target, Some("🔥".into()), Target::Message)?;
    let request = Hello {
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
        group: g.clone(),
        signal: None,
    };
    let (mut batch, _) =
        a.group_batch(&g, c.account.id, c.group_summary(a.account.id, &request)?)?;
    batch.posts.retain(|p| p.data.author == a.account.id);
    assert_eq!(batch.posts.len(), 1);
    c.receive_group(&g, a.account.id, batch.clone())?;
    assert_eq!(count(&c, &g)?, 0);
    transfer(&b, &c, &g)?;
    let shown = c.change_target(&g, target)?;
    assert_eq!(shown["reactions"]["others"], serde_json::json!(["🔥"]));
    assert_eq!(
        shown["reactions"]["reactors"],
        serde_json::json!([a.account.id.to_string()])
    );
    assert_eq!(shown["linkPreview"]["title"], "Example");
    c.group_reaction(&g, target, Some("🔥".into()), Target::Message)?;
    transfer(&c, &b, &g)?;
    assert_eq!(
        b.change_target(&g, target)?["reactions"]["others"],
        serde_json::json!(["🔥", "🔥"])
    );
    // Only the original author gets alerts, including when another
    // group member relays a reaction from a non-contact.
    let device = b.test_device()?;
    let page = b.sync_device(&device, 0)?;
    assert_eq!(page.unread_count, 0);
    assert_eq!(page.reaction_alerts.len(), 2);
    assert!(
        c.sync_device(&c.test_device()?, 0)?
            .reaction_alerts
            .is_empty()
    );
    c.group_receipts(
        &g,
        &[target.id],
        true,
        Default::default(),
        Default::default(),
    )?;
    let cursor = |s: &Store| {
        s.db.query_row("SELECT cursor,unread FROM group_messages", [], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?))
        })
    };
    let before = cursor(&c)?.0;
    b.group_edit(&g, target.id, "New body", 0)?;
    assert!(b.group_edit(&g, target.id, "Stale update", 0).is_err());
    transfer(&b, &c, &g)?;
    let updated = c.change_target(&g, target)?;
    assert_eq!(updated["body"], "New body");
    assert_eq!(updated["linkPreviewRemoved"], true);
    assert!(updated.get("linkPreview").is_none());
    assert!(updated["editedAt"].is_number());
    let (after, unread) = cursor(&c)?;
    assert!(after > before && !unread);
    a.group_reaction(&g, target, None, Target::Message)?;
    transfer(&a, &b, &g)?;
    let alerts = serde_json::to_value(b.sync_device(&device, 0)?.reaction_alerts)?;
    assert_eq!(alerts.as_array().unwrap().len(), 1);
    assert_eq!(alerts[0]["sender"], c.account.id.to_string());
    assert_eq!(alerts[0]["peer"], g);
    transfer(&a, &c, &g)?;
    c.receive_group(&g, a.account.id, batch)?;
    let reactions = &c.change_target(&g, target)?["reactions"];
    assert_eq!(reactions["mine"], "🔥");
    assert!(reactions.get("others").is_none());
    assert!(reactions.get("reactors").is_none());
    assert_eq!(count(&c, &g)?, 1);
    Ok(())
}

#[tokio::test]
async fn location_forwards_freeze_the_last_fix_in_both_directions() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let me = owner.account.id;
    let group = owner.create_group(Some("Trip"), &[])?;
    let db = Shared::new(Store::open(&path, None)?);
    let phone = owner.test_device()?;
    let pin = "📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000";
    let live = format!("{pin}\nLive until: 1798144700000");
    let original = owner.submit(me, Uuid::new_v4(), live.clone(), None)?;
    let op = Uuid::new_v4();
    db.forward(
        phone.clone(),
        from_value(json!({
            "source":me, "message":{"sender":me,"id":original.id}, "recipient":group,
            "id":op, "expectedEditedAt":0, "hideSender":true,"hideCaption":false
        }))?,
    )
    .await?;
    let target = MessageRef {
        sender: me,
        id: owner
            .db
            .query_row(
                "SELECT id FROM group_messages WHERE operation=?",
                [op.to_string()],
                |r| r.get::<_, String>(0),
            )?
            .parse()?,
    };
    let copy = owner.group_source(&group, target)?;
    assert_eq!(copy["body"], pin);
    assert!(copy["forwardedFrom"].is_null());
    owner.group_edit(
        &group,
        target.id,
        &format!("{live}\nStopped: 1798143850000"),
        0,
    )?;
    let edited = owner.group_source(&group, target)?;
    db.forward(phone, from_value(json!({
        "source":group, "message":{"sender":me,"id":target.id},"recipient":me,
        "id":Uuid::new_v4(),"expectedEditedAt":edited["editedAt"],"hideSender":false,"hideCaption":false
    }))?).await?;
    let saved = owner.sync(0)?.messages;
    assert_eq!(saved[0].body, live);
    assert_eq!(saved[1].body, pin);
    assert_eq!(saved[1].forwarded_from.as_deref(), Some("Owner"));
    Ok(())
}

#[tokio::test]
async fn forwarded_group_history_needs_compatible_peers_and_redacts_the_attribution() -> Result<()>
{
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut guest = Store::open(&root.path().join("guest"), Some("Guest"))?;
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    pair(&owner, &guest)?;
    pair(&owner, &author)?;
    let me = owner.account.id;
    let from = author.account.id;
    let group = owner.create_group(None, &[guest.account.id])?;
    transfer_signal(&mut owner, &guest, &group)?;
    guest.respond_group(&group, true)?;
    let file = from_value(json!({"kind":"file","name":"file.txt","size":3,"jpeg":"YWJj"}))?;
    let id = author
        .submit_message(
            me,
            Uuid::new_v4(),
            "sensitive caption".into(),
            None,
            Some(file),
        )?
        .id;
    owner.receive(from, &author.pending(me)?.unwrap())?;
    let db = Shared::new(Store::open(&root.path().join("owner"), None)?);
    let mut request = json!({
        "source":from,"message":{"sender":from,"id":id},"recipient":me,
        "expectedEditedAt":0,"hideSender":true,"hideCaption":true,"id":Uuid::new_v4()
    });
    db.forward(owner.test_device()?, from_value(request.clone())?)
        .await?;
    let hidden = owner.sync(0)?.messages.pop().unwrap();
    assert!(hidden.forwarded_from.is_none() && hidden.body.is_empty());
    assert_eq!(
        owner.message_image(MessageRef {
            sender: me,
            id: hidden.id
        })?,
        "YWJj"
    );

    request["id"] = json!(Uuid::new_v4());
    request["recipient"] = json!(group);
    request["hideSender"] = json!(false);
    request["hideCaption"] = json!(false);
    db.forward(owner.test_device()?, from_value(request)?)
        .await?;
    let mut hello = guest
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.is_signal())
        .unwrap()
        .hello;
    hello.forwards = false;
    assert!(owner.group_summary(guest.account.id, &hello).is_err());
    transfer_signal(&mut guest, &owner, &group)?;
    hello.signal = None;
    let mut legacy = guest.group_summary(me, &hello)?;
    if let Summary::Progress { forwards, .. } = &mut legacy {
        *forwards = false;
    }
    assert!(owner.group_batch(&group, guest.account.id, legacy).is_err());
    transfer(&owner, &guest, &group)?;
    let target = MessageRef {
        sender: me,
        id: guest
            .db
            .query_row("SELECT id FROM group_messages", [], |r| {
                r.get::<_, String>(0)
            })?
            .parse()?,
    };
    let post = guest.group_source(&group, target)?;
    assert_eq!(post["forwardedFrom"], "Author");
    assert_eq!(post["attachment"]["name"], "file.txt");
    assert!(owner.group_edit(&group, target.id, "fake", 0).is_err());
    owner.group_delete(&group, target, true)?;
    transfer(&owner, &guest, &group)?;
    assert!(guest.group_source(&group, target).is_err());
    let wire: Vec<u8> =
        guest
            .db
            .query_row("SELECT wire FROM group_posts WHERE seq=1", [], |row| {
                row.get(0)
            })?;
    assert!(!std::str::from_utf8(&wire)?.contains("Author"));
    Ok(())
}

#[tokio::test]
async fn group_mentions_bind_the_signed_caption_and_follow_edits_and_redaction() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("Author"))?;
    let mut b = Store::open(&root.path().join("b"), Some("Eric One"))?;
    let mut c = Store::open(&root.path().join("c"), Some("Eric Two"))?;
    pair(&a, &b)?;
    pair(&a, &c)?;
    let g = a.create_group(None, &[b.account.id, c.account.id])?;
    let phone = a.test_device()?;
    let db = Shared::new(Store::open(&root.path().join("a"), None)?);
    join(&mut a, &mut b, &g)?;
    let tag = |id: EndpointId| json!([{"id":id,"start":3,"length":4}]);
    let mut send = json!({"action":"send","group":g,"body":"👋 Eric","submissionId":Uuid::new_v4(),
       "image":{"width":160,"height":160,"jpeg":photo(1)?},"mentions":tag(c.account.id)});
    // An invitation alone does not authorize a mention.
    assert!(
        db.group_action(phone.clone(), from_value(send.clone())?)
            .await
            .is_err()
    );
    join(&mut a, &mut c, &g)?;
    transfer(&a, &b, &g)?;
    let sent = db
        .group_action(phone.clone(), from_value(send.clone())?)
        .await?;
    let target = MessageRef {
        sender: a.account.id,
        id: from_value(sent["message"]["id"].clone())?,
    };
    assert_eq!(sent["message"]["mentions"], tag(c.account.id));
    assert_eq!(
        db.group_action(phone.clone(), from_value(send.clone())?)
            .await?,
        sent
    );
    send["mentions"] = tag(b.account.id);
    assert!(
        db.group_action(phone.clone(), from_value(send)?)
            .await
            .is_err()
    );
    transfer(&a, &b, &g)?;
    let hello = Hello {
        group: g.clone(),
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
    };
    let summary = c.group_summary(b.account.id, &hello)?;
    let mut legacy = to_value(&summary)?;
    legacy["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("mentions");
    let old = to_value(b.group_batch(&g, c.account.id, from_value(legacy)?)?.0)?;
    let batch = to_value(b.group_batch(&g, c.account.id, summary)?.0)?;
    assert!(old.get("annotations").is_none());
    assert_eq!(old["posts"], batch["posts"]);
    let mut forged = batch.clone();
    forged["annotations"]["0"]["data"]["spans"] = tag(b.account.id);
    assert!(
        c.receive_group(&g, b.account.id, from_value(forged)?)
            .is_err()
    );
    c.receive_group(&g, b.account.id, from_value(batch)?)?;
    assert_eq!(c.change_target(&g, target)?["mentions"], tag(c.account.id));
    let edit = json!({"action":"edit","group":g,"id":target.id,"body":"👋 Eric","expectedEditedAt":0,"mentions":tag(b.account.id)});
    let edited = db.group_action(phone, from_value(edit)?).await?;
    assert_eq!(edited["message"]["mentions"], tag(b.account.id));
    transfer(&a, &c, &g)?;
    assert_eq!(c.change_target(&g, target)?["mentions"], tag(b.account.id));
    a.group_delete(&g, target, true)?;
    transfer(&a, &c, &g)?;
    assert_eq!(
        c.db.query_row("SELECT count(*) FROM group_mentions", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

fn assigned_group_bot(
    owner: &mut Store,
    root: &std::path::Path,
) -> Result<(crate::bots::Hub, EndpointId, String)> {
    use serde_json::json;
    let me = owner.account.id;
    let hub = crate::bots::Hub::open(root, me, "Operator", vec![])?;
    let created = hub.admin(
        "create",
        json!({"requestId":Uuid::new_v4(),"name":"Scout","description":"Test"}),
        &[me],
    )?;
    let bot: EndpointId = serde_json::from_value(created["id"].clone())?;
    hub.admin(
        "assign",
        json!({"id":bot,"people":[me],"assigned":true}),
        &[me],
    )?;
    let detail = hub.admin("detail", json!({"id":bot}), &[me])?;
    owner.bots = Some(hub.clone());
    owner.sync_bots()?;
    Ok((hub, bot, detail["token"].as_str().unwrap().to_owned()))
}

fn test_group_bot(
    owner: &mut Store,
    root: &std::path::Path,
) -> Result<(crate::bots::Hub, crate::bots::Session)> {
    let (hub, _, token) = assigned_group_bot(owner, root)?;
    let session = hub.authenticate(&token, "direct").unwrap();
    Ok((hub, session))
}

#[test]
fn group_profile_replays_cannot_restore_removed_fields_or_delay_posts() -> Result<()> {
    use serde_json::{json, to_value};
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut a = Store::open(&root.path().join("a"), Some("Alex"))?;
    let mut b = Store::open(&root.path().join("b"), Some("Jo"))?;
    pair(&owner, &a)?;
    pair(&owner, &b)?;
    let (alex, jo) = (a.account.id, b.account.id);
    let g = owner.create_group(None, &[alex, jo])?;
    join(&mut owner, &mut a, &g)?;
    join(&mut owner, &mut b, &g)?;
    transfer(&owner, &a, &g)?;
    let job = a.group_jobs()?.into_iter().find(|j| j.peer == jo).unwrap();
    let hello = job.hello.clone();
    let png = crate::store::activity::test_png(96, 96)?;
    a.device_activity("/v1/profile", json!({"photo":png}))?;
    a.device_activity("/v1/profile", json!({"bio":" New bio "}))?;
    // An in-flight job for the old version must not mark these edits sent.
    a.finish_group_job(job, Some(false))?;
    assert!(a.group_jobs()?.iter().any(|j| j.peer == jo));
    a.send_group(&g, Uuid::new_v4(), "Hi", None, None)?;
    let mut legacy = b.group_summary(alex, &hello)?;
    if let Summary::Progress { member_profile, .. } = &mut legacy {
        *member_profile = None;
    }
    let old = a.group_batch(&g, jo, legacy)?.0;
    assert_eq!(old.posts.len(), 1);
    assert!(to_value(old)?.get("member_profile").is_none());
    let next = |a: &Store, b: &Store| -> Result<_> {
        Ok(a.group_batch(&g, jo, b.group_summary(alex, &hello)?)?.0)
    };
    let first = next(&a, &b)?;
    assert_eq!(first.posts.len(), 1);
    b.apply_group_batch(&g, alex, first.clone())?;
    let id = alex.to_string();
    assert_eq!(b.sync(0)?.bios[&id], "New bio");
    assert_eq!(
        b.device_activity("/v1/photo", json!({"id":id}))?["photo"],
        png
    );
    assert!(to_value(next(&a, &b)?)?.get("member_profile").is_none());
    assert!(a.next_bio(jo).is_err());
    a.device_activity("/v1/profile", json!({"bio":""}))?;
    a.device_activity("/v1/profile", json!({"photo":null}))?;
    transfer(&a, &b, &g)?;
    b.apply_group_batch(&g, alex, first.clone())?;
    assert!(!b.sync(0)?.bios.contains_key(&id));
    assert!(b.device_activity("/v1/photo", json!({"id":id}))?["photo"].is_null());
    owner.remove_group(&g, alex)?;
    transfer(&owner, &b, &g)?;
    assert!(b.apply_group_batch(&g, alex, first).is_err());
    assert!(b.device_activity("/v1/photo", json!({"id":id})).is_err());
    Ok(())
}

#[test]
fn jpeg_only_peer_still_gets_activity_and_group_posts_then_upgrades() -> Result<()> {
    use serde_json::{json, to_value};
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    pair(&owner, &peer)?;
    let (a, b) = (owner.account.id, peer.account.id);
    let png = crate::store::activity::test_png(96, 96)?;
    owner.device_activity("/v1/profile", json!({"photo":png}))?;
    owner.device_activity("/v1/activity", json!({"peer":b,"typing":true}))?;
    let update = owner.next_activity_for(b, false)?.unwrap();
    assert_eq!(to_value(&update)?, json!({"typing":true}));
    owner.activity_sent(b, update)?;
    assert!(!owner.waiting_activity()?.contains(&b));
    assert!(owner.next_activity_for(b, false)?.is_none());
    assert_eq!(to_value(owner.next_activity(b)?)?["portrait"]["photo"], png);

    let (hub, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = owner.create_group(None, &[b])?;
    join(&mut owner, &mut peer, &g)?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    transfer(&owner, &peer, &g)?;
    hub.admin(
        "edit",
        json!({"id":bot,"name":"Scout","description":"Test","photo":png}),
        &[a],
    )?;
    owner.sync_bots()?;
    owner.set_group_photo(&g, Some(png.clone()))?;
    owner.send_group(&g, Uuid::new_v4(), "new post", None, None)?;
    let hello = Hello {
        group: g.clone(),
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
    };
    for _ in 0..4 {
        let mut old = peer.group_summary(a, &hello)?;
        if let Summary::Progress { png_avatars, .. } = &mut old {
            *png_avatars = None;
        }
        let (batch, more) = owner.group_batch(&g, b, old)?;
        assert!(!to_value(&batch)?.to_string().contains(&png));
        peer.apply_group_batch(&g, a, batch)?;
        if !more {
            break;
        }
    }
    assert_eq!(count(&peer, &g)?, count(&owner, &g)?);
    assert_eq!(peer.group_bot_photo(bot)?, None);
    transfer(&owner, &peer, &g)?;
    assert_eq!(peer.group_bot_photo(bot)?.unwrap().1, png);
    assert_eq!(peer.group_photo(&g)?.0, Some(png));
    Ok(())
}

#[tokio::test]
async fn bot_posts_before_any_event_and_retries_without_crossing_grants() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let (hub, bot, token) = assigned_group_bot(&mut owner, root.path())?;
    let me = owner.account.id;
    let request = Uuid::new_v4();
    let g = &owner.create_bot_group(bot, "Updates", request)?;
    assert_eq!(*g, owner.create_bot_group(bot, "Updates", request)?);
    assert!(owner.create_bot_group(bot, "Other", request).is_err());
    assert!(owner.bot_groups(bot)?["groups"][0]["grant"].is_null());
    let phone = owner.test_device()?;
    let laptop = owner.test_device()?;
    let db = Shared::new(Store::open(&path, None)?);
    hub.attach(&db).await?;
    let add = Uuid::new_v4();
    db.admin_add_group_bot(bot, g.clone(), add).await?;
    db.admin_add_group_bot(bot, g.clone(), add).await?;
    let row = &owner.bot_groups(bot)?["groups"][0];
    assert!(row["destinationId"].is_null());
    let grant = from_value(row["grant"].clone())?;
    let first = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    assert_eq!(hub.profile(bot)?.unwrap().status, "new");
    let sync =
        |token| db.group_action(token, crate::store::group_device::Action::Sync { after: 0 });
    let page = sync(phone.clone()).await?;
    assert_eq!(
        page["groups"][0]["group"]["members"][1]["bot"]["posting"],
        json!({"grant":grant,"destinationId":first})
    );
    let session = hub.authenticate(&token, "direct").unwrap();
    let post = |store: &Store, destination: &str| {
        store.post_group_bot(&session, destination, "sale.1", "New order")
    };
    assert!(post(&owner, g).is_err());
    let message = post(&owner, &first)?;
    // Old receipts carried only request and payload digests.
    owner
        .db
        .execute("ALTER TABLE group_bot_receipts DROP COLUMN message", [])?;
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(hub.clone());
    owner.rename_group(g, "Orders")?;
    assert_eq!(post(&owner, &first)?, message);
    assert!(
        owner
            .post_group_bot(&session, &first, "sale.1", "Changed")
            .is_err()
    );
    assert!(owner.next_bot_event(bot)?.is_none());
    for device in [phone, laptop] {
        let page = sync(device).await?;
        let messages: Vec<_> = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["sender"] == json!(bot))
            .collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["botAuthorName"], "Scout");
        assert_eq!(messages[0]["body"], "New order");
        assert!(messages[0]["replyTo"].is_null());
    }
    let other = hub.admin(
        "create",
        json!({"requestId":Uuid::new_v4(),"name":"Other","description":""}),
        &[me],
    )?;
    let detail = hub.admin("detail", json!({"id":other["id"]}), &[me])?;
    let second = hub
        .authenticate(detail["token"].as_str().unwrap(), "direct")
        .unwrap();
    assert!(
        owner
            .post_group_bot(&second, &first, "another", "Wrong bot")
            .is_err()
    );
    owner.mutate_group_bot(&session, &first, "edit.1", message, Some("Updated"), false)?;
    owner.set_group_posting(g, bot, grant, false, Some(&first))?;
    assert!(
        owner
            .mutate_group_bot(&session, &first, "edit.1", message, Some("Updated"), false)
            .is_err()
    );
    assert!(post(&owner, &first).is_err());
    let next = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    assert_ne!(first, next);
    assert!(
        owner
            .mutate_group_bot(&session, &next, "delete.1", message, None, false)
            .is_err()
    );
    assert!(
        owner
            .set_group_posting(g, bot, grant, false, Some(&first))
            .is_err()
    );
    assert!(post(&owner, &next).is_err());
    owner.remove_group(g, bot)?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    assert!(owner.set_group_posting(g, bot, grant, true, None).is_err());
    let (new_grant, destination) = owner.posting_seat(g, bot)?.unwrap();
    assert!(destination.is_none());
    let current = owner
        .set_group_posting(g, bot, new_grant, true, None)?
        .unwrap();
    assert!(
        owner
            .post_group_bot(&session, &next, "queued", "Late")
            .is_err()
    );
    hub.admin("pause", json!({"id":bot,"paused":true}), &[me])?;
    hub.admin("pause", json!({"id":bot,"paused":false}), &[me])?;
    let before = count(&owner, g)?;
    assert!(
        owner
            .post_group_bot(&session, &current, "queued", "Late")
            .is_err()
    );
    assert_eq!(count(&owner, g)?, before);
    let fresh = hub.authenticate(&token, "direct").unwrap();
    owner.post_group_bot(&fresh, &current, "queued", "Fresh")?;
    Ok(())
}

#[tokio::test]
async fn bot_setup_invitation_requires_current_grant_and_a_private_setup_group() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    let (_, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = &owner.create_bot_group(bot, "Updates", Uuid::new_v4())?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
    let dest = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let id = peer.account.id;
    assert!(
        owner
            .check_bot_invitation(g, bot, grant, &dest, id)
            .is_err()
    );
    pair(&owner, &peer)?;
    assert!(
        owner
            .check_bot_invitation(g, bot, grant, &dest, bot)
            .is_err()
    );
    assert!(
        owner
            .check_bot_invitation(g, bot, grant, "stale", id)
            .is_err()
    );
    owner.check_bot_invitation(g, bot, grant, &dest, id)?;
    // Normal device invitation must also fail closed without the probe.
    let db = Shared::new(Store::open(&root.path().join("owner"), None)?);
    assert!(
        db.group_action(
            owner.test_device()?,
            crate::store::group_device::Action::Add {
                group: g.clone(),
                members: vec![id]
            }
        )
        .await
        .is_err()
    );
    owner.add_group(g, &[id])?;
    assert!(
        owner
            .check_bot_invitation(g, bot, grant, &dest, id)
            .is_err()
    );
    let other = &owner.create_group(Some("Existing group"), &[])?;
    owner.confirm_group_bot(other, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(other, bot)?.unwrap();
    let dest = owner
        .set_group_posting(other, bot, grant, true, None)?
        .unwrap();
    assert!(
        owner
            .check_bot_invitation(other, bot, grant, &dest, id)
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn bot_invitation_wait_survives_restart_and_promotes_only_on_post_support() -> Result<()> {
    use serde_json::json;
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    let contact = peer.account.id;
    pair(&owner, &peer)?;
    let (hub, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = owner.create_bot_group(bot, "Updates", Uuid::new_v4())?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(&g, bot)?.unwrap();
    let dest = owner
        .set_group_posting(&g, bot, grant, true, None)?
        .unwrap();
    let receipt = owner.queue_bot_invitation(&g, bot, grant, &dest, contact)?;
    let request = serde_json::from_value(receipt["requestId"].clone())?;
    let expires = receipt["expiresAt"].as_i64().unwrap();
    assert!(expires > now() + 6 * 86_400_000);
    assert!(owner.next_bot_invitation()?.is_none());
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(hub.clone());
    assert_eq!(
        owner.queue_bot_invitation(&g, bot, grant, &dest, contact)?,
        receipt
    );
    let pending = || -> Result<serde_json::Value> {
        Ok(owner.bot_groups(bot)?["groups"][0]["pendingInvitation"].clone())
    };
    assert_eq!(
        pending()?,
        json!({"requestId":request,"expiresAt":expires,"name":"Peer",
        "contactId":contact,"status":"waiting"})
    );
    let due = || {
        owner
            .db
            .execute("UPDATE group_bot_invitation_waits SET due=0", [])
    };
    let db = Shared::new(Store::open(&path, None)?);
    hub.attach(&db).await?;
    due()?;
    db.retry_bot_invitations().await?;
    assert_eq!(pending()?["status"], "unconfirmed");
    assert!(owner.next_bot_invitation()?.is_none());
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let relays = Relays::configured(vec![url]).unwrap();
    let peer = Participant::start(peer, &relays).await?;
    let endpoint = federation::bind(owner.key.clone(), relays.clone(), false).await?;
    timeout(Duration::from_secs(10), endpoint.online()).await?;
    let db = db.with_federation(endpoint.clone(), relays);
    peer.endpoint
        .set_alpns(vec![b"pepper/group-bots/1".to_vec()]);
    due()?;
    db.retry_bot_invitations().await?;
    assert_eq!(pending()?["status"], "legacy");
    assert!(owner.posting_peers(&g)?.is_empty());
    assert!(owner.group_jobs()?.is_empty());
    peer.endpoint
        .set_alpns(vec![b"pepper/group-bot-posts/1".to_vec()]);
    due()?;
    db.retry_bot_invitations().await?;
    assert!(pending()?.is_null());
    assert_eq!(owner.posting_peers(&g)?, vec![contact]);
    let jobs = owner.group_jobs()?;
    assert_eq!(jobs.len(), 1);
    assert!(matches!(jobs[0].hello.signal.as_ref().unwrap().data.action,
        Action::Invite { expires: e, to, .. } if e == expires && to == contact));
    assert!(owner.cancel_bot_invitation(bot, &g, request).is_err());
    peer.stop().await;
    endpoint.close().await;
    Ok(())
}

#[test]
fn bot_invitation_wait_cannot_outlive_cancellation_expiry_or_authority() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    let other = Store::open(&root.path().join("other"), Some("Other"))?;
    pair(&owner, &peer)?;
    pair(&owner, &other)?;
    let contact = peer.account.id;
    let (_, bot, _) = assigned_group_bot(&mut owner, root.path())?;
    let g = &owner.create_bot_group(bot, "Updates", Uuid::new_v4())?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
    let dest = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let queue = |owner: &mut Store| -> Result<Uuid> {
        let receipt = owner.queue_bot_invitation(g, bot, grant, &dest, contact)?;
        Ok(serde_json::from_value(receipt["requestId"].clone())?)
    };
    let probe = |owner: &Store| -> Result<_> {
        owner
            .db
            .execute("UPDATE group_bot_invitation_waits SET due=0", [])?;
        Ok(owner.next_bot_invitation()?.unwrap())
    };
    let first = queue(&mut owner)?;
    assert!(
        owner
            .queue_bot_invitation(g, bot, grant, &dest, other.account.id)
            .is_err()
    );
    let old = probe(&owner)?;
    owner.cancel_bot_invitation(bot, g, first)?;
    let second = queue(&mut owner)?;
    assert_ne!(first, second);
    assert!(owner.cancel_bot_invitation(bot, g, first).is_err());
    owner.promote_bot_invitation(&old)?;
    assert!(owner.posting_peers(g)?.is_empty());
    owner
        .db
        .execute("UPDATE group_bot_invitation_waits SET expires=0", [])?;
    assert!(owner.pending_bot_invitation(g, bot)?.is_none());
    assert!(owner.next_bot_invitation()?.is_none());
    queue(&mut owner)?;
    let stale = probe(&owner)?;
    owner.set_group_posting(g, bot, grant, false, Some(&dest))?;
    let new = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    owner.promote_bot_invitation(&stale)?;
    assert!(owner.posting_peers(g)?.is_empty());
    owner.queue_bot_invitation(g, bot, grant, &new, contact)?;
    owner.add_group(g, &[other.account.id])?;
    owner.remove_group(g, other.account.id)?;
    assert!(owner.pending_bot_invitation(g, bot)?.is_none());
    owner.queue_bot_invitation(g, bot, grant, &new, contact)?;
    owner.remove_group(g, bot)?;
    assert_eq!(
        owner
            .db
            .query_row("SELECT count(*) FROM group_bot_invitation_waits", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[test]
fn group_bot_feedback_follows_signed_reactor_and_original_seat() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Member"))?;
    pair(&owner, &peer)?;
    let (_hub, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let g = &owner.create_group(Some("Updates"), &[peer.account.id])?;
    join(&mut owner, &mut peer, g)?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
    let destination = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    owner.post_group_bot(&session, &destination, "order.1", "Received")?;
    transfer(&owner, &peer, g)?;
    let id = peer
        .db
        .query_row(
            "SELECT id FROM group_messages WHERE group_id=? AND sender=?",
            params![g, bot.to_string()],
            |r| r.get::<_, String>(0),
        )?
        .parse()?;
    let target = MessageRef { sender: bot, id };
    for _ in 0..2 {
        peer.group_reaction(g, target, Some("👍".into()), Target::Message)?;
        transfer(&peer, &owner, g)?;
    }
    let (frame, group) = owner.next_feedback(bot, true)?.unwrap();
    assert!(group);
    assert_eq!(frame["requestId"], "order.1");
    assert_eq!(frame["messageId"], json!(id));
    assert_eq!(frame["emoji"], "👍");
    assert_eq!(frame.as_object().unwrap().len(), 9);
    assert!(!frame.to_string().contains(&peer.account.id.to_string()));
    assert!(owner.next_bot_event(bot)?.is_none());
    let event = from_value(frame["eventId"].clone())?;
    assert!(
        owner
            .reply_bot_event(bot, event, "bad", "No grant", session.generation)
            .is_err()
    );
    owner.ack_bot_event(bot, event, session.generation)?;
    assert!(owner.next_feedback(bot, true)?.is_none());
    for select in [true, false] {
        let request = Uuid::new_v4();
        for _ in 0..2 {
            peer.select_group_reaction(
                g,
                target,
                Some("🎉".into()),
                Target::Message,
                crate::store::reactions::Selection {
                    selected: Some(select),
                    request: Some(request),
                },
            )?;
            transfer(&peer, &owner, g)?;
        }
        let (event, group) = owner.next_feedback(bot, true)?.unwrap();
        assert!(group);
        assert_eq!(event["emoji"], json!(select.then_some("🎉")));
        assert_eq!(event["previousEmoji"], json!((!select).then_some("🎉")));
        assert_eq!(event["requestId"], "order.1");
        assert_eq!(event["senderId"], frame["senderId"]);
        assert!(!event.to_string().contains(&request.to_string()));
        owner.ack_bot_event(
            bot,
            from_value(event["eventId"].clone())?,
            session.generation,
        )?;
        assert!(owner.next_feedback(bot, true)?.is_none());
    }
    peer.group_reaction(g, target, None, Target::Message)?;
    transfer(&peer, &owner, g)?;
    let (removed, _) = owner.next_feedback(bot, true)?.unwrap();
    assert_eq!(removed["previousEmoji"], "👍");
    assert!(removed["emoji"].is_null());
    owner.remove_group(g, peer.account.id)?;
    assert!(owner.next_feedback(bot, true)?.is_none());
    // A pre-upgrade post has no request mapping. The original message
    // still identifies it, even when reacted to by the creator.
    owner.db.execute("DELETE FROM bot_message_requests", [])?;
    owner.group_reaction(g, target, Some("🔥".into()), Target::Message)?;
    let (legacy, _) = owner.next_feedback(bot, true)?.unwrap();
    assert!(legacy.get("requestId").is_none());
    assert_eq!(legacy["messageId"], json!(id));
    assert_eq!(legacy["chatId"], frame["chatId"]);
    assert_ne!(legacy["senderId"], frame["senderId"]);
    owner.remove_group(g, bot)?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    owner.group_reaction(g, target, None, Target::Message)?;
    assert!(owner.next_feedback(bot, true)?.is_none());
    Ok(())
}

#[tokio::test]
async fn bot_posts_replicate_with_attribution_and_gate_older_peers() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Peer"))?;
    pair(&owner, &peer)?;
    let (hub, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let g = &owner.create_group(Some("Updates"), &[peer.account.id])?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
    let db = Shared::new(Store::open(&path, None)?);
    hub.attach(&db).await?;
    // Even pending members must support the new signed post variant.
    assert_eq!(owner.posting_peers(g)?, vec![peer.account.id]);
    assert!(db.require_group_posting(g.clone()).await.is_err());
    let destination = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    transfer_signal(&mut owner, &peer, g)?;
    peer.respond_group(g, true)?;
    let mut old = peer
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.joins())
        .unwrap()
        .hello;
    old.bot_posts = false;
    assert!(owner.group_summary(peer.account.id, &old).is_err());
    transfer_signal(&mut peer, &owner, g)?;
    let send = || owner.post_group_bot(&session, &destination, "order", "Received");
    send()?;
    transfer(&owner, &peer, g)?;
    let reader = Shared::new(Store::open(&root.path().join("peer"), None)?);
    let page = reader
        .group_action(
            peer.test_device()?,
            crate::store::group_device::Action::Sync { after: 0 },
        )
        .await?;
    assert!(!page.to_string().contains(&destination));
    assert!(
        page["groups"][0]["group"]["members"][2]["bot"]
            .get("posting")
            .is_none()
    );
    let msg = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["sender"] == json!(bot))
        .unwrap();
    assert_eq!(msg["botAuthorName"], "Scout");
    assert_eq!(msg["body"], "Received");
    let target = MessageRef {
        sender: bot,
        id: from_value(msg["id"].clone())?,
    };
    peer.send_group(g, Uuid::new_v4(), "Thanks", Some(target), None)?;
    transfer(&peer, &owner, g)?;
    assert_eq!(owner.next_bot_event(bot)?.unwrap()["kind"], "reply");
    owner.group_delete(g, target, true)?;
    send()?;
    assert!(owner.group_source(g, target).is_err());
    owner.remove_group(g, bot)?;
    transfer(&owner, &peer, g)?;
    assert!(peer.group_source(g, target).is_err());
    old.signal = None;
    let mut legacy = peer.group_summary(owner.account.id, &old)?;
    if let Summary::Progress { bot_posts, .. } = &mut legacy {
        *bot_posts = false;
    }
    assert!(owner.group_batch(g, peer.account.id, legacy).is_err());
    Ok(())
}

#[tokio::test]
async fn restricted_bot_only_receives_new_signed_group_mentions_and_replies() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let mut human = Store::open(&root.path().join("human"), Some("Scout"))?;
    pair(&owner, &human)?;
    let (registry, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let me = owner.account.id;
    let group = owner.create_group(None, &[human.account.id])?;
    let g = &group;
    join(&mut owner, &mut human, g)?;
    assert!(owner.add_group(g, &[bot]).is_err());
    assert!(human.confirm_group_bot(g, bot, Uuid::new_v4()).is_err());
    owner.send_group(g, Uuid::new_v4(), "old private text", None, None)?;
    let old = owner
        .db
        .query_row("SELECT id FROM group_messages WHERE group_id=?", [g], |r| {
            r.get::<_, String>(0)
        })?
        .parse()?;
    let request = Uuid::new_v4();
    let phone = owner.test_device()?;
    let db = Shared::new(Store::open(&path, None)?);
    let hub = owner.bots.clone().unwrap();
    hub.attach(&db).await?;
    // No capability probe available: the device action must fail closed.
    assert!(
        db.add_group_bot(
            phone,
            bot,
            g.clone(),
            request,
            owner.bot_access_revision(bot)?
        )
        .await
        .is_err()
    );
    assert!(!owner.group_has_bot_history(g)?);
    owner.block_bot(bot, true)?;
    assert!(owner.confirm_group_bot(g, bot, request).is_err());
    owner.block_bot(bot, false)?;
    owner.confirm_group_bot(g, bot, request)?;
    owner.confirm_group_bot(g, bot, request)?;
    assert_eq!(count(&owner, g)?, 2);
    assert!(!member(&owner.db, g, bot)?);
    assert!(owner.group_jobs()?.iter().all(|job| job.peer != bot));
    transfer(&owner, &human, g)?;
    assert!(!human.has_bot_contact(bot)?);
    let reader = Shared::new(Store::open(&root.path().join("human"), None)?);
    let sync =
        |token| reader.group_action(token, crate::store::group_device::Action::Sync { after: 0 });
    let page = sync(human.test_device()?).await?;
    assert_eq!(
        page["groups"][0]["group"]["members"][2]["bot"]["assigned"],
        false
    );
    assert_eq!(page["messages"][1]["botNoticeId"], json!(bot));
    let old_revision = page["groups"][0]["group"]["botAccessRevision"]
        .as_str()
        .unwrap()
        .to_string();
    registry.admin(
        "edit",
        json!({"id":bot,"name":"Trek","description":"Test","photo":photo(6)?}),
        &[me],
    )?;
    registry.admin(
        "assign",
        json!({"id":bot,"people":[me],"assigned":false}),
        &[me],
    )?;
    owner.sync_bots()?;
    transfer(&owner, &human, g)?;
    let page = sync(human.test_device()?).await?;
    assert_eq!(page["groups"][0]["group"]["members"][2]["name"], "Trek");
    assert_eq!(human.group_bot_photo(bot)?.unwrap().1, photo(6)?.unwrap());
    assert_eq!(count(&human, g)?, 2);
    assert!(owner.confirm_group_bot(g, bot, Uuid::new_v4()).is_err());
    let mention =
        |id: EndpointId| from_value::<Mention>(json!({"id":id,"start":0,"length":5})).unwrap();
    let text = |id: EndpointId| crate::store::Outgoing {
        voice_transcript_revision: None,
        body: "Scout hello".into(),
        mentions: vec![mention(id)],
        reply_to: Some(MessageRef {
            sender: me,
            id: old,
        }),
        image: None,
    };
    owner.submit_content(g, Uuid::new_v4(), text(human.account.id), Kind::Message)?;
    owner.edit_group_text(g, old, "Scout edited secret", 0, vec![mention(bot)])?;
    human.send_group(g, Uuid::new_v4(), "Scout", None, None)?;
    transfer(&human, &owner, g)?;
    assert!(owner.next_bot_event(bot)?.is_none());
    let op = Uuid::new_v4();
    human.submit_content(g, op, text(bot), Kind::Message)?;
    human.submit_content(g, op, text(bot), Kind::Message)?;
    transfer(&human, &owner, g)?;
    let first = owner.next_bot_event(bot)?.unwrap();
    assert_eq!(first["kind"], "mention");
    assert_eq!(first["text"], "Scout hello");
    assert!(!first.to_string().contains("secret") && !first.to_string().contains("private"));
    assert!(
        !first.to_string().contains(g)
            && !first.to_string().contains(&human.account.id.to_string())
    );
    let event = from_value(first["eventId"].clone())?;
    drop(db);
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(hub);
    owner.sync_bots()?;
    assert_eq!(owner.next_bot_event(bot)?.unwrap(), first);
    let answer = owner.reply_bot_event(bot, event, "one", "Hello!", 1)?;
    assert_eq!(
        answer,
        owner.reply_bot_event(bot, event, "one", "Hello!", 1)?
    );
    owner.ack_bot_event(bot, event, 1)?;
    assert!(owner.next_bot_event(bot)?.is_none());
    transfer(&owner, &human, g)?;
    let target = MessageRef {
        sender: bot,
        id: answer,
    };
    assert_eq!(human.group_source(g, target)?["body"], "Hello!");
    human.send_group(g, Uuid::new_v4(), "Thanks", Some(target), None)?;
    transfer(&human, &owner, g)?;
    let second = owner.next_bot_event(bot)?.unwrap();
    assert_eq!(second["kind"], "reply");
    assert_eq!(second["text"], "Thanks");
    human.submit_content(g, Uuid::new_v4(), text(bot), Kind::Message)?;
    owner.remove_group(g, bot)?;
    assert!(owner.next_bot_event(bot)?.is_none());
    assert!(
        owner
            .reply_bot_event(
                bot,
                from_value(second["eventId"].clone())?,
                "two",
                "late",
                1
            )
            .is_err()
    );
    registry.admin(
        "assign",
        json!({"id":bot,"people":[me],"assigned":true}),
        &[me],
    )?;
    owner.sync_bots()?;
    assert!(owner.confirm_group_bot(g, bot, request).is_err());
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    transfer(&owner, &human, g)?;
    transfer(&human, &owner, g)?;
    let stale = json!({"action":"send","group":g,"submissionId":Uuid::new_v4(),
        "body":"Scout hello","mentions":[mention(bot)],"botAccessRevision":old_revision});
    assert!(
        reader
            .group_action(human.test_device()?, from_value(stale.clone())?)
            .await
            .is_err()
    );
    owner.send_group(g, Uuid::new_v4(), "Old reply", Some(target), None)?;
    assert!(owner.next_bot_event(bot)?.is_none());
    owner.submit_content(g, Uuid::new_v4(), text(bot), Kind::Message)?;
    let queued = owner.next_bot_event(bot)?.unwrap();
    assert_eq!(queued["kind"], "mention");
    owner.group_edit(
        g,
        from_value(queued["messageId"].clone())?,
        "No longer asking",
        0,
    )?;
    assert!(owner.next_bot_event(bot)?.is_none());
    owner.group_delete(g, target, true)?;
    transfer(&owner, &human, g)?;
    assert!(human.group_source(g, target).is_err());
    Ok(())
}

#[test]
fn pilot_group_cleanup_requires_isolation_and_preserves_unrelated_history() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let (_, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let pilot = owner.create_group(Some(&format!("Bot pilot {}", Uuid::new_v4())), &[])?;
    let real = owner.create_group(Some("Real"), &[])?;
    owner.send_group(&real, Uuid::new_v4(), "Keep", None, None)?;
    owner.confirm_group_bot(&pilot, bot, Uuid::new_v4())?;
    owner.send_group(&pilot, Uuid::new_v4(), "Test", None, None)?;
    let tx = owner.db.unchecked_transaction()?;
    assert!(owner.purge_pilot_group(&real, bot).is_err());
    owner.purge_pilot_group(&pilot, bot)?;
    assert!(owner.joined(&pilot).is_err());
    assert_eq!(count(&owner, &pilot)?, 0);
    assert_eq!(count(&owner, &real)?, 1);
    assert!(!owner.group_has_bot_history(&pilot)?);
    tx.rollback()?;
    assert_eq!(count(&owner, &pilot)?, 2);
    Ok(())
}

#[test]
fn bot_access_limits_existing_seats_and_does_not_replay_after_reenable() -> Result<()> {
    use serde_json::{from_value, json};

    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let (hub, bot, token) = assigned_group_bot(&mut owner, root.path())?;
    let connect = || hub.authenticate(&token, "direct").unwrap();
    let first = connect();
    let keep = owner.create_group(Some("Selected"), &[])?;
    let stop = owner.create_group(Some("Other"), &[])?;
    let add = |g: &str| -> Result<_> {
        owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
        let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
        Ok((
            grant,
            owner.set_group_posting(g, bot, grant, true, None)?.unwrap(),
        ))
    };
    let (_, allowed) = add(&keep)?;
    let (grant, denied) = add(&stop)?;
    owner.submit(bot, Uuid::new_v4(), "Before".into(), None)?;
    assert!(owner.next_worker_event(bot)?.is_some());
    let selected = |revision| {
        from_value(json!({"revision":revision, "directMessages":false,
        "ownerAlerts":false, "groupMode":"selected","groups":[keep]}))
    };
    let edited = hub.set_access(bot, selected(0)?)?;
    assert!(!first.valid());
    assert!(hub.set_access(bot, selected(0)?).is_err());
    let worker = connect();
    assert_eq!(hub.set_access(bot, selected(1)?)?, edited);
    assert!(worker.valid());
    owner.sync_bots()?;
    assert!(owner.next_worker_event(bot)?.is_none());
    assert!(
        owner
            .submit(bot, Uuid::new_v4(), "Private".into(), None)
            .is_err()
    );
    assert!(owner.notify_bot_owner(&worker, "private", "Alert").is_err());
    assert!(
        owner
            .post_group_bot(&worker, &denied, "wrong", "Blocked")
            .is_err()
    );
    owner.post_group_bot(&worker, &allowed, "right", "Allowed")?;
    owner.set_group_posting(&stop, bot, grant, false, Some(&denied))?;
    assert!(
        owner
            .set_group_posting(&stop, bot, grant, true, None)
            .is_err()
    );
    let next = owner.create_group(Some("Unselected"), &[])?;
    assert!(owner.confirm_group_bot(&next, bot, Uuid::new_v4()).is_err());
    assert!(!hub.permits_group(bot, SecretKey::generate().public(), &keep)?);

    // Miss a policy change entirely in this archive. Re-enabling an old
    // group or DM scope must not make earlier events readable again.
    owner.submit_content(
        &keep,
        Uuid::new_v4(),
        crate::store::Outgoing {
            voice_transcript_revision: None,
            body: "Scout hello".into(),
            mentions: vec![from_value(json!({"id":bot,"start":0,"length":5}))?],
            reply_to: None,
            image: None,
        },
        Kind::Message,
    )?;
    assert_eq!(
        owner.next_worker_event(bot)?.unwrap()["destinationId"],
        allowed
    );
    hub.set_access(
        bot,
        from_value(json!({"revision":1,"directMessages":false,
        "ownerAlerts":true,"groupMode":"none","groups":[]}))?,
    )?;
    let alerts_only = connect();
    owner.notify_bot_owner(&alerts_only, "allowed", "Alert")?;
    assert!(
        owner
            .post_group_bot(&alerts_only, &allowed, "blocked", "No")
            .is_err()
    );
    hub.set_access(bot, selected(2)?)?;
    let _fresh = connect();
    assert!(owner.next_worker_event(bot)?.is_none());
    Ok(())
}

#[test]
fn bot_event_destination_is_bound_at_enqueue_and_checked_on_redelivery() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let (hub, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let g = &owner.create_group(Some("Test"), &[])?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let (grant, _) = owner.posting_seat(g, bot)?.unwrap();
    let mention = |s: &mut Store| {
        s.submit_content(
            g,
            Uuid::new_v4(),
            crate::store::Outgoing {
                voice_transcript_revision: None,
                body: "Scout hello".into(),
                mentions: vec![from_value(json!({"id":bot,"start":0,"length":5}))?],
                reply_to: None,
                image: None,
            },
            Kind::Message,
        )
    };
    mention(&mut owner)?;
    let first = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    let before = owner.next_worker_event(bot)?.unwrap();
    assert!(before.get("destinationId").is_none());
    owner.ack_bot_event(
        bot,
        from_value(before["eventId"].clone())?,
        session.generation,
    )?;

    mention(&mut owner)?;
    let event = owner.next_worker_event(bot)?.unwrap();
    assert_eq!(event["destinationId"], first);
    let base = owner.next_bot_event(bot)?.unwrap();
    assert!(base.get("destinationId").is_none());
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(hub.clone());
    owner.sync_bots()?;
    assert_eq!(owner.next_worker_event(bot)?.unwrap(), event);
    owner.set_group_posting(g, bot, grant, false, Some(&first))?;
    assert_eq!(owner.next_worker_event(bot)?.unwrap(), base);
    let second = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    assert_ne!(first, second);
    assert_eq!(owner.next_worker_event(bot)?.unwrap(), base);
    let id = from_value(base["eventId"].clone())?;
    owner.reply_bot_event(bot, id, "retry", "Hello", session.generation)?;
    owner.ack_bot_event(bot, id, session.generation)?;
    mention(&mut owner)?;
    assert_eq!(
        owner.next_worker_event(bot)?.unwrap()["destinationId"],
        second
    );

    // Reopen as an older archive containing an event with no recorded grant.
    owner
        .db
        .execute_batch("ALTER TABLE group_bot_triggers DROP COLUMN destination;")?;
    drop(owner);
    let mut owner = Store::open(&path, None)?;
    owner.bots = Some(hub);
    owner.sync_bots()?;
    assert!(
        owner
            .next_worker_event(bot)?
            .unwrap()
            .get("destinationId")
            .is_none()
    );
    Ok(())
}

#[test]
fn bot_delivery_and_reply_rights_never_follow_a_rejoining_human() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut human = Store::open(&root.path().join("human"), Some("Human"))?;
    let (_, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let id = human.account.id;
    pair(&owner, &human)?;
    let g = owner.create_group(Some("Test"), &[id])?;
    join(&mut owner, &mut human, &g)?;
    owner.confirm_group_bot(&g, bot, Uuid::new_v4())?;
    transfer(&owner, &human, &g)?;
    let message = || crate::store::Outgoing {
        voice_transcript_revision: None,
        body: "Scout hello".into(),
        mentions: vec![from_value(json!({"id":bot,"start":0,"length":5})).unwrap()],
        reply_to: None,
        image: None,
    };
    human.submit_content(&g, Uuid::new_v4(), message(), Kind::Message)?;
    transfer(&human, &owner, &g)?;
    let old = from_value(owner.next_bot_event(bot)?.unwrap()["eventId"].clone())?;
    owner.remove_group(&g, id)?;
    transfer_signal(&mut owner, &human, &g)?;
    owner.add_group(&g, &[id])?;
    join(&mut owner, &mut human, &g)?;
    assert!(owner.next_bot_event(bot)?.is_none());
    assert!(
        owner
            .reply_bot_event(bot, old, "old", "No", session.generation)
            .is_err()
    );
    assert!(owner.ack_bot_event(bot, old, session.generation).is_err());
    human.submit_content(&g, Uuid::new_v4(), message(), Kind::Message)?;
    transfer(&human, &owner, &g)?;
    assert_ne!(owner.next_bot_event(bot)?.unwrap()["eventId"], json!(old));
    Ok(())
}

#[test]
fn bot_edit_alerts_survive_refresh_and_respect_retries_reads_and_membership() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Reader"))?;
    let mut late = Store::open(&root.path().join("late"), Some("New"))?;
    pair(&owner, &peer)?;
    pair(&owner, &late)?;
    let (_hub, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let g = &owner.create_group(Some("Sales"), &[peer.account.id])?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let grant = owner.posting_seat(g, bot)?.unwrap().0;
    let dest = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    join(&mut owner, &mut peer, g)?;
    let id = owner.post_group_bot(&session, &dest, "today", "First")?;
    transfer(&owner, &peer, g)?;
    let target = MessageRef { sender: bot, id };
    let pending = |s: &Store| -> Result<Option<i64>> {
        Ok(s.db.query_row(
            "SELECT entry FROM group_alerts JOIN push_jobs ON group_entry=entry WHERE message=?",
            [id.to_string()], |r| r.get(0)).optional()?)
    };
    for s in [&mut owner, &mut peer] {
        s.group_receipts(g, &[id], true, Default::default(), Default::default())?;
        s.test_device()?;
        s.db.execute(
            "INSERT INTO push_routes(device,route,credential)
             SELECT id,'dummy','test' FROM devices LIMIT 1",
            [],
        )?;
    }
    let update =
        |key, text, notify| owner.mutate_group_bot(&session, &dest, key, id, Some(text), notify);
    update("sale", "Second", true)?;
    let first = pending(&owner)?.unwrap();
    update("sale", "Second", true)?;
    assert!(matches!(
        update("sale", "Second", false)
            .unwrap_err()
            .downcast_ref::<Denied>(),
        Some(Denied::Conflict)
    ));
    assert_eq!(pending(&owner)?, Some(first));

    // Capture an old-format page, then let a silent refresh supersede it
    // while a capable peer is offline. Both must still get valid signatures.
    let hello = owner
        .group_jobs()?
        .into_iter()
        .find(|j| j.peer == peer.account.id && !j.hello.is_signal())
        .unwrap()
        .hello;
    let mut old = peer.group_summary(owner.account.id, &hello)?;
    if let Summary::Progress {
        bot_edit_alerts, ..
    } = &mut old
    {
        *bot_edit_alerts = false;
    }
    let (legacy, _) = owner.group_batch(g, peer.account.id, old)?;
    assert!(
        serde_json::to_value(&legacy.bot_edits[0])?["data"]
            .get("alert")
            .is_none()
    );
    update("refresh", "Second (refreshed)", false)?;
    assert_eq!(pending(&owner)?, Some(first));
    let (batch, _) = owner.group_batch(
        g,
        peer.account.id,
        peer.group_summary(owner.account.id, &hello)?,
    )?;
    peer.apply_group_batch(g, owner.account.id, batch.clone())?;
    let entry = pending(&peer)?.unwrap();
    let report = peer.group_source(g, target)?;
    assert_eq!(report["body"], "Second (refreshed)");
    assert_eq!(report["alertEntry"], entry);
    assert!(report["alertAt"].as_i64().is_some_and(|at| at > 0));
    peer.apply_group_batch(g, owner.account.id, batch)?;
    peer.apply_group_batch(g, owner.account.id, legacy)?;
    assert_eq!(pending(&peer)?, Some(entry));
    update("sale2", "Third", true)?;
    transfer(&owner, &peer, g)?;
    let current = pending(&peer)?.unwrap();
    assert!(current > entry);
    let alerted = peer.group_source(g, target)?["alertAt"].clone();
    peer.group_receipts(g, &[id], true, Default::default(), [(id, entry)].into())?;
    assert_eq!(pending(&peer)?, Some(current));
    peer.group_receipts(g, &[id], true, Default::default(), [(id, current)].into())?;
    assert_eq!(pending(&peer)?, None);
    update("refresh2", "Third (refreshed)", false)?;
    transfer(&owner, &peer, g)?;
    assert_eq!(pending(&peer)?, None);
    let refreshed = peer.group_source(g, target)?;
    assert_eq!(refreshed["alertAt"], alerted);
    assert_eq!(refreshed["alertEntry"], current);
    owner.add_group(g, &[late.account.id])?;
    join(&mut owner, &mut late, g)?;
    let report = late.group_source(g, target)?;
    assert_eq!(report["body"], "Third (refreshed)");
    assert!(report.get("alertEntry").is_none());
    assert!(report.get("alertAt").is_none());
    assert_eq!(count(&late, g)?, count(&peer, g)?);

    // This member receives another sale with an older, edit-only node.
    // Upgrading before the next silent refresh must not replay that alert.
    transfer(&owner, &peer, g)?;
    owner.mutate_group_bot(&session, &dest, "sale3", id, Some("Fourth"), true)?;
    let mut old = serde_json::to_value(late.group_summary(owner.account.id, &hello)?)?;
    old["Progress"]
        .as_object_mut()
        .unwrap()
        .remove("bot_edit_alerts");
    let (batch, _) = owner.group_batch(g, late.account.id, serde_json::from_value(old)?)?;
    late.apply_group_batch(g, owner.account.id, batch)?;
    assert_eq!(late.group_source(g, target)?["body"], "Fourth");
    owner.mutate_group_bot(
        &session,
        &dest,
        "refresh3",
        id,
        Some("Fourth (refreshed)"),
        false,
    )?;
    transfer(&owner, &late, g)?;
    let report = late.group_source(g, target)?;
    assert_eq!(report["body"], "Fourth (refreshed)");
    assert!(report.get("alertEntry").is_none());
    Ok(())
}

#[tokio::test]
async fn bot_posts_edit_and_delete_on_paired_devices_and_peers() -> Result<()> {
    use crate::store::group_device::Action;
    use serde_json::json;
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let mut owner = Store::open(&path, Some("Owner"))?;
    let mut peer = Store::open(&root.path().join("peer"), Some("Reader"))?;
    pair(&owner, &peer)?;
    let (_hub, session) = test_group_bot(&mut owner, root.path())?;
    let bot = session.id;
    let g = &owner.create_group(Some("Daily"), &[peer.account.id])?;
    owner.confirm_group_bot(g, bot, Uuid::new_v4())?;
    let grant = owner.posting_seat(g, bot)?.unwrap().0;
    let dest = owner.set_group_posting(g, bot, grant, true, None)?.unwrap();
    join(&mut owner, &mut peer, g)?;
    let id = owner.post_group_bot(&session, &dest, "today", "First")?;
    transfer(&owner, &peer, g)?;
    peer.group_receipts(g, &[id], true, Default::default(), Default::default())?;
    let db = Shared::new(Store::open(&root.path().join("peer"), None)?);
    let sync = |device, after| db.group_action(device, Action::Sync { after });
    let devices = [peer.test_device()?, peer.test_device()?];
    let mut cursors = [0; 2];
    for (device, cursor) in devices.iter().zip(&mut cursors) {
        let page = sync(device.clone(), 0).await?;
        *cursor = page["cursor"].as_i64().unwrap();
    }
    let update = |key: &str, text: Option<&str>| {
        owner.mutate_group_bot(&session, &dest, key, id, text, false)
    };
    let hello = owner
        .group_jobs()?
        .into_iter()
        .find(|j| j.peer == peer.account.id && !j.hello.is_signal())
        .unwrap()
        .hello;
    let summary = || peer.group_summary(owner.account.id, &hello);
    let downgrade = || -> Result<()> {
        let mut old = summary()?;
        if let Summary::Progress { bot_edit_clock, .. } = &mut old {
            *bot_edit_clock = None;
        }
        let (batch, _) = owner.group_batch(g, peer.account.id, old)?;
        assert!(batch.bot_edits.is_empty());
        Ok(())
    };
    let blocked = || {
        assert!(matches!(
            update("edit", Some("Second"))
                .unwrap_err()
                .downcast_ref::<Denied>(),
            Some(Denied::BotEditUnsupported)
        ));
    };
    owner.reset_group_jobs()?;
    blocked();
    transfer(&owner, &peer, g)?;
    downgrade()?;
    blocked();
    transfer(&owner, &peer, g)?;
    assert!(update("today", None).is_err());
    update("edit", Some("Second"))?;
    let (late, _) = owner.group_batch(g, peer.account.id, summary()?)?;
    assert_eq!(late.bot_edits.len(), 1);
    let mut damaged = late.clone();
    damaged.bot_edits[0].signature = SecretKey::generate().sign(b"bad signature");
    assert!(
        peer.apply_group_batch(g, owner.account.id, damaged)
            .is_err()
    );
    update("next", Some("Third"))?;
    downgrade()?;
    update("edit", Some("Second"))?;
    assert!(update("edit", Some("Conflict")).is_err());
    transfer(&owner, &peer, g)?;
    peer.apply_group_batch(g, owner.account.id, late.clone())?;
    for (device, cursor) in devices.iter().zip(&mut cursors) {
        let page = sync(device.clone(), *cursor).await?;
        let rows = page["messages"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], json!(id));
        assert_eq!(rows[0]["body"], "Third");
        assert_eq!(rows[0]["botAuthorName"], "Scout");
        assert!(page["unreadByPeer"].get(g).is_none());
        assert!(rows[0].get("alertAt").is_none());
        assert!(rows[0]["editedAt"].as_i64() > rows[0]["createdAt"].as_i64());
        *cursor = page["cursor"].as_i64().unwrap();
    }
    // Both devices should surface the same alert for a previously read post.
    owner.mutate_group_bot(&session, &dest, "notify", id, Some("Fourth"), true)?;
    transfer(&owner, &peer, g)?;
    let alert = peer.group_source(g, MessageRef { sender: bot, id })?;
    assert!(alert["alertAt"].is_i64());
    for (device, cursor) in devices.iter().zip(&mut cursors) {
        let page = sync(device.clone(), *cursor).await?;
        assert_eq!(page["unreadByPeer"][g], 1);
        assert_eq!(page["messages"][0]["alertAt"], alert["alertAt"]);
        assert_eq!(page["messages"][0]["alertEntry"], alert["alertEntry"]);
        *cursor = page["cursor"].as_i64().unwrap();
    }
    downgrade()?;
    update("remove", None)?;
    update("remove", None)?;
    update("next", Some("Third"))?;
    assert!(matches!(
        update("again", None).unwrap_err().downcast_ref::<Denied>(),
        Some(Denied::BotPostMissing)
    ));
    assert_eq!(owner.post_group_bot(&session, &dest, "today", "First")?, id);
    transfer(&owner, &peer, g)?;
    peer.apply_group_batch(g, owner.account.id, late)?;
    for store in [&owner, &peer] {
        assert!(
            store
                .group_source(g, MessageRef { sender: bot, id })
                .is_err()
        );
        assert_eq!(
            store.db.query_row(
                "SELECT count(*) FROM group_changes WHERE id=?",
                [id.to_string()],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
    }
    for (device, cursor) in devices.into_iter().zip(cursors) {
        let page = sync(device, cursor).await?;
        assert_eq!(page["messages"], json!([]));
        assert_eq!(page["deletions"][0]["id"], json!(id));
    }
    Ok(())
}

#[path = "group_ui_tests.rs"]
mod group_ui;

#[tokio::test]
async fn group_creation_with_bots_is_scoped_atomic_and_retry_safe() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let dir = tempfile::tempdir()?;
    let mut owner = Store::open(&dir.path().join("Owner"), Some("Owner"))?;
    owner
        .db
        .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
    let (hub, bot, secret) = assigned_group_bot(&mut owner, dir.path())?;
    let unrelated = owner.create_group(Some("Unrelated"), &[])?;
    let policy = hub.set_access(
        bot,
        from_value(json!({
            "revision":0,"groupMode":"none","groups":[],"ownerAlerts":true,
            "ownerVoice":true,"directMessages":true,"personalApps":true
        }))?,
    )?;
    owner.sync_bots()?;
    let worker = hub.authenticate(&secret, "direct").unwrap();
    let phone = owner.test_device()?;
    let laptop = owner.test_device()?;
    let contact = to_value(owner.contacts()?)?[0]["bot"].clone();
    assert_eq!(contact["groupCreation"], "approve");
    let pick = json!({"id":bot,"accessRevision":contact["accessRevision"],
        "operator":contact["operator"],"profileVersion":contact["groupCreationVersion"],"allowGroup":true,"allowUpdates":true});
    let request = json!({"action":"createWithBots","members":[],"title":"Dinner",
        "bots":[pick],"requestId":Uuid::new_v4()});
    let db = Shared::new(owner);
    let submit = async |req| db.group_action(phone.clone(), from_value(req)?).await;
    let mut stale = request.clone();
    stale["bots"][0]["profileVersion"] = json!(999);
    assert!(submit(stale).await.is_err());
    hub.rename("Renamed".to_owned())?;
    assert!(submit(request.clone()).await.is_err());
    hub.rename("Operator".to_owned())?;
    let mut missing = request.clone();
    missing["bots"][0]
        .as_object_mut()
        .unwrap()
        .remove("allowUpdates");
    assert!(submit(missing).await.is_err());
    let mut unapproved = request.clone();
    unapproved["bots"][0]["allowGroup"] = json!(false);
    assert!(submit(unapproved).await.is_err());
    assert_eq!(hub.access(bot)?, policy);
    let first = submit(request.clone()).await?;
    let g = first["id"].as_str().unwrap();
    assert!(first["group"]["botAccessRevision"].is_string());
    let destination = &first["group"]["members"][1]["bot"]["posting"]["destinationId"];
    assert!(destination.is_string());
    assert_eq!(submit(request.clone()).await?, first);
    let mut changed = request.clone();
    changed["title"] = json!("Another name");
    assert!(submit(changed).await.is_err());
    let new_policy = hub.access(bot)?;
    assert_eq!(new_policy.groups, [g]);
    assert!(!hub.permits_group(bot, hub.owner(), &unrelated)?);
    assert!(
        new_policy.personal_apps
            && new_policy.owner_voice
            && new_policy.owner_alerts
            && worker.valid()
    );
    assert!(hub.set_access(bot, policy).is_err());
    let mut next = request.clone();
    next["requestId"] = json!(Uuid::new_v4());
    next["bots"][0]["allowUpdates"] = json!(false);
    let second = submit(next).await?;
    assert!(second["group"]["members"][1]["bot"]["posting"]["destinationId"].is_null());
    let sync = db
        .group_action(laptop, from_value(json!({"action":"sync","after":0}))?)
        .await?;
    let groups = sync["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    assert!(groups.contains(&first) && groups.contains(&second));
    assert_eq!(sync["messages"].as_array().unwrap().len(), 3); // seats and consent notices only
    assert_eq!(hub.access(bot)?.groups.len(), 2);
    let grant_group = g.to_owned();
    db.run(move |s| s.remove_group(&grant_group, bot)).await?;
    let replay = submit(request).await?;
    assert_eq!(replay["group"]["members"].as_array().unwrap().len(), 1);
    Ok(())
}

#[test]
fn interrupted_group_creation_cannot_extend_authority_on_restart() -> Result<()> {
    use serde_json::{from_value, json};
    let dir = tempfile::tempdir()?;
    let mut owner = Store::open(&dir.path().join("Owner"), Some("Owner"))?;
    let (hub, bot, _) = assigned_group_bot(&mut owner, dir.path())?;
    let keep = owner.create_group(Some("Keep"), &[])?;
    hub.set_access(
        bot,
        from_value(json!({"revision":0,"groupMode":"selected",
        "groups":[keep],"directMessages":true,"ownerAlerts":false}))?,
    )?;
    owner.sync_bots()?;
    let pick = from_value(
        json!({"id":bot,"accessRevision":owner.bot_access_revision(bot)?,
        "operator":"Operator","profileVersion":hub.profile(bot)?.unwrap().version,"allowGroup":true,"allowUpdates":false}),
    )?;
    // Fail the archive COMMIT after the reservation is durable. Simulate
    // termination before the normal cleanup, then reopen both databases.
    let tx = owner.db.unchecked_transaction()?;
    let id = owner.insert_group(Some("Interrupted"), &[], None)?;
    tx.execute_batch("CREATE TABLE fail_commit(id TEXT REFERENCES group_chats(id) DEFERRABLE INITIALLY DEFERRED);
                    INSERT INTO fail_commit VALUES('missing');")?;
    assert!(
        hub.commit_initial_bots(tx, owner.account.id, &id, &[pick])
            .is_err()
    );
    assert_eq!(hub.access(bot)?.groups.len(), 2);
    assert!(owner.joined(&id).is_err());
    drop(owner);
    drop(hub);
    let mut owner = Store::open(&dir.path().join("Owner"), None)?;
    let hub = crate::bots::Hub::open(dir.path(), owner.account.id, "Operator", vec![])?;
    owner.bots = Some(hub.clone());
    owner.sync_bots()?;
    assert_eq!(hub.access(bot)?.groups, [keep]);
    assert!(owner.joined(&id).is_err());
    Ok(())
}

#[tokio::test]
async fn group_bot_typing_expires_with_the_pending_event_and_lease() -> Result<()> {
    use serde_json::{from_value, json};
    use std::sync::Arc;
    let root = tempfile::tempdir()?;
    let mut owner = Store::open(&root.path().join("owner"), Some("Owner"))?;
    let (hub, session) = test_group_bot(&mut owner, root.path())?;
    let (bot, generation) = (session.id, session.generation);
    let group = owner.create_group(Some("Test"), &[])?;
    owner.confirm_group_bot(&group, bot, Uuid::new_v4())?;
    owner.submit_content(
        &group,
        Uuid::new_v4(),
        crate::store::Outgoing {
            voice_transcript_revision: None,
            body: "Scout hello".into(),
            mentions: vec![from_value(json!({"id":bot,"start":0,"length":5}))?],
            reply_to: None,
            image: None,
        },
        Kind::Message,
    )?;
    let event = from_value(owner.next_worker_event(bot)?.unwrap()["eventId"].clone())?;
    let db = Shared::new(owner);
    hub.attach(&db).await?;
    let first = Arc::new(crate::store::bot_messages::ActivityLease::default());
    let second = Arc::new(crate::store::bot_messages::ActivityLease::default());
    let check = |visible| {
        let group = group.clone();
        db.run(move |s| {
            let typing = s.group_typers()?;
            assert_eq!(
                typing
                    .members
                    .get(&group)
                    .is_some_and(|m| m.contains_key(&bot.to_string())),
                visible
            );
            assert_eq!(typing.remaining.contains_key(&group), visible);
            assert!(s.bot_typing.is_empty());
            Ok(())
        })
    };
    assert!(
        db.group_bot_progress(bot, Uuid::new_v4(), generation, true, first.clone())
            .await
            .is_err()
    );
    check(false).await?;
    db.group_bot_progress(bot, event, generation, true, first.clone())
        .await?;
    check(true).await?;
    db.group_bot_progress(bot, event, generation, false, first.clone())
        .await?;
    check(false).await?;
    db.group_bot_progress(bot, event, generation, true, first.clone())
        .await?;
    db.group_bot_progress(bot, event, generation, true, second.clone())
        .await?;
    db.group_bot_progress(bot, event, generation, false, first.clone())
        .await?;
    check(true).await?;
    drop(second);
    check(false).await?;
    db.group_bot_progress(bot, event, generation, true, first.clone())
        .await?;
    db.run(move |s| {
        s.ack_bot_event(bot, event, generation)?;
        Ok(())
    })
    .await?;
    check(false).await?;
    assert!(
        db.group_bot_progress(bot, event, generation, true, first)
            .await
            .is_err()
    );
    Ok(())
}

#[path = "group_reaction_tests.rs"]
mod group_reactions;
