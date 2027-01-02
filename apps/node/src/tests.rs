use crate::store::{Event, Store};
use anyhow::Result;
use iroh::SecretKey;
use uuid::Uuid;

#[test]
fn refuses_incompatible_archives_before_maintenance() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let identity = Store::open(&path, Some("Owner"))?.account.id;
    assert_eq!(Store::open(&path, None)?.account.id, identity);

    let db = rusqlite::Connection::open(path.join("node.sqlite"))?;
    db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA application_id=0")?;
    assert!(Store::open(&path, None).is_err());
    let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
    assert_eq!(mode, "delete");

    db.execute_batch(
        "PRAGMA application_id=0x50505052; CREATE TABLE pepper_passkey(credential BLOB)",
    )?;
    assert!(Store::open(&path, None).is_err());
    db.execute_batch("DROP TABLE pepper_passkey; CREATE TABLE pepper_devices(device BLOB)")?;
    assert!(Store::open(&path, None).is_err());
    db.execute_batch("DROP TABLE pepper_devices; DROP VIEW media_content;
        CREATE VIEW media_content AS SELECT unknown_media(hash,file_size) AS bytes FROM media_blobs")?;
    drop(db);
    assert!(Store::open(&path, None).is_err());
    Ok(())
}

#[test]
fn read_time_survives_offline_replay_and_is_scoped_to_the_recipient() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let path = root.path().join("reader");
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    let mut reader = Store::open(&path, Some("Reader"))?;
    let (a, b, c) = (
        author.account.id,
        reader.account.id,
        SecretKey::generate().public(),
    );
    author.peer(b, "Reader")?;
    author.peer(c, "Other")?;
    reader.peer(a, "Author")?;
    let first = author.submit(b, Uuid::new_v4(), "first".into(), None)?;
    reader.receive(a, &author.pending(b)?.unwrap())?;
    author.delivered(first.id)?;
    let at = first.created_at;
    let read = |ms| json!({"peer":a,"receipts":[{"id":first.id,"read":true,"readAt":ms}]});
    reader.device_activity("/v1/activity", read(at))?;
    drop(reader);
    let mut reader = Store::open(&path, None)?;
    reader.device_activity("/v1/activity", read(i64::MAX))?;
    assert!(reader.sync(0)?.messages[0].read_at.is_none());
    let wire = to_value(reader.next_activity(a)?.unwrap())?;
    assert_eq!(wire["receipts"][0]["readAt"], at);
    author.receive_activity(c, from_value(wire.clone())?)?;
    assert_eq!(author.sync(0)?.messages[0].status, "delivered");
    author.receive_activity(b, from_value(wire.clone())?)?;
    let page = author.sync(0)?;
    assert_eq!(page.messages[0].read_at, Some(at));
    author.receive_activity(b, from_value(wire)?)?;
    assert!(author.sync(page.cursor)?.messages.is_empty());
    let retry = reader.next_activity(a)?.unwrap();
    reader.activity_sent(a, retry)?;

    // An old reader device gets a node timestamp. An old receiving node
    // gets exactly its original receipt format and retains plain Read.
    let second = author.submit(b, Uuid::new_v4(), "second".into(), None)?;
    reader.receive(a, &author.pending(b)?.unwrap())?;
    reader.device_activity(
        "/v1/activity",
        json!({"peer":a,"receipts":[{"id":second.id,"read":true}]}),
    )?;
    let mut legacy = reader.next_activity(a)?.unwrap();
    assert!(to_value(&legacy)?["receipts"][0]["readAt"].is_i64());
    legacy.strip_read_times();
    assert_eq!(
        to_value(&legacy)?["receipts"],
        json!([{"id":second.id,"read":true}])
    );
    author.receive_activity(b, legacy)?;
    let plain = &author.sync(page.cursor)?.messages[0];
    assert_eq!(plain.status, "read");
    assert!(plain.read_at.is_none());
    Ok(())
}

#[test]
fn quick_reactions_balance_frequency_and_recency_without_repeating_defaults() -> Result<()> {
    use serde_json::json;
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("alice"), Some("Alice"))?;
    let me = a.account.id;
    let react = |a: &mut Store, emoji: &str| -> Result<()> {
        let note = a.submit(me, Uuid::new_v4(), "note".into(), None)?;
        a.device_activity(
            "/v1/activity",
            json!({"peer":me,"reaction":{"sender":me,"id":note.id,"emoji":emoji}}),
        )?;
        Ok(())
    };
    for emoji in ["🙏", "🙏", "🙏", "👍", "👍"] {
        react(&mut a, emoji)?;
    }
    assert_eq!(
        a.sync(0)?.quick_reactions,
        ["🙏", "👍", "❤️", "😁", "🎉", "🤯", "👎"]
    );
    react(&mut a, "👍")?;
    assert_eq!(
        a.sync(0)?.quick_reactions,
        ["👍", "🙏", "❤️", "😁", "🎉", "🤯", "👎"]
    );
    Ok(())
}

#[tokio::test]
async fn saved_preview_wakes_another_device_without_peer_activity() -> Result<()> {
    use crate::store::Shared;
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let mut store = Store::open(&root.path().join("alice"), Some("Alice"))?;
    let me = store.account.id;
    let phone = store.test_device()?;
    let desktop = store.test_device()?;
    let href = "https://x.com/example/status/123456789?Ow=ab_C-d&s=12";
    let id = store.submit(me, Uuid::new_v4(), href.into(), None)?.id;
    let db = Shared::new(store);
    let before = db.sync_device(desktop.clone(), 0, None).await?;
    assert!(
        before.can_saved_link_preview
            && before.can_social_link_preview
            && before.can_map_link_preview
            && before.can_public_link_preview
    );
    let card = json!({"href":href,"title":"Story"});
    let publish = json!({"peer":me,"linkPreview":{"id":id,"preview":card}});
    let write = |value| {
        let token = phone.clone();
        db.run(move |s| s.authorized_activity(&token, "/v1/activity", value))
    };
    assert!(
        write(json!({"peer":me,"typing":true,"linkPreview":publish["linkPreview"]}))
            .await
            .is_err()
    );
    assert!(
        write(json!({"peer":me,"receipts":[{"id":id,"read":true}]}))
            .await
            .is_err()
    );
    // The lookup omits share parameters. Only the exact saved URL can sync.
    let lookup = pepper_relays::social_preview_url(href).unwrap();
    assert_ne!(lookup, href);
    let changed = json!({"href":lookup,"title":"Story"});
    assert!(
        write(json!({"peer":me,"linkPreview":{"id":id,"preview":changed}}))
            .await
            .is_err()
    );
    write(publish.clone()).await?;
    let after = db.sync_device(desktop.clone(), before.cursor, None).await?;
    assert!(after.wake_revision > before.wake_revision);
    assert_eq!(after.messages.len(), 1);
    assert_eq!(to_value(&after.messages[0])?["linkPreview"], card);
    assert_eq!(after.unread_revision, before.unread_revision);
    write(json!({"peer":me,"linkPreview":{"id":id,"preview":null}})).await?;
    write(publish.clone()).await?;
    let removed = db.sync_device(desktop, after.cursor, None).await?;
    assert!(removed.messages[0].link_preview_removed && removed.messages[0].link_preview.is_none());
    db.run(move |s| {
        assert!(s.waiting()?.is_empty() && s.waiting_activity()?.is_empty());
        assert!(s.waiting_previews()?.is_empty() && !s.trusted(me)?);
        s.delete_message(from_value(json!({"sender":me,"id":id,"scope":"me"}))?)?;
        Ok(())
    })
    .await?;
    assert!(write(publish).await.is_err());
    Ok(())
}

