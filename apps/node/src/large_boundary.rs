//! Exercise all 4,096 offsets through the actual device transfer handler on
//! disk. Reusing a rotating set of blocks tests dedup without requiring 4 GiB
//! of free space on a developer machine.
use super::{
    DeliveryAttempt, Duration, RelayConfig, Relays, Server, ServerConfig, Shared, bind, deliver,
    listen, timeout,
};
use crate::store::{
    Store,
    images::Transfer,
    large_files::{CHUNK_BYTES, MAX_FILE_BYTES},
};
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{from_value, json};
use uuid::Uuid;

#[tokio::test]
#[ignore = "streams four GiB each way, run explicitly for transport changes"]
async fn original_at_four_gib_survives_restart() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path().join("owner");
    let mut store = Store::open(&home, Some("Test"))?;
    let id = Uuid::new_v4();
    let size = MAX_FILE_BYTES;
    let chunk = CHUNK_BYTES as usize;
    let pattern = |offset: u64| ((offset / CHUNK_BYTES) % 17) as u8;
    let mut bytes = vec![0; chunk];
    for offset in (0..size).step_by(chunk) {
        if offset == size / 2 {
            drop(store);
            store = Store::open(&home, None)?;
            assert_eq!(
                store.transfer_file(Transfer::Status { id, size })?["offset"],
                offset
            );
        }
        bytes.fill(pattern(offset));
        let reply = store.transfer_file(Transfer::Put {
            id,
            size,
            offset,
            data: STANDARD.encode(&bytes),
        })?;
        assert_eq!(reply["offset"], offset + CHUNK_BYTES);
        if (offset + CHUNK_BYTES) % (1 << 30) == 0 {
            eprintln!("Staged {} bytes", offset + CHUNK_BYTES);
        }
    }
    let sender = store.account.id;
    let target_home = dir.path().join("target");
    let target = Store::open(&target_home, Some("Recipient"))?;
    let peer = target.account.id;
    store.peer(peer, "Recipient")?;
    target.peer(sender, "Test")?;
    let image = from_value(json!({"kind":"file","name":"original.mov","size":size,"uploadId":id}))?;
    let message = store.submit_message(peer, id, String::new(), None, Some(image))?;
    drop(store);
    let store = Store::open(&home, None)?;
    assert_eq!(
        rusqlite::Connection::open(home.join("node.sqlite"))?.query_row(
            "SELECT count(*) FROM large_chunks",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        17
    );

    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let src = bind(store.key.clone(), relays.clone(), false).await?;
    let dst = bind(target.key.clone(), relays.clone(), false).await?;
    let source = Shared::new(store);
    let receiver = tokio::spawn(listen(Shared::new(target), dst.clone()));
    let sending = tokio::spawn(listen(source.clone(), src.clone()));
    timeout(Duration::from_secs(600), async {
        tokio::join!(src.online(), dst.online());
        let mut attempt = DeliveryAttempt {
            stage: "test",
            clip: false,
        };
        let mut pages = 0;
        loop {
            let ack = deliver(&source, &src, &relays, peer, &mut attempt).await?;
            pages += 1;
            if pages % 32 == 0 {
                eprintln!("Transferred {pages} pages");
            }
            if let Some(id) = ack {
                assert_eq!(message.id, id);
                source.run(move |s| s.delivered(id)).await?;
                break;
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    sending.abort();
    receiver.abort();
    tokio::join!(src.close(), dst.close());
    server.shutdown().await?;
    let store = Store::open(&target_home, None)?;
    for offset in (0..size).step_by(chunk) {
        let reply = store.transfer_file(Transfer::Get {
            paired: false,
            group: None,
            sender,
            id: message.id,
            offset,
        })?;
        bytes.fill(pattern(offset));
        assert!(STANDARD.decode(reply["data"].as_str().unwrap())? == bytes);
        if (offset + CHUNK_BYTES) % (1 << 30) == 0 {
            eprintln!("Verified {} bytes", offset + CHUNK_BYTES);
        }
    }
    Ok(())
}
