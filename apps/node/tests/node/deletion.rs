use super::*;

async fn send(phone: &Phone, target: &str, body: &str, group: bool) -> Result<Value> {
    let mut data = json!({"submissionId":Uuid::new_v4(),"body":body});
    let path = if group {
        data["group"] = json!(target);
        data["action"] = json!("send");
        GROUP
    } else {
        data["peer"] = json!(target);
        "/v1/messages"
    };
    let result = phone.call(path, data, 200).await?;
    let message = &result["message"];
    Ok(json!({"sender":message["sender"],"id":message["id"]}))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dm_scopes_survive_offline_delivery_and_replay() -> Result<()> {
    timeout(Duration::from_secs(60), direct()).await?
}

async fn direct() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (first, public, alice, key) = owner(&a, &relay, "Alice").await?;
    let (second, _, bob, _) = owner(&b, &relay, "Bob").await?;
    let mac = public.recover(&relay, &key, &alice).await?;
    let outsider = member(&public, &alice, &relay, "Eve").await?;
    let aid = alice.link.remote_id().to_string();
    let bid = bob.link.remote_id().to_string();
    pair(&a, &alice, &b, &bob)?;

    let local_out = send(&alice, &bid, "local out", false).await?;
    let local_in = send(&bob, &aid, "local in", false).await?;
    let mut bytes = Vec::new();
    jpeg_encoder::Encoder::new(&mut bytes, 80).encode(
        &[120; 3],
        1,
        1,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let upload = json!({"peer":bid,"body":"global out","submissionId":Uuid::new_v4(),
        "image":{"width":1,"height":1,"jpeg":base64::engine::general_purpose::STANDARD.encode(bytes)}});
    let photo = alice
        .call("/v1/messages/image", upload.clone(), 200)
        .await?;
    let global_out = json!({"sender":aid,"id":photo["message"]["id"]});
    let global_in = send(&bob, &aid, "global in", false).await?;
    alice.expect_received(&bid, "global in").await?;
    bob.expect_received(&aid, "global out").await?;
    let before = page(&mac, false, 0).await?;
    assert_eq!(before["canDelete"], true);
    assert_eq!(before["messages"].as_array().unwrap().len(), 4);
    let other = page(&bob, false, 0).await?;
    bob.call("/v1/image", global_out.clone(), 200).await?;
    let mut request = global_out.clone();
    request["scope"] = json!("everyone");
    public.call(DELETE, request.clone(), 401).await?;
    outsider.call(DELETE, request.clone(), 400).await?;

    // Remove both directions only from Alice's account, including her Mac.
    for m in [&local_in, &local_out] {
        let mut delete = m.clone();
        delete["scope"] = json!("me");
        assert_eq!(alice.call(DELETE, delete, 200).await?["ok"], true);
    }
    expect_removed(&mac, false, cursor(&before), &[&local_in, &local_out]).await?;
    let checkpoint = page(&mac, false, 0).await?;
    assert_eq!(checkpoint["unreadCount"], 1);

    // Exercise both previously acknowledged messages and unsent queue entries.
    // Only Bob should receive the "me" send. Neither should see the retraction.
    drop(second);
    alice.call(DELETE, request.clone(), 200).await?;
    let mut incoming = global_in.clone();
    incoming["scope"] = json!("everyone");
    alice.call(DELETE, incoming, 200).await?;
    expect_removed(&mac, false, cursor(&checkpoint), &[&global_in, &global_out]).await?;
    let queued = send(&alice, &bid, "deliver once", false).await?;
    let withdrawn = send(&alice, &bid, "withdrawn offline", false).await?;
    for (target, scope) in [(&queued, "me"), (&withdrawn, "everyone")] {
        let mut delete = target.clone();
        delete["scope"] = json!(scope);
        alice.call(DELETE, delete, 200).await?;
    }
    // Make both the delivery and deletion queues survive a cold restart.
    drop(first);
    let (_restarted, _) = start(&a, &relay, None).await?;
    let (_online, _) = start(&b, &relay, None).await?;
    let alice = Phone::connect(&relay, &aid, &alice.token).await?;
    let bob = Phone::connect(&relay, &bid, &bob.token).await?;
    expect_removed(&bob, false, cursor(&other), &[&global_in, &global_out]).await?;
    bob.expect_received(&aid, "deliver once").await?;
    let retained = page(&bob, false, 0).await?;
    assert!(has(&retained, "messages", &local_in) && has(&retained, "messages", &local_out));
    assert_eq!(retained["unreadCount"], 2);
    // A lost ACK may replay the exact request. Later messages must still flow.
    alice.call(DELETE, request, 200).await?;
    alice.call("/v1/messages/image", upload, 409).await?;
    for device in [&alice, &bob] {
        device.call("/v1/image", global_out.clone(), 404).await?;
    }
    assert_eq!(page(&alice, false, 0).await?["messages"], json!([]));
    alice.send(&bid, "after deletion", 200).await?;
    bob.expect_received(&aid, "after deletion").await?;
    let final_page = page(&bob, false, 0).await?;
    assert!(!has(&final_page, "messages", &withdrawn));
    assert_eq!(final_page["messages"].as_array().unwrap().len(), 4);
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn group_delete_respects_roles_and_syncs_across_devices() -> Result<()> {
    timeout(Duration::from_secs(60), group_chat()).await?
}

async fn group_chat() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_node, public, creator, key) = owner(&dir.path().join("node"), &relay, "Alice").await?;
    let desktop = public.recover(&relay, &key, &creator).await?;
    let author = member(&public, &creator, &relay, "Bob").await?;
    let reader = member(&public, &creator, &relay, "Jo").await?;
    let members = [
        author.link.remote_id().to_string(),
        reader.link.remote_id().to_string(),
    ];
    let created = creator
        .call(GROUP, json!({"action":"create","members":members}), 200)
        .await?;
    let group = created["id"].as_str().context("group ID")?;
    for member in [&author, &reader] {
        wait_for(member, true, 0, |p| p["invitations"][0]["id"] == group).await?;
        member
            .call(
                GROUP,
                json!({"action":"respond","accept":true,"group":group}),
                200,
            )
            .await?;
    }
    wait_for(&author, true, 0, |p| {
        p["groups"][0]["group"]["members"]
            .as_array()
            .is_some_and(|m| m.len() == 3)
    })
    .await?;
    let local = send(&author, group, "local", true).await?;
    let moderated = send(&author, group, "moderated", true).await?;
    let withdrawn = send(&author, group, "withdrawn", true).await?;
    let before = wait_for(&desktop, true, 0, |p| has(p, "messages", &withdrawn)).await?;
    let seen = wait_for(&reader, true, 0, |p| has(p, "messages", &withdrawn)).await?;
    let delete = |target: &Value, scope: &str| {
        json!({"action":"delete","group":group,
        "scope":scope,"id":target["id"],"sender":target["sender"]})
    };

    reader
        .call(GROUP, delete(&moderated, "everyone"), 403)
        .await?;
    reader.call(GROUP, delete(&local, "me"), 200).await?;
    expect_removed(&reader, true, cursor(&seen), &[&local]).await?;
    let checkpoint = page(&reader, true, 0).await?;
    assert!(has(&checkpoint, "messages", &moderated));
    creator
        .call(GROUP, delete(&moderated, "everyone"), 200)
        .await?;
    author
        .call(GROUP, delete(&withdrawn, "everyone"), 200)
        .await?;
    expect_removed(&desktop, true, cursor(&before), &[&moderated, &withdrawn]).await?;
    expect_removed(
        &reader,
        true,
        cursor(&checkpoint),
        &[&moderated, &withdrawn],
    )
    .await?;
    wait_for(&author, true, 0, |p| has(p, "deletions", &moderated)).await?;
    for device in [&author, &creator, &desktop] {
        let p = page(device, true, 0).await?;
        assert!(has(&p, "messages", &local));
        assert_eq!(p["messages"].as_array().unwrap().len(), 1);
    }
    let end = page(&reader, true, 0).await?;
    assert_eq!(end["messages"], json!([]));
    assert_eq!(end["unreadByPeer"][group].as_u64().unwrap_or(0), 0);
    Ok(())
}