#[test]
fn saved_messages_stay_out_of_peer_streams() -> Result<()> {
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
    let me = alice.account.id;
    let peer = SecretKey::generate().public();
    alice.peer(peer, "Bob")?;
    let id = alice.submit(me, Uuid::new_v4(), "private".into(), None)?.id;
    let target = crate::store::MessageRef { sender: me, id };
    let reaction = json!({"sender":me,"id":id,"emoji":"👍"});
    alice.device_activity("/v1/activity", json!({"peer":me,"reaction":reaction}))?;
    alice.edit_message(from_value(
        json!({"id":id,"body":"edited","expectedEditedAt":0}),
    )?)?;
    assert!(!alice.trusted(me)?);
    assert!(alice.waiting()?.is_empty());
    assert!(alice.waiting_activity()?.is_empty());
    assert!(alice.waiting_edits()?.is_empty());
    assert!(
        alice
            .submit(peer, Uuid::new_v4(), "leak".into(), Some(target))
            .is_err()
    );
    for update in [
        json!({"delete":target}),
        json!({"reactions":[{"reaction":reaction,"revision":1}]}),
        json!({"edit":{"id":id,"body":"changed","editedAt":1}}),
    ] {
        assert!(alice.receive_activity(peer, from_value(update)?).is_err());
    }
    let page = alice.sync(0)?;
    assert_eq!(page.messages[0].body, "edited");
    assert_eq!(page.contacts.len(), 1);
    alice.delete_message(from_value(json!({"sender":me,"id":id,"scope":"me"}))?)?;
    assert!(alice.waiting_deletes()?.is_empty());
    Ok(())
}

#[test]
fn contact_bio_is_bounded_and_survives_lost_acks_and_stale_delivery() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut a = Store::open(&root.path().join("a"), Some("Alex"))?;
    let mut b = Store::open(&root.path().join("b"), Some("Jo"))?;
    let (alex, jo) = (a.account.id, b.account.id);
    a.peer(jo, "Jo")?;
    b.peer(alex, "Alex")?;
    let edit =
        |a: &mut Store, bio: &str| a.device_activity("/v1/profile", serde_json::json!({"bio":bio}));
    assert!(edit(&mut a, &"🗺".repeat(161)).is_err());
    assert!(a.waiting_bios()?.is_empty());
    let bio = "🗺".repeat(160);
    assert_eq!(edit(&mut a, &bio)?["bio"], bio);
    let delayed = a.next_bio(jo)?.unwrap();
    let ack = a.next_bio(jo)?.unwrap();
    edit(&mut a, "")?;
    a.activity_sent(jo, ack)?;
    assert!(a.waiting_bios()?.contains(&jo));
    b.receive_activity(alex, a.next_bio(jo)?.unwrap())?;
    b.receive_activity(alex, delayed)?;
    assert!(b.sync(0)?.bios.is_empty());
    a.activity_sent(jo, a.next_bio(jo)?.unwrap())?;
    assert!(a.waiting_bios()?.is_empty());
    Ok(())
}

#[test]
fn rename_retry_survives_restart_and_out_of_order_delivery() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = root.path().join("alice");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
    let (from, to) = (alice.account.id, bob.account.id);
    let token = alice.test_device()?;
    // An invitation shared before the first edit can be accepted later.
    alice.rename(&token, "Ana".into())?;
    alice.peer(to, "Bob")?;
    bob.peer(from, "Alice")?;
    let delayed = alice.next_name(to)?.unwrap();
    let ack = alice.next_name(to)?.unwrap();
    alice.rename(&token, "Anna".into())?;
    alice.activity_sent(to, ack)?;
    drop(alice);
    let mut alice = Store::open(&a, None)?;
    assert!(alice.waiting_names()?.contains(&to));
    let latest = alice.next_name(to)?.unwrap();
    assert!(
        bob.receive_activity(
            SecretKey::generate().public(),
            alice.next_name(to)?.unwrap()
        )
        .is_err()
    );
    bob.receive_activity(from, latest)?;
    bob.receive_activity(from, delayed)?;
    assert_eq!(bob.sync(0)?.contacts[0].name, "Anna");
    alice.activity_sent(to, alice.next_name(to)?.unwrap())?;
    assert!(alice.waiting_names()?.is_empty());
    Ok(())
}

fn photo_bytes(seed: u8) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let pixels: Vec<_> = (0u32..384 * 384 * 3)
        .map(|i| (i.wrapping_mul(i.wrapping_add(u32::from(seed))) >> 5) as u8)
        .collect();
    jpeg_encoder::Encoder::new(&mut bytes, 80).encode(
        &pixels,
        384,
        384,
        jpeg_encoder::ColorType::Rgb,
    )?;
    Ok(bytes)
}

fn upload(bytes: &[u8]) -> crate::store::images::Upload {
    use base64::{Engine, engine::general_purpose::STANDARD};
    serde_json::from_value(
        serde_json::json!({"width":384,"height":384,"jpeg":STANDARD.encode(bytes)}),
    )
    .unwrap()
}

#[test]
fn album_caption_reactions_are_independent_across_devices_and_retries() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let path = root.path().join("reader");
    let mut author = Store::open(&root.path().join("author"), Some("Author"))?;
    let mut reader = Store::open(&path, Some("Reader"))?;
    let (a, b) = (author.account.id, reader.account.id);
    author.peer(b, "Reader")?;
    reader.peer(a, "Author")?;
    let phone = reader.test_device()?;
    let desktop = reader.test_device()?;
    let inbox = author.test_device()?;
    let album: Uuid = "bd0a888c-1cbe-8a20-9fe2-68c9d531af40".parse()?;
    let jpeg = photo_bytes(1)?;
    let mut send = |submission, reader: &mut Store| -> Result<Uuid> {
        let id = author
            .submit_message(b, submission, "Caption".into(), None, Some(upload(&jpeg)))?
            .id;
        reader.receive(a, &author.pending(b)?.unwrap())?;
        author.delivered(id)?;
        Ok(id)
    };
    let id = send(album, &mut reader)?;
    let single = send(Uuid::new_v4(), &mut reader)?;
    let before = reader.sync_device(&desktop, 0)?;
    assert!(before.supports_caption_reactions);
    let caption = |id: Uuid, emoji: Option<&str>| json!({"peer":a, "reaction":{"sender":a,"id":id,"emoji":emoji,"target":"caption"}});
    assert!(
        reader
            .authorized_activity(&phone, "/v1/activity", caption(single, Some("👍")))
            .is_err()
    );
    reader.authorized_activity(&phone, "/v1/activity", caption(id, Some("🙏")))?;
    let stale = reader.next_caption_reactions(a)?.unwrap();
    reader.authorized_activity(&phone, "/v1/activity", caption(id, Some("🔥")))?;
    reader.activity_sent(a, stale)?;
    // An unchanged legacy client can only update the photo.
    reader.authorized_activity(
        &phone,
        "/v1/activity",
        json!({"peer":a, "reaction":{"sender":a,"id":id,"emoji":"🔥"}}),
    )?;
    let sync = reader.sync_device(&desktop, before.cursor)?;
    assert_eq!(sync.messages.len(), 1);
    let message = to_value(&sync.messages[0])?;
    assert_eq!(message["reactions"]["mine"], "🔥");
    assert_eq!(message["captionReactions"]["mine"], "🔥");
    assert_eq!(sync.quick_reactions[0], "🔥");
    drop(reader);
    let mut reader = Store::open(&path, None)?;
    let ordinary = reader.next_activity(a)?.unwrap();
    assert!(
        to_value(&ordinary)?["reactions"][0]["reaction"]
            .get("target")
            .is_none()
    );
    author.receive_activity(b, from_value(to_value(&ordinary)?)?)?;
    reader.activity_sent(a, ordinary)?;
    assert!(reader.waiting_caption_reactions()?.contains(&a));
    let change = reader.next_caption_reactions(a)?.unwrap();
    author.receive_activity(b, from_value(to_value(&change)?)?)?;
    reader.activity_sent(a, change)?;
    assert!(reader.waiting_caption_reactions()?.is_empty());
    assert_eq!(author.sync_device(&inbox, 0)?.reaction_alerts.len(), 2);
    reader.authorized_activity(&desktop, "/v1/activity", caption(id, None))?;
    author.receive_activity(b, reader.next_caption_reactions(a)?.unwrap())?;
    let page = author.sync_device(&inbox, 0)?;
    let message = to_value(page.messages.iter().find(|m| m.id == id).unwrap())?;
    assert_eq!(message["reactions"]["theirs"], "🔥");
    assert!(message.get("captionReactions").is_none());
    assert_eq!(page.reaction_alerts.len(), 1);
    reader.authorized_activity(&desktop, "/v1/activity", caption(id, Some("❤️")))?;
    let pending = reader.next_caption_reactions(a)?.unwrap();
    reader.delete_message(from_value(json!({"id":id,"sender":a,"scope":"me"}))?)?;
    assert!(reader.waiting_caption_reactions()?.is_empty());
    author.delete_message(from_value(json!({"id":id,"sender":a,"scope":"everyone"}))?)?;
    author.receive_activity(b, pending)?;
    assert!(author.sync_device(&inbox, 0)?.reaction_alerts.is_empty());
    Ok(())
}

