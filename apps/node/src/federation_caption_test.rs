use super::*;
use crate::store::Store;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{from_value, json, to_value};

#[tokio::test]
async fn legacy_peer_can_receive_photo_reactions_while_caption_waits_for_upgrade() -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut author = Store::open(&root.path().join("a"), Some("Author"))?;
    let mut reader = Store::open(&root.path().join("b"), Some("Reader"))?;
    let (a, b) = (author.account.id, reader.account.id);
    author.peer(b, "Reader")?;
    reader.peer(a, "Author")?;
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[120; 12],
        2,
        2,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let photo = from_value(json!({"width":2,"height":2,"jpeg":STANDARD.encode(jpeg)}))?;
    let id = author
        .submit_message(
            b,
            "bd0a888c-1cbe-8a20-9fe2-68c9d531af40".parse()?,
            "Caption".into(),
            None,
            Some(photo),
        )?
        .id;
    reader.receive(a, &author.pending(b)?.unwrap())?;
    author.delivered(id)?;
    let add = |emoji: &str| json!({"peer":a,"reaction":{"sender":a,"id":id,"emoji":emoji,"requestId":Uuid::new_v4(),"selected":true}});
    reader.device_activity("/v1/activity", add("❤️"))?;
    reader.device_activity("/v1/activity", add("🔥"))?;
    reader.device_activity(
        "/v1/activity",
        json!({"peer":a,"reaction":{"sender":a,"id":id,"target":"caption","emoji":"👍"}}),
    )?;

    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let dst = bind(author.key.clone(), relays.clone(), false).await?;
    let src = bind(reader.key.clone(), relays.clone(), false).await?;
    let reader = Shared::new(reader);
    let author = Shared::new(author);
    let task = tokio::spawn(listen(author.clone(), dst.clone()));
    timeout(Duration::from_secs(30), async {
        tokio::join!(src.online(), dst.online());
        dst.set_alpns(vec![ACTIVITY.to_vec(), TIMED_ACTIVITY.to_vec()]);
        let probe = CapabilityProbe(src.clone(), relays.clone());
        assert!(
            probe
                .check(vec![a], Capability::CaptionReactions)
                .await
                .is_err()
        );
        let send = |queue| send_activity(reader.clone(), src.clone(), relays.clone(), a, queue);
        assert!(send(ActivityQueue::Captions).await.is_err());
        send(ActivityQueue::Standard).await?;
        let latest = || author.run(|s| Ok(to_value(&s.sync(0)?.messages[0])?));
        let message = latest().await?;
        assert_eq!(message["reactions"]["theirs"], "🔥");
        assert!(message.get("captionReactions").is_none());
        assert!(message["reactions"].get("theirsAll").is_none());
        dst.set_alpns(vec![CAPTION_ACTIVITY.to_vec(), GROUP_CAPTIONS.to_vec()]);
        probe.check(vec![a], Capability::CaptionReactions).await?;
        send(ActivityQueue::Captions).await?;
        let message = latest().await?;
        assert_eq!(message["reactions"]["theirs"], "🔥");
        assert_eq!(message["captionReactions"]["theirs"], "👍");
        // After the peer updates, the next edit repairs the entire set and
        // photo and caption remain independent even on the same connection.
        dst.set_alpns(peer_alpns(PEER_PROTOCOLS));
        let photo = add("🎉");
        let mut caption = add("💯");
        caption["reaction"]["target"] = json!("caption");
        reader
            .run(move |s| {
                s.device_activity("/v1/activity", photo)?;
                s.device_activity("/v1/activity", caption)?;
                Ok(())
            })
            .await?;
        send(ActivityQueue::Standard).await?;
        send(ActivityQueue::Captions).await?;
        let message = latest().await?;
        assert_eq!(message["reactions"]["theirsAll"], json!(["❤️", "🔥", "🎉"]));
        assert_eq!(
            message["captionReactions"]["theirsAll"],
            json!(["👍", "💯"])
        );
        assert!(
            reader
                .run(|s| s.waiting_caption_reactions())
                .await?
                .is_empty()
        );
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    task.abort();
    src.close().await;
    dst.close().await;
    server.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn older_peers_skip_social_previews_without_blocking_later_cards_or_history() -> Result<()> {
    let root = tempfile::tempdir()?;
    let home = root.path().join("a");
    let mut author = Store::open(&home, Some("Author"))?;
    let mut reader = Store::open(&root.path().join("b"), Some("Reader"))?;
    let (a, b) = (author.account.id, reader.account.id);
    author.peer(b, "Reader")?;
    reader.peer(a, "Author")?;
    // Seed the persisted queue independently of the current URL policy.
    let db = rusqlite::Connection::open(home.join("node.sqlite"))?;
    for href in [
        "https://example.org/item?id=17&utm_source=feed",
        "https://maps.app.goo.gl/Example123?g_st=ic",
        "https://www.tiktok.com/@author/video/1234567890123456789",
        "https://x.com/author/status/1234567890123456789?s=12",
        "https://example.org/?s=",
        "https://example.org/story",
    ] {
        let id = author.submit(b, Uuid::new_v4(), href.into(), None)?.id;
        reader.receive(a, &author.pending(b)?.unwrap())?;
        author.delivered(id)?;
        db.execute(
            "INSERT INTO link_previews(sender,id,href,title,pending_peer) VALUES(?,?,?,'Story',?)",
            rusqlite::params![a.to_string(), id.to_string(), href, b.to_string()],
        )?;
    }
    for (level, first_card) in [
        (LegacyPreview::Text, 5),
        (LegacyPreview::Rich, 4),
        (LegacyPreview::Social, 2),
        (LegacyPreview::Maps, 1),
    ] {
        let mut batch = author.repair_batch(b, None)?;
        batch.downgrade_previews(level);
        let page = to_value(batch)?;
        let items = page["items"].as_array().unwrap();
        assert_eq!(items.len(), 6);
        for (i, item) in items.iter().enumerate() {
            assert_eq!(item["metadata"]["preview"].is_object(), i >= first_card);
        }
    }
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let src = bind(author.key.clone(), relays.clone(), false).await?;
    let dst = bind(reader.key.clone(), relays.clone(), false).await?;
    let author = Shared::new(author);
    let reader = Shared::new(reader);
    let task = tokio::spawn(listen(reader.clone(), dst.clone()));
    timeout(Duration::from_secs(30), async {
        tokio::join!(src.online(), dst.online());
        dst.set_alpns(vec![RICH_ACTIVITY.to_vec(), ACTIVITY.to_vec()]);
        for _ in 0..6 {
            send_activity(
                author.clone(),
                src.clone(),
                relays.clone(),
                b,
                ActivityQueue::Previews,
            )
            .await?;
        }
        assert!(author.run(|s| s.waiting_previews()).await?.is_empty());
        let page = reader.run(|s| s.sync(0)).await?;
        assert_eq!(page.messages.len(), 6);
        for (i, message) in page.messages.iter().enumerate() {
            assert_eq!(message.link_preview.is_some(), i >= 4);
            assert!(!message.link_preview_removed);
        }
        // Each generation drops only unsupported cards, and the following
        // preview must not be blocked by the skipped entry.
        for (protocol, first_card) in [
            (SOCIAL_ACTIVITY, 2),
            (MAP_ACTIVITY, 1),
            (PUBLIC_ACTIVITY, 0),
        ] {
            dst.set_alpns(vec![protocol.to_vec()]);
            db.execute("UPDATE link_previews SET pending_peer=?", [b.to_string()])?;
            for _ in 0..6 {
                send_activity(
                    author.clone(),
                    src.clone(),
                    relays.clone(),
                    b,
                    ActivityQueue::Previews,
                )
                .await?;
            }
            assert!(author.run(|s| s.waiting_previews()).await?.is_empty());
            let page = reader.run(|s| s.sync(0)).await?;
            assert_eq!(page.messages.len(), 6);
            for (i, message) in page.messages.iter().enumerate() {
                assert_eq!(message.link_preview.is_some(), i >= first_card);
                assert!(!message.link_preview_removed);
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    task.abort();
    src.close().await;
    dst.close().await;
    server.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn direct_mentions_negotiate_with_legacy_nodes_and_survive_edits_and_repair() -> Result<()> {
    direct_mentions(false).await
}

#[tokio::test]
async fn mentions_edits_and_repair_work_across_peer_namespaces() -> Result<()> {
    direct_mentions(true).await
}

async fn direct_mentions(alternate_namespace: bool) -> Result<()> {
    let root = tempfile::tempdir()?;
    let mut author = Store::open(&root.path().join("a"), Some("Alice"))?;
    let reader = Store::open(&root.path().join("b"), Some("Eric"))?;
    let empty = Store::open_with_key(
        &root.path().join("empty"),
        Some(("Eric", reader.key.clone())),
    )?;
    let (a, b) = (author.account.id, reader.account.id);
    author.peer(b, "Eric")?;
    reader.peer(a, "Alice")?;
    empty.peer(a, "Alice")?;
    let spans = json!([{"id":b,"start":3,"length":4}]);
    let first = author
        .submit_with_mentions(
            b,
            Uuid::new_v4(),
            "👋 Eric".into(),
            None,
            None,
            from_value(spans.clone())?,
        )?
        .id;
    let second = author
        .submit_with_mentions(
            b,
            Uuid::new_v4(),
            "👋 Eric".into(),
            None,
            None,
            from_value(spans.clone())?,
        )?
        .id;
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let src = bind_primary(author.key.clone(), relays.clone(), true, None).await?;
    let dst = bind(reader.key.clone(), relays.clone(), false).await?;
    let author = Shared::new(author);
    let reader = Shared::new(reader);
    let sender = tokio::spawn(listen(author.clone(), src.clone()));
    let receiver = tokio::spawn(listen(reader.clone(), dst.clone()));
    timeout(Duration::from_secs(30), async {
        tokio::join!(src.online(), dst.online());
        let mut attempt = DeliveryAttempt {
            stage: "test",
            clip: false,
        };
        let previous_large = b"codename/federation/2";
        if alternate_namespace {
            // Exercise independent wire fixtures for the peer-only namespace.
            for protocol in [
                b"codename/device/1".as_slice(),
                b"codename/wake/1",
                b"codename/bot/1",
            ] {
                assert!(dst.connect(relays.address(a), protocol).await.is_err());
            }
            let probe = dst
                .connect(relays.address(a), b"codename/attachments/1")
                .await?;
            probe.close(0u32.into(), b"");
            dst.set_alpns(vec![previous_large.to_vec()]);
        } else {
            dst.set_alpns(vec![LARGE_DIRECT.to_vec()]);
        }
        assert_eq!(
            deliver(&author, &src, &relays, b, &mut attempt).await?,
            Some(first)
        );
        author.run(move |s| s.delivered(first)).await?;
        let page = || reader.run(|s| Ok(to_value(s.sync(0)?.messages)?));
        let legacy = page().await?;
        assert_eq!(legacy[0]["body"], "👋 Eric");
        assert!(legacy[0].get("mentions").is_none());
        if alternate_namespace {
            dst.set_alpns(vec![
                b"codename/federation/3".to_vec(),
                previous_large.to_vec(),
                b"codename/activity/5".to_vec(),
                b"codename/activity/1".to_vec(),
            ]);
            src.set_alpns(vec![b"codename/repair/4".to_vec()]);
        } else {
            dst.set_alpns(vec![
                MENTION_DIRECT.to_vec(),
                LARGE_DIRECT.to_vec(),
                MENTION_EDIT.to_vec(),
                ACTIVITY.to_vec(),
            ]);
        }
        assert_eq!(
            deliver(&author, &src, &relays, b, &mut attempt).await?,
            Some(second)
        );
        author.run(move |s| s.delivered(second)).await?;
        assert_eq!(page().await?[1]["mentions"], spans);
        let edited = json!([{"id":b,"start":0,"length":4}]);
        let request =
            from_value(json!({"id":second,"body":"Eric!","expectedEditedAt":0,"mentions":edited}))?;
        author.run(move |s| s.edit_message(request)).await?;
        send_activity(
            author.clone(),
            src.clone(),
            relays.clone(),
            b,
            ActivityQueue::Edits,
        )
        .await?;
        assert_eq!(page().await?[1]["mentions"], edited);
        let restored = Shared::new(empty);
        fetch_history(restored.clone(), dst.clone(), relays.clone(), a).await?;
        let repaired = restored.run(|s| Ok(to_value(s.sync(0)?.messages)?)).await?;
        assert_eq!(repaired[0]["mentions"], spans);
        assert_eq!(repaired[1]["mentions"], edited);
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    sender.abort();
    receiver.abort();
    src.close().await;
    dst.close().await;
    server.shutdown().await?;
    Ok(())
}
