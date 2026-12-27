use super::{Shared, Store, activity::Update};
use crate::federation;
use anyhow::Result;
use iroh::SecretKey;
use iroh_relay::server::{RelayConfig, Server, ServerConfig};
use serde_json::json;
use tokio::time::{Duration, sleep, timeout};
use uuid::Uuid;

fn notice() -> Update {
    serde_json::from_value(json!({"deleted":true})).unwrap()
}

#[test]
fn a_crossed_notice_after_the_ack_cannot_repopulate_an_erased_account() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = Store::open(&root.path().join("me"), Some("Me"))?;
    let peer = SecretKey::generate().public();
    db.db.execute("INSERT INTO retirement VALUES(1,0)", [])?;
    db.db
        .execute("INSERT INTO deletion_outbox VALUES(?)", [peer.to_string()])?;
    let notice_to_peer = db.next_activity(peer)?.unwrap();
    assert_eq!(
        serde_json::to_value(&notice_to_peer)?,
        json!({"deleted":true})
    );
    db.activity_sent(peer, notice_to_peer)?;
    db.receive_activity(peer, notice())?;
    db.receive_activity(peer, notice())?;
    assert!(!db.retired(peer)?);
    assert!(db.waiting_activity()?.is_empty());
    assert!(
        db.receive_activity(SecretKey::generate().public(), notice())
            .is_err()
    );
    Ok(())
}

#[test]
fn only_a_known_peer_can_retire_itself_and_never_resume_a_pending_invite() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = Store::open(&root.path().join("me"), Some("Me"))?;
    let peer = SecretKey::generate().public();
    let other = SecretKey::generate().public();
    assert!(db.receive_activity(peer, notice()).is_err());
    assert!(serde_json::from_value::<Update>(json!({"deleted":true,"peer":other})).is_err());
    db.peer(other, "Other")?;
    db.receive_activity(other, serde_json::from_value(json!({"typing":true}))?)?;
    db.device_activity("/v1/profile", json!({"photo":null}))?;
    let stale = db.next_activity(other)?.unwrap();
    let link = db.contact_invite()?;
    db.request_contact(peer, &link.code, "Pending")?;
    let proof = db.contact_request(peer)?.unwrap().proof;
    let mixed = serde_json::from_value(json!({"deleted":true,"typing":true}))?;
    assert!(db.receive_activity(peer, mixed).is_err());
    assert_eq!(db.sync(0)?.outgoing.len(), 1);
    db.receive_activity(peer, notice())?;
    db.receive_activity(peer, notice())?;
    db.finish_contact(peer, proof, true)?;
    assert!(db.request_contact(peer, &link.code, "Again").is_err());
    assert!(!db.trusted(peer)?);
    let page = db.sync(0)?;
    assert!(page.outgoing.is_empty());
    assert_eq!(page.contacts.len(), 1);
    assert_eq!(page.contacts[0].id, other);
    assert!(db.trusted(other)?);
    db.receive_activity(other, notice())?;
    assert!(db.typing().is_empty());
    db.activity_sent(other, stale)?;
    assert!(db.waiting_activity()?.is_empty());
    assert!(
        db.receive_activity(other, serde_json::from_value(json!({"typing":true}))?)
            .is_err()
    );
    assert!(
        db.device_activity("/v1/activity", json!({"peer":other,"typing":true}))
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn retirement_survives_restart_and_preserves_the_other_nodes_history() -> Result<()> {
    let root = tempfile::tempdir()?;
    let a = root.path().join("a");
    let b = root.path().join("b");
    let mut alice = Store::open(&a, Some("Alice"))?;
    let mut bob = Store::open(&b, Some("Bob"))?;
    let (from, to) = (alice.account.id, bob.account.id);
    alice.peer(to, "Bob")?;
    bob.peer(from, "Alice")?;
    alice.submit(to, Uuid::new_v4(), "keep this".into(), None)?;
    let wire = alice.pending(to)?.unwrap();
    bob.receive(from, &wire)?;
    let first = bob.submit(from, Uuid::new_v4(), "pending one".into(), None)?;
    bob.submit(from, Uuid::new_v4(), "pending two".into(), None)?;
    let cursor = bob.sync(0)?.cursor;
    // Alice retires while Bob is offline. Only the notification route survives.
    drop(bob);
    alice.db.execute_batch(
        "INSERT INTO deletion_outbox SELECT id FROM peers;
         DELETE FROM peers; DELETE FROM messages; INSERT INTO retirement VALUES(1,0);",
    )?;
    drop(alice);
    let mut alice = Store::open(&a, None)?;
    let mut bob = Store::open(&b, None)?;
    assert!(alice.waiting_activity()?.contains(&to));
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url: iroh::RelayUrl = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let url = pepper_relays::Relays::configured(vec![url]).unwrap();
    let receiver = federation::bind(bob.key.clone(), url.clone(), false).await?;
    let sender = federation::bind(alice.key.clone(), url.clone(), false).await?;
    let listener = tokio::spawn(federation::listen(
        Shared::new(Store::open(&b, None)?),
        receiver.clone(),
    ));
    let dispatch = tokio::spawn(federation::dispatch(
        Shared::new(Store::open(&a, None)?),
        sender.clone(),
        url,
    ));
    timeout(Duration::from_secs(20), async {
        while !alice.waiting_activity()?.is_empty() {
            sleep(Duration::from_millis(30)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    dispatch.abort();
    listener.abort();
    tokio::join!(sender.close(), receiver.close());
    relay.shutdown().await?;

    let delta = bob.sync(cursor)?;
    assert_eq!(delta.messages.len(), 2);
    assert!(delta.messages.iter().all(|m| m.status == "failed"));
    assert!(delta.contacts[0].deleted);
    assert_eq!(delta.contacts[0].name, "Deleted account");
    assert!(bob.waiting()?.is_empty() && bob.pending(from)?.is_none());
    assert!(bob.delivered(first.id).is_err());
    assert!(bob.receive(from, &wire).is_err());
    assert!(
        bob.submit(from, Uuid::new_v4(), "late send".into(), None)
            .is_err()
    );
    drop(bob);
    let mut bob = Store::open(&b, None)?;
    bob.receive_activity(from, notice())?;
    assert!(bob.sync(delta.cursor)?.messages.is_empty());
    assert_eq!(bob.sync(0)?.messages[0].body, "keep this");
    assert!(!bob.trusted(from)?);
    Ok(())
}

#[test]
fn retired_endpoint_expires_even_if_a_contact_stays_offline() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut db = Store::open(&root.path().join("me"), Some("Me"))?;
    let peer = SecretKey::generate().public();
    assert!(!db.reap_retirement()?);
    db.db
        .execute("INSERT INTO retirement VALUES(1,?)", [super::now()])?;
    assert!(!db.reap_retirement()?);
    db.db
        .execute("UPDATE retirement SET deleted_at=deleted_at-900000", [])?;
    assert!(db.reap_retirement()?);
    db.db
        .execute("INSERT INTO deletion_outbox VALUES(?)", [peer.to_string()])?;
    assert!(!db.reap_retirement()?);
    db.db.execute("UPDATE retirement SET deleted_at=0", [])?;
    assert!(db.reap_retirement()?);
    assert!(db.waiting_activity()?.is_empty());
    Ok(())
}