#[test]
fn photo_retries_preserve_bytes_and_reject_conflicts() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = root.path().join("alice");
    let b = root.path().join("bob");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let mut bob = Store::open(&b, Some("Bob"))?;
    let (from, to) = (alice.account.id, bob.account.id);
    alice.peer(to, "Bob")?;
    bob.peer(from, "Alice")?;
    let submission = Uuid::new_v4();
    let jpeg = photo_bytes(1)?;
    let other = photo_bytes(2)?;
    let send = |alice: &mut Store, bytes: &[u8]| {
        alice.submit_message(to, submission, "Caption".into(), None, Some(upload(bytes)))
    };
    let first = send(&mut alice, &jpeg)?;
    let wire = alice.pending(to)?.unwrap();
    assert!(
        bob.receive(from, crate::store::split_event(&wire)?.0)
            .is_err()
    );
    assert!(bob.receive(from, &wire[..wire.len() - 2]).is_err());
    assert_eq!(bob.sync(0)?.unread_count, 0);
    bob.receive(from, &wire)?;
    drop(alice);
    drop(bob);

    let mut alice = Store::open(&a, None)?;
    let mut bob = Store::open(&b, None)?;
    assert_eq!(alice.pending(to)?.unwrap(), wire);
    assert_eq!(send(&mut alice, &jpeg)?.id, first.id);
    assert!(send(&mut alice, &other).is_err());
    assert!(
        alice
            .submit(to, submission, "Caption".into(), None)
            .is_err()
    );
    assert_eq!(bob.receive(from, &wire)?, first.id);
    let mut conflict = wire[..wire.len() - jpeg.len()].to_vec();
    conflict.extend_from_slice(&other);
    assert!(bob.receive(from, &conflict).is_err());
    let page = bob.sync(0)?;
    assert_eq!(page.unread_count, 1);
    assert_eq!(page.messages[0].body, "Caption");
    assert_eq!(page.messages.len(), 1);
    Ok(())
}

#[test]
fn contact_claim_is_single_identity_scoped_and_separate_from_device_tokens() -> Result<()> {
    use crate::store::ContactState::{Pending, Rejected};

    let root = tempfile::tempdir()?;
    let a = root.path().join("alice");
    let b = root.path().join("bob");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let id = alice.account.id;
    let mut bob = Store::open(&b, Some("Bob"))?;
    let remote = bob.account.id;
    assert_eq!(alice.account.id, id);
    let contact = alice.contact_invite()?;
    assert!(alice.authorize(&contact.code).is_err());
    assert!(alice.request_contact(id, &contact.code, "self").is_err());
    {
        let secret = alice.test_device()?;
        bob.request_contact(id, &secret, "Alice")?;
        let proof = bob.contact_request(id)?.unwrap().proof;
        assert_eq!(alice.claim_contact(remote, proof, "Bob", None)?, Rejected);
        bob.finish_contact(id, proof, false)?;
    }
    bob.request_contact(id, &contact.code, "Alice")?;
    let proof = bob.contact_request(id)?.unwrap().proof;
    assert_eq!(alice.claim_contact(remote, proof, "Bob", None)?, Pending);
    assert_eq!(
        alice.claim_contact(remote, proof, "Name change", None)?,
        Pending
    );
    let other = SecretKey::generate().public();
    assert_eq!(alice.claim_contact(other, proof, "Bob", None)?, Rejected);
    let pending = alice.sync(0)?.incoming;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].name, "Bob");
    assert_eq!(pending[0].id, remote);
    rusqlite::Connection::open(a.join("node.sqlite"))?
        .execute("UPDATE contact_invites SET expires=0", [])?;
    assert!(alice.sync(0)?.incoming.is_empty());
    assert!(alice.respond_contact(remote, true).is_err());
    assert_eq!(alice.claim_contact(remote, proof, "Bob", None)?, Rejected);
    rusqlite::Connection::open(b.join("node.sqlite"))?
        .execute("UPDATE contact_requests SET expires=0", [])?;
    bob.request_contact(id, &alice.contact_invite()?.code, "Alice")?;
    bob.finish_contact(id, proof, true)?; // A delayed approval for the expired request.
    assert!(!bob.trusted(id)?);
    assert_eq!(bob.sync(0)?.outgoing.len(), 1);
    Ok(())
}

#[tokio::test]
async fn two_nodes_require_approval_and_recover_contact_requests_after_restart() -> Result<()> {
    use crate::{contact, federation, store::Shared};
    use iroh::RelayUrl;
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use tokio::time::{Duration, sleep, timeout};

    async fn wait_until(condition: impl Fn() -> Result<bool>) -> Result<()> {
        timeout(Duration::from_secs(10), async {
            while !condition()? {
                sleep(Duration::from_millis(25)).await;
            }
            Ok(())
        })
        .await?
    }

    let root = tempfile::tempdir()?;
    let a = root.path().join("alice");
    let b = root.path().join("bob");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let mut bob = Store::open(&b, Some("Bob"))?;
    let (alice_id, bob_id) = (alice.account.id, bob.account.id);
    let code = alice.contact_invite()?.code;
    bob.request_contact(alice_id, &code, "Alice")?;
    drop(bob); // Both nodes were offline when the invitation was imported.
    let mut bob = Store::open(&b, None)?;
    assert_eq!(bob.sync(0)?.outgoing[0].id, alice_id);

    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url: RelayUrl = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let url = pepper_relays::Relays::configured(vec![url]).unwrap();
    let host = federation::bind(alice.key.clone(), url.clone(), false).await?;
    let client = federation::bind(bob.key.clone(), url.clone(), false).await?;
    let listener = tokio::spawn(federation::listen(
        Shared::new(Store::open(&a, None)?),
        host.clone(),
    ));
    let db = Shared::new(Store::open(&b, None)?);
    let requests = tokio::spawn(contact::dispatch(db.clone(), client.clone(), url.clone()));

    wait_until(|| Ok(!alice.sync(0)?.incoming.is_empty())).await?;
    assert!(
        alice
            .submit(bob_id, Uuid::new_v4(), "too early".into(), None)
            .is_err()
    );
    assert!(
        bob.submit(alice_id, Uuid::new_v4(), "too early".into(), None)
            .is_err()
    );
    alice.respond_contact(bob_id, false)?;
    wait_until(|| Ok(bob.sync(0)?.outgoing.is_empty())).await?;
    bob.request_contact(alice_id, &code, "Alice")?; // A rejected invite is spent.
    wait_until(|| Ok(bob.sync(0)?.outgoing.is_empty())).await?;
    assert!(alice.sync(0)?.incoming.is_empty());
    assert!(!alice.trusted(bob_id)? && !bob.trusted(alice_id)?);

    let protected = alice.protected_contact_invite()?;
    let new_code = protected.code;
    let pin = protected.pin.unwrap();
    let wrong = if pin == "000000" { "000001" } else { "000000" };
    bob.request_protected_contact(alice_id, &new_code, "Local label", wrong)?;
    wait_until(|| Ok(bob.sync(0)?.outgoing.is_empty())).await?;
    assert!(alice.sync(0)?.incoming.is_empty());
    bob.request_protected_contact(alice_id, &new_code, "Local label", &pin)?;
    wait_until(|| Ok(!alice.sync(0)?.incoming.is_empty())).await?;
    alice.respond_contact(bob_id, true)?;
    // A stale revoke from a second device cannot erase an approval in transit.
    alice.revoke_contact_invite(protected.id.as_deref().unwrap())?;
    assert!(alice.contact_invites()?.is_empty());
    wait_until(|| bob.trusted(alice_id)).await?;
    assert!(alice.sync(0)?.incoming.is_empty() && bob.sync(0)?.outgoing.is_empty());
    assert_eq!(bob.sync(0)?.contacts[0].name, "Local label");
    assert!(bob.request_contact(alice_id, &new_code, "Alice").is_err());
    let message = bob.submit(alice_id, Uuid::new_v4(), "See www.example.org".into(), None)?;
    let card = serde_json::json!({"title":"Example","href":"https://www.example.org/"});
    let change = |preview| serde_json::json!({"peer":alice_id,"linkPreview":{"id":message.id,"preview":preview}});
    bob.device_activity("/v1/activity", change(card.clone()))?;
    let sender = tokio::spawn(federation::dispatch(db, client.clone(), url));
    wait_until(|| Ok(bob.pending(alice_id)?.is_none())).await?;
    assert_eq!(alice.sync(0)?.messages[0].id, message.id);
    wait_until(|| Ok(bob.waiting_previews()?.is_empty())).await?;
    let before = alice.sync(0)?;
    assert_eq!(
        serde_json::to_value(&before.messages[0])?["linkPreview"],
        card
    );
    bob.device_activity("/v1/activity", change(serde_json::Value::Null))?;
    wait_until(|| Ok(bob.waiting_previews()?.is_empty())).await?;
    let after = alice.sync(before.cursor)?;
    assert_eq!(after.messages.len(), 1);
    assert!(after.messages[0].link_preview_removed);
    assert!(after.messages[0].link_preview.is_none());
    assert_eq!(after.messages[0].body, message.body);
    // Exercise the real ordered relay with an image larger than a text frame.
    let bytes = photo_bytes(3)?;
    assert!(bytes.len() > 32 * 1024);
    let photo = bob.submit_message(
        alice_id,
        Uuid::new_v4(),
        "".into(),
        None,
        Some(upload(&bytes)),
    )?;
    let next = bob.submit(alice_id, Uuid::new_v4(), "after".into(), None)?;
    assert!(photo.created_at < next.created_at);
    wait_until(|| Ok(bob.pending(alice_id)?.is_none())).await?;
    let page = alice.sync(after.cursor)?;
    assert_eq!(page.messages[0].id, photo.id);
    assert_eq!(page.messages[1].id, next.id);
    use base64::{Engine, engine::general_purpose::STANDARD};
    let reference = crate::store::MessageRef {
        sender: bob_id,
        id: photo.id,
    };
    assert_eq!(STANDARD.decode(alice.message_image(reference)?)?, bytes);
    let caption = bob.edit_message(serde_json::from_value(serde_json::json!({
        "id": photo.id, "body": "The ferry", "expectedEditedAt": 0
    }))?)?;
    wait_until(|| Ok(bob.waiting_edits()?.is_empty())).await?;
    let edited = alice.sync(page.cursor)?;
    assert_eq!(edited.messages.len(), 1);
    assert_eq!(edited.messages[0].body, "The ferry");
    assert_eq!(edited.messages[0].edited_at, caption.edited_at);
    assert_eq!(edited.unread_count, page.unread_count);
    assert_eq!(STANDARD.decode(alice.message_image(reference)?)?, bytes);
    sender.abort();
    requests.abort();
    listener.abort();
    tokio::join!(host.close(), client.close());
    relay.shutdown().await?;
    Ok(())
}

