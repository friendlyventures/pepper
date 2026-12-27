use super::*;
use crate::store::{Store, large_files::CHUNK_BYTES};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;

fn upload(store: &Store, id: Uuid, blocks: u32) -> Result<images::Upload> {
    let size = u64::from(blocks) * CHUNK_BYTES + 3;
    for index in 0..=blocks {
        let data = if index == blocks {
            b"end".to_vec()
        } else {
            vec![index as u8; CHUNK_BYTES as usize]
        };
        store.transfer_file(images::Transfer::Put {
            id,
            size,
            offset: u64::from(index) * CHUNK_BYTES,
            data: STANDARD.encode(data),
        })?;
    }
    Ok(serde_json::from_value(
        json!({"kind":"file", "uploadId":id, "size":size,"name":"original.mov"}),
    )?)
}

#[test]
fn transfers_bind_to_the_recipient_and_stop_after_deletion() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut alice = Store::open(&root.path().join("a"), Some("Alice"))?;
    let mut bob = Store::open(&root.path().join("b"), Some("Bob"))?;
    let mut carol = Store::open(&root.path().join("c"), Some("Carol"))?;
    let (a, b, c) = (alice.account.id, bob.account.id, carol.account.id);
    alice.peer(b, "Bob")?;
    alice.peer(c, "Carol")?;
    carol.peer(a, "Alice")?;
    let id = Uuid::new_v4();
    let file = upload(&alice, id, 4)?;
    let sent = alice
        .submit_message(b, id, String::new(), None, Some(file))?
        .id;
    let wire = alice.pending(b)?.unwrap();
    let transfer = Transfer::direct(&wire)?.unwrap();
    assert!(transfer.read(&alice, c, 0).is_err());
    assert!(transfer.resume(&mut carol, a).is_err());
    assert!(transfer.resume(&mut bob, a).is_err());
    bob.peer(a, "Alice")?;
    assert_eq!(transfer.resume(&mut bob, a)?, 0);
    assert!(bob.receive(a, &wire).is_err());
    assert!(bob.sync(0)?.messages.is_empty());
    let chunk = transfer.read(&alice, b, 0)?;
    transfer.write(&bob, a, 0, &chunk)?;
    assert!(transfer.write(&bob, a, 1, &chunk).is_err());
    assert_eq!(transfer.resume(&mut bob, a)?, 1);
    alice.delete_message(serde_json::from_value(
        json!({"sender":a, "id":sent, "scope":"everyone"}),
    )?)?;
    assert!(transfer.read(&alice, b, 1).is_err());
    assert!(Transfer::direct(&alice.pending(b)?.unwrap())?.is_none());
    Ok(())
}