#[test]
fn author_edits_survive_late_previews_stale_acks_and_replay() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let src = root.path().join("sender");
    let dest = root.path().join("recipient");
    let mut alice = Store::open(&src, Some("Alice"))?;
    let mut bob = Store::open(&dest, Some("Bob"))?;
    let (a, b) = (alice.account.id, bob.account.id);
    let c = SecretKey::generate().public();
    alice.peer(b, "Bob")?;
    bob.peer(a, "Alice")?;
    bob.peer(c, "Chris")?;
    let submission = Uuid::new_v4();
    let original = "See https://example.org";
    let msg = alice.submit(b, submission, original.into(), None)?;
    let id = msg.id;
    let request = |text: &str, at: i64| {
        from_value(json!({"id":id,"body":text,"expectedEditedAt":at})).unwrap()
    };
    alice.device_activity(
        "/v1/activity",
        json!({"peer":b,"linkPreview":{"id":id,
        "preview":{"href":"https://example.org/","title":"Original"}}}),
    )?;
    let wire = alice.pending(b)?.unwrap();
    bob.receive(a, &wire)?;
    alice.delivered(id)?;
    let preview = to_value(alice.next_previews(b)?.unwrap())?;
    bob.receive_activity(a, from_value(preview.clone())?)?;
    bob.device_activity(
        "/v1/activity",
        json!({"peer":a,"receipts":[{"id":id,"read":true}],
        "reaction":{"sender":a,"id":id,"emoji":"❤️"}}),
    )?;
    alice.receive_activity(b, bob.next_activity(a)?.unwrap())?;
    assert!(bob.edit_message(request("forged", 0)).is_err());
    assert!(alice.edit_message(request("  ", 0)).is_err());
    assert!(alice.edit_message(request(&"a".repeat(4001), 0)).is_err());

    let first = alice.edit_message(request("first", 0))?;
    let revision = first.edited_at.unwrap();
    let cursor = alice.sync(0)?.cursor;
    assert_eq!(
        alice.edit_message(request("first", 0))?.edited_at,
        Some(revision)
    );
    assert!(alice.sync(cursor)?.messages.is_empty());
    assert!(alice.edit_message(request("stale", 0)).is_err());
    let stale = alice.next_edit(b)?.unwrap();
    let delayed = to_value(&stale)?;
    let last = alice.edit_message(request("second", revision))?;
    assert!(last.edited_at.unwrap() > revision);
    assert!(last.link_preview.is_none() && last.link_preview_removed);
    assert_eq!(last.status, "read");
    assert_eq!(last.created_at, msg.created_at);
    assert_eq!(to_value(&last)?["reactions"]["theirs"], "❤️");
    alice.activity_sent(b, stale)?;
    drop(alice);
    let mut alice = Store::open(&src, None)?;
    // Retrying the original upload verifies the original body but returns the latest revision.
    assert_eq!(
        alice.submit(b, submission, original.into(), None)?.body,
        "second"
    );
    assert!(alice.submit(b, submission, "second".into(), None).is_err());
    assert_eq!(alice.waiting_edits()?.len(), 1);
    let update = alice.next_edit(b)?.unwrap();
    let serialized = to_value(&update)?;
    assert!(
        bob.receive_activity(c, from_value(serialized.clone())?)
            .is_err()
    );
    bob.receive_activity(a, from_value(serialized.clone())?)?;
    alice.activity_sent(b, update)?;
    assert!(alice.waiting_edits()?.is_empty());
    drop(bob);
    let mut bob = Store::open(&dest, None)?;
    let page = bob.sync(0)?;
    assert_eq!(page.messages[0].body, "second");
    assert_eq!(page.messages[0].edited_at, last.edited_at);
    assert!(page.messages[0].link_preview_removed && page.messages[0].link_preview.is_none());
    assert_eq!(page.unread_count, 0);
    bob.receive(a, &wire)?;
    for replay in [delayed, preview, serialized.clone()] {
        bob.receive_activity(a, from_value(replay)?)?;
    }
    let mut conflict = serialized;
    conflict["edit"]["body"] = json!("different");
    assert!(bob.receive_activity(a, from_value(conflict)?).is_err());
    assert!(bob.sync(page.cursor)?.messages.is_empty());
    Ok(())
}

#[test]
fn restart_after_remote_commit_replays_only_the_original() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = root.path().join("alice");
    let b = root.path().join("bob");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let mut bob = Store::open(&b, Some("Bob"))?;
    let (from, to) = (alice.account.id, bob.account.id);
    alice.peer(to, "Bob")?;
    let submission = Uuid::new_v4();
    let first = alice.submit(to, submission, "first".into(), None)?;
    let cursor = alice.sync(0)?.cursor;
    let bytes = alice.pending(to)?.unwrap();
    assert!(bob.receive(from, &bytes).is_err()); // consent is bilateral
    bob.peer(from, "Alice")?;
    assert_eq!(bob.receive(from, &bytes)?, first.id);
    drop(bob);
    drop(alice); // commit succeeded but no receipt reached Alice

    let mut alice = Store::open(&a, None)?;
    let mut bob = Store::open(&b, None)?;
    assert_eq!(alice.account.id, from);
    assert_eq!(bob.account.id, to);
    assert_eq!(
        alice.submit(to, submission, "first".into(), None)?.id,
        first.id
    );
    assert!(
        alice
            .submit(to, submission, "changed".into(), None)
            .is_err()
    );
    let second = alice.submit(to, Uuid::new_v4(), "second".into(), None)?;
    let replay = alice.pending(to)?.unwrap();
    assert_eq!(bytes, replay);
    assert_eq!(bob.receive(from, &replay)?, first.id);
    let mut altered: Event = serde_json::from_slice(&bytes)?;
    altered.body = "changed".into();
    assert!(bob.receive(from, &serde_json::to_vec(&altered)?).is_err());
    assert_eq!(bob.sync(0)?.messages.len(), 1);
    alice.delivered(first.id)?;
    let delta = alice.sync(cursor)?;
    assert_eq!(delta.messages.len(), 2);
    assert_eq!(delta.messages[0].id, second.id);
    assert_eq!(delta.messages[0].status, "saved");
    assert_eq!(delta.messages[1].id, first.id);
    assert_eq!(delta.messages[1].status, "delivered");
    let next = alice.pending(to)?.unwrap();
    assert_eq!(bob.receive(from, &next)?, second.id);
    alice.delivered(second.id)?;
    assert!(alice.waiting()?.is_empty());
    drop(alice);
    let messages = bob.sync(0)?.messages;
    assert_eq!(messages[0].body, "first");
    assert_eq!(messages[1].body, "second");
    Ok(())
}

#[test]
fn reaction_removal_survives_reordered_delivery_and_stale_acknowledgement() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let root = tempfile::tempdir()?;
    let path = root.path().join("alice");
    let mut alice = Store::open(&path, Some("Alice"))?;
    let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
    let (a, b) = (alice.account.id, bob.account.id);
    alice.peer(b, "Bob")?;
    bob.peer(a, "Alice")?;
    let message = alice.submit(b, Uuid::new_v4(), "Hi".into(), None)?;
    let set = |emoji: Option<&str>| json!({"peer":b,"reaction":{"id":message.id,"sender":a,"emoji":emoji}});
    for invalid in ["hello", "👍🏻👍🏻", ""] {
        assert!(
            alice
                .device_activity("/v1/activity", set(Some(invalid)))
                .is_err()
        );
    }
    for emoji in [
        "❤️",
        "👍",
        "👎",
        "😂",
        "‼️",
        "❓",
        "😮",
        "😢",
        "🔥",
        "🎉",
        "👩🏽‍💻",
    ] {
        alice.device_activity("/v1/activity", set(Some(emoji)))?;
    }
    assert!(alice.waiting_activity()?.is_empty());
    bob.receive(a, &alice.pending(b)?.unwrap())?;
    alice.delivered(message.id)?;
    let first = alice.next_activity(b)?.unwrap();
    let wire = to_value(&first)?;
    bob.receive_activity(a, from_value(wire.clone())?)?;
    let page = bob.sync(0)?;
    assert_eq!(
        to_value(&page.messages[0])?["reactions"],
        json!({"theirs":"👩🏽‍💻"})
    );

    // The ACK for the first change arrives after its replacement.
    alice.device_activity("/v1/activity", set(Some("❤️")))?;
    alice.activity_sent(b, first)?;
    drop(alice);
    let mut alice = Store::open(&path, None)?;
    let replacement = alice.next_activity(b)?.unwrap();
    alice.device_activity("/v1/activity", set(None))?;
    let clear = alice.next_activity(b)?.unwrap();
    bob.receive_activity(a, from_value(to_value(&clear)?)?)?;
    alice.activity_sent(b, clear)?;
    assert!(alice.waiting_activity()?.is_empty());
    let cleared = bob.sync(page.cursor)?;
    assert_eq!(cleared.messages.len(), 1);
    assert!(cleared.messages[0].reactions.is_none());
    assert_eq!(cleared.messages[0].created_at, message.created_at);
    assert_eq!(cleared.unread_count, 1);
    bob.receive_activity(a, replacement)?;
    bob.receive_activity(a, from_value(wire)?)?;
    assert!(bob.sync(cleared.cursor)?.messages.is_empty());
    assert!(bob.sync(0)?.messages[0].reactions.is_none());
    Ok(())
}

#[test]
fn only_author_can_publish_or_permanently_remove_a_matching_link_preview() -> Result<()> {
    use serde_json::{from_value, json, to_value};
    let tmp = tempfile::tempdir()?;
    let src = tmp.path().join("alice");
    let dest = tmp.path().join("bob");
    let mut alice = Store::open(&src, Some("Alice"))?;
    let mut bob = Store::open(&dest, Some("Bob"))?;
    let (a, b, c) = (
        alice.account.id,
        bob.account.id,
        SecretKey::generate().public(),
    );
    alice.peer(b, "Bob")?;
    bob.peer(a, "Alice")?;
    alice.peer(c, "Chris")?;
    bob.peer(c, "Chris")?;
    let message = alice.submit(
        b,
        Uuid::new_v4(),
        "Try (HTTPS://Example.ORG:443/News).".into(),
        None,
    )?;
    let id = message.id;
    let card = json!({"href":"https://example.org/News","title":"News","description":"Today"});
    let publish = json!({"peer":b,"linkPreview":{"id":id,"preview":card}});
    let remove = |peer| json!({"peer":peer,"linkPreview":{"id":id,"preview":null}});
    let wire = alice.pending(b)?.unwrap();
    let page = alice.sync(0)?;
    assert!(to_value(&page)?["canLinkPreview"] == true);
    for invalid in [
        json!({"href":"https://example.org/","title":"News"}),
        json!({"href":"https://evil.org/","title":"News"}),
        json!({"href":card["href"],"title":"a".repeat(161)}),
        json!({"href":card["href"],"title":"a","description":"b".repeat(281)}),
        json!({"href":card["href"],"title":"a\nb"}),
    ] {
        assert!(
            alice
                .device_activity(
                    "/v1/activity",
                    json!({"peer":b,"linkPreview":{"id":id,"preview":invalid}})
                )
                .is_err()
        );
    }
    assert!(
        alice
            .device_activity("/v1/activity", json!({"peer":b,"linkPreview":{"id":id}}))
            .is_err()
    );
    assert!(alice.device_activity("/v1/activity", remove(c)).is_err());
    assert!(alice.sync(page.cursor)?.messages.is_empty());
    alice.device_activity("/v1/activity", publish.clone())?;
    assert_eq!(alice.pending(b)?.unwrap(), wire);
    assert!(alice.waiting_previews()?.is_empty());
    bob.receive(a, &wire)?;
    alice.delivered(id)?;
    assert!(bob.device_activity("/v1/activity", remove(a)).is_err());
    assert!(
        bob.device_activity(
            "/v1/activity",
            json!({"peer":a,"linkPreview":{"id":id,"preview":null,"sender":a}})
        )
        .is_err()
    );
    let first = alice.next_previews(b)?.unwrap();
    let delayed = to_value(&first)?;
    assert!(
        bob.receive_activity(c, from_value(delayed.clone())?)
            .is_err()
    );
    assert!(
        alice
            .receive_activity(b, from_value(delayed.clone())?)
            .is_err()
    );
    // A peer that rejects the new field can still acknowledge ordinary activity.
    alice.device_activity("/v1/activity", json!({"peer":b,"typing":true}))?;
    assert_eq!(
        to_value(alice.next_activity(b)?.unwrap())?,
        json!({"typing":true})
    );
    alice.device_activity("/v1/activity", remove(b))?;
    alice.activity_sent(b, first)?;
    drop(alice);
    let mut alice = Store::open(&src, None)?;
    let cursor = alice.sync(0)?.cursor;
    alice.device_activity("/v1/activity", publish)?;
    assert!(alice.sync(cursor)?.messages.is_empty());
    let tombstone = alice.next_previews(b)?.unwrap();
    bob.receive_activity(a, from_value(to_value(&tombstone)?)?)?;
    drop(bob);
    let mut bob = Store::open(&dest, None)?;
    let removed = bob.sync(0)?;
    assert!(removed.messages[0].link_preview_removed);
    assert!(removed.messages[0].link_preview.is_none());
    assert_eq!(removed.unread_count, 1);
    bob.receive_activity(a, from_value(delayed)?)?;
    bob.receive_activity(a, alice.next_previews(b)?.unwrap())?;
    assert!(bob.sync(removed.cursor)?.messages.is_empty());
    alice.activity_sent(b, tombstone)?;
    assert!(alice.waiting_previews()?.is_empty());
    Ok(())
}

#[test]
fn authenticated_contacts_have_separate_id_namespaces() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut store = Store::open(&root.path().join("node"), Some("Bob"))?;
    let mut event = Event {
        version: 1,
        id: Uuid::new_v4(),
        sender: SecretKey::generate().public(),
        recipient: store.account.id,
        sequence: 1,
        created_at: 1,
        body: "Hi".into(),
        forwarded_from: None,
        image: None,
        reply_to: None,
    };
    let other = SecretKey::generate().public();
    store.peer(event.sender, "Alice")?;
    store.peer(other, "Charlie")?;
    let bytes = serde_json::to_vec(&event)?;
    assert!(store.receive(other, &bytes).is_err());
    store.receive(event.sender, &bytes)?;
    event.sender = other;
    event.body = "Hello".into();
    store.receive(other, &serde_json::to_vec(&event)?)?;
    assert_eq!(store.sync(0)?.messages.len(), 2);
    Ok(())
}