#[tokio::test]
async fn large_file_survives_paging_restart_repair_and_group_delivery() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut alice = Store::open(&root.path().join("a"), Some("Alice"))?;
    let path = root.path().join("b");
    let mut bob = Store::open(&path, Some("Bob"))?;
    let empty = Store::open_with_key(&root.path().join("empty"), Some(("Bob", bob.key.clone())))?;
    let (a, b) = (alice.account.id, bob.account.id);
    alice.peer(b, "Bob")?;
    bob.peer(a, "Alice")?;
    empty.peer(a, "Alice")?;
    let id = Uuid::new_v4();
    let file = upload(&alice, id, FILE_PAGE)?;
    let sent = alice
        .submit_message(b, id, String::new(), None, Some(file))?
        .id;
    let group = alice.create_group(None, &[b])?;
    let invite = alice
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.is_signal())
        .unwrap();
    bob.group_summary(a, &invite.hello)?;
    alice.finish_group_job(invite, Some(false))?;
    bob.respond_group(&group, true)?;
    let accept = bob
        .group_jobs()?
        .into_iter()
        .find(|job| job.hello.is_signal())
        .unwrap();
    alice.group_summary(b, &accept.hello)?;
    let post = Uuid::new_v4();
    let file = upload(&alice, post, 4)?;
    alice.send_group(&group, post, "file", None, Some(file))?;
    assert!(alice.group_has_large_files(&group)?);
    let job = alice
        .group_jobs()?
        .into_iter()
        .find(|j| !j.hello.is_signal())
        .unwrap();

    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let src = bind(alice.key.clone(), relays.clone(), false).await?;
    let dst = bind(bob.key.clone(), relays.clone(), false).await?;
    let source = Shared::new(alice);
    let mut receiver = tokio::spawn(listen(Shared::new(bob), dst.clone()));
    let sender = tokio::spawn(listen(source.clone(), src.clone()));
    timeout(Duration::from_secs(60), async {
        tokio::join!(src.online(), dst.online());
        let mut attempt = DeliveryAttempt {
            stage: "test",
            clip: false,
        };
        // A node supporting ordinary attachments and forwards still
        // cannot acknowledge a large message or receive its manifest.
        dst.set_alpns(vec![
            PROTOCOL.to_vec(),
            ATTACHMENTS.to_vec(),
            FORWARDS.to_vec(),
        ]);
        let probe = CapabilityProbe(src.clone(), relays.clone());
        probe.check(vec![b], Capability::Forwards).await?;
        assert!(probe.check(vec![b], Capability::LargeFiles).await.is_err());
        assert!(
            deliver(&source, &src, &relays, b, &mut attempt)
                .await
                .is_err()
        );
        assert_eq!(attempt.stage, "upload");
        dst.set_alpns(vec![
            LARGE_FILES.to_vec(),
            LARGE_DIRECT.to_vec(),
            PROTOCOL.to_vec(),
            LARGE_GROUP.to_vec(),
            GROUP.to_vec(),
        ]);
        probe.check(vec![b], Capability::LargeFiles).await?;
        assert_eq!(
            deliver(&source, &src, &relays, b, &mut attempt).await?,
            None
        );
        receiver.abort();
        let _ = (&mut receiver).await;
        let reopened = Store::open(&path, None)?;
        assert!(reopened.sync(0)?.messages.is_empty());
        let target = Shared::new(reopened);
        receiver = tokio::spawn(listen(target.clone(), dst.clone()));
        assert_eq!(
            deliver(&source, &src, &relays, b, &mut attempt).await?,
            Some(sent)
        );
        source.run(move |s| s.delivered(sent)).await?;
        let restored = Shared::new(empty);
        for _ in 0..2 {
            assert!(fetch_history(restored.clone(), dst.clone(), relays.clone(), a).await?);
        }
        for db in [restored, target.clone()] {
            db.with_store(move |s| {
                assert_eq!(s.sync(0)?.messages.len(), 1);
                assert_eq!(
                    s.transfer_file(images::Transfer::Get {
                        paired: false,
                        group: None,
                        sender: a,
                        id: sent,
                        offset: u64::from(FILE_PAGE) * CHUNK_BYTES
                    })?["data"],
                    STANDARD.encode("end")
                );
                Ok(())
            })
            .await?;
        }
        for _ in 0..3 {
            let mut stage = "connect";
            if !exchange_group(source.clone(), &src, relays.clone(), &job, &mut stage).await? {
                break;
            }
        }
        // Two paired devices discover the original through normal group
        // sync. Its bytes are fetched only through the scoped file request.
        let tokens = target
            .with_store(|s| Ok([s.test_device()?, s.test_device()?]))
            .await?;
        for token in tokens {
            let sync = crate::store::group_device::Action::Sync { after: 0 };
            let page = target.group_action(token, sync).await?;
            let message = &page["messages"][0];
            assert_eq!(
                message["attachment"],
                json!({"kind":"file", "name":"original.mov", "size":4 * CHUNK_BYTES + 3})
            );
            let id = serde_json::from_value(message["id"].clone())?;
            let group = group.clone();
            let tail = target
                .with_store(move |s| {
                    s.transfer_file(images::Transfer::Get {
                        paired: false,
                        group: Some(group),
                        sender: a,
                        id,
                        offset: 4 * CHUNK_BYTES,
                    })
                })
                .await?;
            assert_eq!(tail["data"], STANDARD.encode("end"));
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    sender.abort();
    receiver.abort();
    tokio::join!(src.close(), dst.close());
    server.shutdown().await?;
    Ok(())
}