#[test]
fn device_is_revocable_from_another_connection() -> Result<()> {
    let root = tempfile::tempdir()?;
    let data = root.path().join("node");
    let cli = Store::open(&data, Some("Alice"))?;
    let daemon = Store::open(&data, None)?;
    let token = daemon.test_device()?;
    daemon.authorize(&token)?;
    cli.revoke(&cli.devices()?[0].0)?;
    assert!(daemon.authorize(&token).is_err());
    Ok(())
}

#[tokio::test]
async fn device_streams_recheck_credentials_on_the_same_iroh_connection() -> Result<()> {
    use crate::{device, federation, store::Shared};
    use iroh::{RelayUrl, endpoint::Connection};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use serde_json::{Value, json};
    use std::time::Duration;

    async fn request(conn: &Connection, frame: Value) -> Result<Value> {
        let (mut send, mut recv) = conn.open_bi().await?;
        send.write_all(&serde_json::to_vec(&frame)?).await?;
        send.finish()?;
        Ok(serde_json::from_slice(&recv.read_to_end(65536).await?)?)
    }

    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url: RelayUrl = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let url = pepper_relays::Relays::configured(vec![url]).unwrap();
    let root = tempfile::tempdir()?;
    let data = root.path().join("alice");
    let cli = Store::open(&data, Some("Alice"))?;
    let peer = SecretKey::generate().public();
    cli.peer(peer, "Bob")?;
    let node = federation::bind(cli.key.clone(), url.clone(), true).await?;
    let phone = federation::bind(SecretKey::generate(), url.clone(), false).await?;
    let db = Shared::new(Store::open(&data, None)?);
    let listener = tokio::spawn(federation::listen(db, node.clone()));

    tokio::time::timeout(Duration::from_secs(15), async {
        tokio::join!(node.online(), phone.online());
        // The phone starts with only an identity and a relay hint. Exercise
        // the path upgrade before checking revocation on the same session.
        let conn = phone
            .connect(url.address(node.id()), device::PROTOCOL)
            .await?;
        let summary = tokio::spawn(federation::path_summary::observe(&conn));
        let sync = "/v1/sync?after=0";
        assert_eq!(request(&conn, json!({"path":sync})).await?["status"], 401);
        conn.paths_stream()
            .wait_any(|path| path.is_ip() && path.is_selected())
            .await
            .expect("connection closed before switching to direct UDP");
        let token = cli.test_device()?;
        let blocked = json!({"path":"/healthz","token":token});
        assert_eq!(request(&conn, blocked).await?["status"], 400);
        let message = json!({"path":"/v1/messages","token":token,"body":{
            "submissionId":Uuid::new_v4(),"peer":peer,"body":"test"
        }});
        assert_eq!(request(&conn, message).await?["status"], 200);
        let authorized = json!({"path":sync,"token":token});
        let page = request(&conn, authorized.clone()).await?;
        assert_eq!(page["body"]["messages"][0]["body"], "test");
        assert_eq!(page["body"]["nodeVersion"], env!("CARGO_PKG_VERSION"));
        let second = request(&conn, authorized.clone()).await?;
        assert_eq!(page["body"]["wakeRevision"], second["body"]["wakeRevision"]);
        assert_eq!(page["body"]["canSyncInbox"], true);
        assert_eq!(page["body"]["canForward"], true);
        let other = cli.test_device()?;
        let mut pins = json!({"path":"/v1/pins","body":{"changes":[
            {"peer":peer,"seq":1,"pinned":true}
        ]}});
        assert_eq!(request(&conn, pins.clone()).await?["status"], 401);
        pins["token"] = json!(other);
        let mut invalid = pins.clone();
        invalid["body"]["changes"]
            .as_array_mut()
            .unwrap()
            .push(json!({"peer":peer,"seq":1,"pinned":false}));
        assert_eq!(request(&conn, invalid).await?["status"], 400);
        let check = request(&conn, json!({"path":sync,"token":other})).await?;
        assert_eq!(check["body"]["pins"], json!({"peers":[],"ack":0}));
        assert_eq!(
            request(&conn, pins.clone()).await?["body"],
            json!({"ok":true})
        );
        let pinned = request(&conn, authorized.clone()).await?;
        assert_eq!(pinned["body"]["pins"], json!({"peers":[peer],"ack":0}));
        assert_eq!(pinned["body"]["cursor"], page["body"]["cursor"]);
        assert_ne!(pinned["body"]["wakeRevision"], page["body"]["wakeRevision"]);
        assert_eq!(request(&conn, pins).await?["status"], 200);
        let retry = request(&conn, json!({"path":sync,"token":other})).await?;
        assert_eq!(retry["body"]["pins"], json!({"peers":[peer],"ack":1}));
        assert_eq!(
            retry["body"]["wakeRevision"],
            pinned["body"]["wakeRevision"]
        );
        // Reorder without a message, then retry after the other device moved it back.
        assert_eq!(page["body"]["canReorderPins"], true);
        let saved = cli.account.id;
        let pin_saved = json!({"path":"/v1/pins","token":other,"body":{"changes":[
            {"peer":saved,"seq":2,"pinned":true}
        ]}});
        assert_eq!(request(&conn, pin_saved).await?["status"], 200);
        let before_move = request(&conn, authorized.clone()).await?;
        let reorder = json!({"path":"/v1/pins","token":other,"body":{"changes":[
            {"peer":saved,"seq":3,"pinned":true,"move":{"before":peer}}
        ]}});
        assert_eq!(request(&conn, reorder.clone()).await?["status"], 200);
        let moved = request(&conn, authorized.clone()).await?;
        assert_eq!(moved["body"]["pins"], json!({"peers":[saved,peer],"ack":0}));
        assert_eq!(moved["body"]["cursor"], page["body"]["cursor"]);
        assert_ne!(
            moved["body"]["wakeRevision"],
            before_move["body"]["wakeRevision"]
        );
        let move_back = json!({"path":"/v1/pins","token":token,"body":{"changes":[
            {"peer":saved,"seq":1,"pinned":true,"move":{"before":null}}
        ]}});
        assert_eq!(request(&conn, move_back).await?["status"], 200);
        assert_eq!(request(&conn, reorder).await?["status"], 200);
        let final_order = request(&conn, json!({"path":sync,"token":other})).await?;
        assert_eq!(
            final_order["body"]["pins"],
            json!({"peers":[peer,saved],"ack":3})
        );
        // An unsent draft wakes a paired device without creating a message.
        let drafts = |token: &str, after: i64, changes: Value| {
            json!({
                "path":"/v1/drafts","token":token,"body":{"after":after,"changes":changes}
            })
        };
        let draft = json!({"peer":peer,"body":"👋 Bob",
            "mentions":[{"id":peer,"start":3,"length":3}],
            "reply":{"sender":cli.account.id,"id":page["body"]["messages"][0]["id"]}});
        let mut edit = draft.clone();
        edit["seq"] = json!(1);
        let write = drafts(&token, 0, json!([edit]));
        assert_eq!(
            request(&conn, drafts("invalid", 0, json!([]))).await?["status"],
            401
        );
        assert_eq!(request(&conn, write.clone()).await?["body"]["ack"], 1);
        let refreshed = request(&conn, json!({"path":sync,"token":other})).await?;
        assert_eq!(refreshed["body"]["draftRevision"], 1);
        assert_ne!(
            refreshed["body"]["wakeRevision"],
            final_order["body"]["wakeRevision"]
        );
        assert_eq!(refreshed["body"]["cursor"], page["body"]["cursor"]);
        assert!(!refreshed.to_string().contains("👋 Bob"));
        let pull = request(&conn, drafts(&other, 0, json!([]))).await?;
        assert_eq!(
            pull["body"],
            json!({"ack":0,"revision":1,"more":false,"changes":[draft]})
        );
        let clear = drafts(&other, 1, json!([{"seq":1,"peer":peer,"body":""}]));
        assert_eq!(request(&conn, clear).await?["body"]["ack"], 1);
        // Lost acknowledgement on the first device: retry after the second
        // device cleared the draft must return the tombstone, never revive it.
        assert_eq!(
            request(&conn, write).await?["body"],
            json!({"ack":1,"revision":2,"more":false,"changes":[{"peer":peer,"body":""}]})
        );
        let save = json!({"path":"/v1/forward","token":token,"body":{
            "id":Uuid::new_v4(),"source":peer,"recipient":cli.account.id,
            "message":{"sender":cli.account.id,"id":page["body"]["messages"][0]["id"]},
            "expectedEditedAt":0,"hideCaption":false,"hideSender":false
        }});
        assert_eq!(
            request(&conn, save.clone()).await?["body"],
            json!({"ok":true})
        );
        let mut stale = save.clone();
        stale["body"]["id"] = json!(Uuid::new_v4());
        stale["body"]["expectedEditedAt"] = json!(1);
        assert_eq!(request(&conn, stale).await?["status"], 412);
        let saved = request(&conn, authorized.clone()).await?;
        assert_eq!(saved["body"]["messages"][1]["forwardedFrom"], "Alice");
        assert!(page["body"].get("inbox").is_none());
        let push = json!({"path":"/v1/push","token":token,"body":{
            "action":"subscribe","route":"a".repeat(64),"trigger":"b".repeat(64),"inbox":true
        }});
        let subscribed = request(&conn, push).await?;
        let snapshot = &subscribed["body"]["inbox"];
        assert_eq!(snapshot["active"], json!([]));
        assert_eq!(snapshot["scope"].as_str().unwrap().len(), 32);
        assert_eq!(
            request(&conn, authorized.clone()).await?["body"]["inbox"],
            *snapshot
        );
        let ticket = |claim: String| {
            json!({"path":"/v1/push","token":token,"body":{
                "action":"ticket","claim":claim
            }})
        };
        assert_eq!(request(&conn, ticket("Z".repeat(64))).await?["status"], 400);
        cli.revoke(&cli.devices()?[0].0)?;
        assert_eq!(request(&conn, ticket("a".repeat(64))).await?["status"], 401);
        assert_eq!(request(&conn, save).await?["status"], 401);
        assert_eq!(request(&conn, authorized).await?["status"], 401);
        // The passive observer must finish when the last handle drops.
        drop(conn);
        let summary = summary.await?.expect("missing final connection stats");
        assert_eq!(summary.missed, 0);
        assert!(summary.direct_rx > 0 && summary.direct_tx > 0);
        Ok::<(), anyhow::Error>(())
    })
    .await??;
    listener.abort();
    tokio::join!(node.close(), phone.close());
    relay.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn published_udp_addresses_bind_distinct_owner_and_member_ports() -> Result<()> {
    use crate::federation::{advertised_addr, bind_member, bind_primary};
    use anyhow::Context;
    use iroh::{Endpoint, EndpointAddr, RelayMode, RelayUrl, endpoint::presets};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_relays::Relays;
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
    use tokio::time::{Duration, timeout};

    for invalid in ["0.0.0.0:8783", "127.0.0.1:8783", "192.0.2.1:0", "bad"] {
        assert!(advertised_addr(invalid).is_err());
    }
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new((Ipv4Addr::LOCALHOST, 0)));
    let relay = Server::spawn(config).await?;
    let url: RelayUrl = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let urls = Relays::configured(vec![url.clone()]).unwrap();
    let (reserve, member_reserve, port) = loop {
        let reserve = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        let port = reserve.local_addr()?.port();
        if port >= u16::MAX - 64 {
            continue;
        }
        if let Ok(member_reserve) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port + 1)) {
            break (reserve, member_reserve, port);
        }
    };
    let addr = advertised_addr(&format!("192.0.2.1:{port}"))?;
    let external = SocketAddr::V4(addr);
    let primary = || bind_primary(SecretKey::generate(), urls.clone(), true, Some(addr));

    let fallback = primary().await?;
    timeout(Duration::from_secs(5), fallback.online()).await?;
    assert!(!fallback.addr().ip_addrs().any(|a| *a == external));
    fallback.close().await;
    drop(reserve);

    let owner = primary().await?;
    assert!(
        owner
            .bound_sockets()
            .iter()
            .any(|s| s.is_ipv4() && s.port() == port)
    );
    assert!(owner.addr().ip_addrs().any(|a| *a == external));
    let member_v4 = SocketAddrV4::new(*addr.ip(), port + 1);
    let member_addr = SocketAddr::V4(member_v4);
    let member_key = SecretKey::generate();
    let blocked = bind_member(member_key.clone(), urls.clone(), Some(member_v4)).await?;
    timeout(Duration::from_secs(5), blocked.online()).await?;
    assert!(!blocked.addr().ip_addrs().any(|a| *a == member_addr));
    let relay_only = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .relay_mode(RelayMode::custom([url.clone()]))
        .bind()
        .await?;
    timeout(Duration::from_secs(5), relay_only.online()).await?;
    let target = EndpointAddr::new(member_key.public()).with_relay_url(url);
    let (outbound, inbound) = timeout(Duration::from_secs(10), async {
        tokio::join!(relay_only.connect(target, crate::device::PROTOCOL), async {
            let incoming = blocked.accept().await.context("member stopped accepting")?;
            Ok::<_, anyhow::Error>(incoming.await?)
        })
    })
    .await?;
    let outbound = outbound?;
    let inbound = inbound?;
    assert_eq!(outbound.remote_id(), member_key.public());
    let (mut send, _) = outbound.open_bi().await?;
    send.write_all(b"relay fallback").await?;
    send.finish()?;
    let (_, mut receive) = timeout(Duration::from_secs(5), inbound.accept_bi()).await??;
    let body = receive.read_to_end(1024).await?;
    assert_eq!(body, b"relay fallback");
    relay_only.close().await;
    blocked.close().await;
    drop(member_reserve);
    let member = bind_member(member_key, urls.clone(), Some(member_v4)).await?;
    assert!(
        member
            .bound_sockets()
            .iter()
            .any(|s| s.is_ipv4() && s.port() == port + 1)
    );
    assert!(member.addr().ip_addrs().any(|a| *a == member_addr));
    assert!(!member.addr().ip_addrs().any(|a| *a == external));
    tokio::join!(owner.close(), member.close());
    relay.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn relay_outage_recovers_dms_and_device_sync_without_restarting_nodes() -> Result<()> {
    use crate::{device, federation, store::Shared};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_relays::Relays;
    use tokio::time::{Duration, sleep, timeout};

    async fn relay(addr: std::net::SocketAddr) -> Result<Server> {
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(addr));
        Ok(Server::spawn(config).await?)
    }

    let first = relay(([127, 0, 0, 1], 0).into()).await?;
    let first_addr = first.http_addr().unwrap();
    // Reserve the backup address without accepting connections. Neither the
    // initial DM nor a cached device session can accidentally use the backup.
    let reservation = tokio::net::TcpSocket::new_v4()?;
    reservation.bind(([127, 0, 0, 1], 0).into())?;
    let second_addr = reservation.local_addr()?;
    let urls = Relays::configured(vec![
        format!("http://{first_addr}").parse()?,
        format!("http://{second_addr}").parse()?,
    ])
    .unwrap();
    let root = tempfile::tempdir()?;
    let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
    let bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
    let token = bob.test_device()?;
    let sender = federation::bind(alice.key.clone(), urls.clone(), false).await?;
    let recipient = federation::bind(bob.key.clone(), urls.clone(), true).await?;
    alice.peer(recipient.id(), "Bob")?;
    bob.peer(sender.id(), "Alice")?;
    let db = Shared::new(bob);
    let listener = tokio::spawn(federation::listen(db.clone(), recipient.clone()));
    let inbound_dispatch = tokio::spawn(federation::dispatch(db, recipient.clone(), urls.clone()));
    let dispatch = tokio::spawn(federation::dispatch(
        Shared::new(Store::open(&root.path().join("alice"), None)?),
        sender.clone(),
        urls.clone(),
    ));

    async fn send(alice: &mut Store, peer: iroh::EndpointId, body: &str) -> Result<()> {
        alice.submit(peer, Uuid::new_v4(), body.into(), None)?;
        timeout(Duration::from_secs(22), async {
            while alice.pending(peer)?.is_some() {
                sleep(Duration::from_millis(50)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await??;
        Ok(())
    }

    async fn sync(
        phone: &mut pepper_relays::device::Client,
        id: iroh::EndpointId,
        token: &str,
    ) -> Result<Vec<String>> {
        let request = serde_json::json!({"path":"/v1/sync?after=0","token":token});
        let raw = timeout(
            Duration::from_secs(12),
            phone.exchange(id, &serde_json::to_vec(&request)?),
        )
        .await?
        .map_err(anyhow::Error::from_boxed)?;
        let page: serde_json::Value = serde_json::from_slice(&raw)?;
        let rows = page["body"]["messages"].as_array().unwrap();
        Ok(rows
            .iter()
            .map(|m| m["body"].as_str().unwrap().to_owned())
            .collect())
    }
    let id = recipient.id();
    let mut phone = pepper_relays::device::Client::new(device::PROTOCOL, urls.clone());
    send(&mut alice, id, "before").await?;
    assert_eq!(sync(&mut phone, id, &token).await?, ["before"]);
    first.shutdown().await?;
    drop(reservation);
    let second = relay(second_addr).await?;
    send(&mut alice, id, "after").await?;
    // The same native client must recover within one app request.
    assert_eq!(sync(&mut phone, id, &token).await?, ["before", "after"]);
    let mut fresh = pepper_relays::device::Client::new(device::PROTOCOL, urls.clone());
    assert_eq!(sync(&mut fresh, id, &token).await?, ["before", "after"]);

    // Cold start with the preferred relay absent and no contacts. Only the
    // listener monitor can make this account reachable.
    let cold = Store::open(&root.path().join("cold"), Some("Cold"))?;
    let cold_token = cold.test_device()?;
    let cold_endpoint = federation::bind(cold.key.clone(), urls.clone(), true).await?;
    let cold_db = Shared::new(cold);
    let cold_listener = tokio::spawn(federation::listen(cold_db.clone(), cold_endpoint.clone()));
    let cold_dispatch = tokio::spawn(federation::dispatch(
        cold_db,
        cold_endpoint.clone(),
        urls.clone(),
    ));
    assert!(
        sync(&mut fresh, cold_endpoint.id(), &cold_token)
            .await?
            .is_empty()
    );
    cold_listener.abort();
    cold_dispatch.abort();
    cold_endpoint.close().await;

    // New nodes can prefer the first relay while a peer still listens on the second.
    let restored = relay(first_addr).await?;
    let mut third = Store::open(&root.path().join("third"), Some("Chris"))?;
    let third_endpoint = federation::bind(third.key.clone(), urls.clone(), false).await?;
    third.peer(id, "Bob")?;
    let receiver = Store::open(&root.path().join("bob"), None)?;
    receiver.peer(third_endpoint.id(), "Chris")?;
    let third_dispatch = tokio::spawn(federation::dispatch(
        Shared::new(Store::open(&root.path().join("third"), None)?),
        third_endpoint.clone(),
        urls.clone(),
    ));
    timeout(Duration::from_secs(10), async {
        while recipient.addr().relay_urls().next() != Some(&urls.urls()[1])
            || third_endpoint.addr().relay_urls().next() != Some(&urls.urls()[0])
        {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    send(&mut third, id, "mixed").await?;
    second.shutdown().await?;
    send(&mut alice, id, "back").await?;
    let mut last = pepper_relays::device::Client::new(device::PROTOCOL, urls);
    assert_eq!(
        sync(&mut last, id, &token).await?,
        ["before", "after", "mixed", "back"]
    );
    third_dispatch.abort();
    listener.abort();
    dispatch.abort();
    inbound_dispatch.abort();
    tokio::join!(third_endpoint.close(), sender.close(), recipient.close());
    restored.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn forwards_are_revision_bound_and_hidden_copies_reveal_no_source_metadata() -> Result<()> {
    use crate::store::{MessageRef, Shared};
    use serde_json::{from_value, json};
    let root = tempfile::tempdir()?;
    let path = root.path().join("alice");
    let mut alice = Store::open(&path, Some("Alice"))?;
    let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
    let (me, peer) = (alice.account.id, bob.account.id);
    alice.peer(peer, "Bob")?;
    bob.peer(me, "Alice")?;
    let db = Shared::new(Store::open(&path, None)?);
    let token = alice.test_device()?;
    let note = alice.submit(me, Uuid::new_v4(), "private".into(), None)?;
    let source = alice.submit_message(
        me,
        Uuid::new_v4(),
        "initial".into(),
        Some(MessageRef {
            sender: me,
            id: note.id,
        }),
        Some(upload(&photo_bytes(31)?)),
    )?;
    let mut request = json!({"source":me,"message":{"sender":me,"id":source.id},
        "id":Uuid::new_v4(),"recipient":peer,"hideSender":false,"hideCaption":false,"expectedEditedAt":0});
    // With no live probe the attributed copy waits in the local outbox.
    // A retry must deliver one copy with the requested attribution intact.
    for _ in 0..2 {
        db.forward(token.clone(), from_value(request.clone())?)
            .await?;
    }
    let queued = alice.pending(peer)?.unwrap();
    let received = bob.receive(me, &queued)?;
    alice.delivered(received)?;
    assert!(alice.pending(peer)?.is_none());
    let attributed = bob.sync(0)?.messages.pop().unwrap();
    assert_eq!(attributed.forwarded_from.as_deref(), Some("Alice"));
    assert_eq!(attributed.body, "initial");
    assert!(attributed.reply_to.is_none());
    request["id"] = json!(Uuid::new_v4());
    request["recipient"] = json!(me);
    let edited = alice.edit_message(from_value(
        json!({"id":source.id,"body":"new caption","expectedEditedAt":0}),
    )?)?;
    assert!(
        db.forward(token.clone(), from_value(request.clone())?)
            .await
            .is_err()
    );
    request["expectedEditedAt"] = json!(edited.edited_at);
    request["hideCaption"] = json!(true);
    assert!(
        db.forward(token.clone(), from_value(request.clone())?)
            .await
            .is_err()
    );
    request["hideCaption"] = json!(false);
    db.forward(token.clone(), from_value(request.clone())?)
        .await?;
    let saved = alice.sync(0)?.messages.pop().unwrap();
    assert_eq!(saved.body, "new caption");
    assert_eq!(saved.forwarded_from.as_deref(), Some("Alice"));
    assert!(saved.reply_to.is_none());
    assert!(
        alice
            .edit_message(from_value(
                json!({"id":saved.id,"body":"fake","expectedEditedAt":0})
            )?)
            .is_err()
    );

    request["recipient"] = json!(peer);
    request["hideCaption"] = json!(true);
    request["hideSender"] = json!(true);
    assert!(
        db.forward(token.clone(), from_value(request.clone())?)
            .await
            .is_err()
    ); // ID collision
    request["id"] = json!(Uuid::new_v4());
    db.forward(token.clone(), from_value(request.clone())?)
        .await?;
    alice.delete_message(from_value(
        json!({"id":source.id,"sender":me,"scope":"me"}),
    )?)?;
    db.forward(token.clone(), from_value(request.clone())?)
        .await?;
    request["id"] = json!(Uuid::new_v4());
    assert!(db.forward(token, from_value(request)?).await.is_err());
    let wire = alice.pending(peer)?.unwrap();
    let header = std::str::from_utf8(crate::store::split_event(&wire)?.0)?;
    for field in [
        "forwardedFrom",
        "replyTo",
        "Alice",
        "caption",
        &source.id.to_string(),
    ] {
        assert!(!header.contains(field));
    }
    let id = bob.receive(me, &wire)?;
    alice.delivered(id)?;
    assert!(alice.pending(peer)?.is_none());
    let copy = bob.sync(0)?.messages.pop().unwrap();
    // A second hop from a received, already captionless photo must work
    // when an album requests removal of captions for all of its slides.
    let saver = Shared::new(Store::open(&root.path().join("bob"), None)?);
    saver.forward(bob.test_device()?,from_value(json!({
       "source":me,"message":{"sender":me,"id":copy.id},
       "id":Uuid::new_v4(),"recipient":peer,"hideSender":true,"hideCaption":true,"expectedEditedAt":0
    }))?).await?;
    let saved_again = bob.sync(0)?.messages.pop().unwrap();
    assert!(saved_again.forwarded_from.is_none() && saved_again.body.is_empty());
    assert_eq!(
        bob.message_image(MessageRef {
            sender: peer,
            id: saved_again.id
        })?,
        bob.message_image(MessageRef {
            sender: me,
            id: copy.id
        })?
    );
    assert!(copy.body.is_empty() && copy.link_preview.is_none() && copy.media.is_some());
    Ok(())
}
