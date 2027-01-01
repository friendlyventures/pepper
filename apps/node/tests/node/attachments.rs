use super::*;
use base64::engine::general_purpose::STANDARD;
use std::fmt::Write;

const PREVIEW: &str = "/v1/file-preview";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saved_files_sync_only_to_the_owners_devices() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_server, public, phone, key) = owner(&dir.path().join("alice"), &relay, "Alice").await?;
    let desktop = public.recover(&relay, &key, &phone).await?;
    let guest = member(&public, &phone, &relay, "Sam").await?;
    let me = phone.link.remote_id().to_string();
    let empty = page(&phone, false, 0).await?;
    assert_eq!(empty["canSaveMessages"], true);
    assert_eq!(empty["canPreviewFiles"], true);
    assert_eq!(empty["supportsVoiceWaveforms"], true);
    assert_eq!(empty["messages"], json!([]));
    let data = STANDARD.encode(b"private");
    let file = json!({"kind":"file","name":"note.txt","size":7,"jpeg":data});
    let upload = json!({"peer":me,"submissionId":Uuid::new_v4(),"body":"","image":file});
    let path = "/v1/messages/image";
    public.call(path, upload.clone(), 401).await?;
    let sent = phone.call(path, upload.clone(), 200).await?;
    let id = &sent["message"]["id"];
    assert_eq!(sent["message"]["status"], "delivered");
    assert_eq!(phone.call(path, upload, 200).await?["message"]["id"], *id);
    let target = json!({"sender":me,"id":id});
    phone
        .call(PREVIEW, json!({"sender":me,"id":id,"voice":true}), 404)
        .await?;
    public.call(PREVIEW, target.clone(), 401).await?;
    guest.call(PREVIEW, target.clone(), 404).await?;
    assert_eq!(
        desktop.call(PREVIEW, target.clone(), 200).await?,
        json!({"excerpt":"private"})
    );
    guest.call("/v1/image", target.clone(), 404).await?;
    let fetched = desktop.call("/v1/image", target.clone(), 200).await?;
    assert_eq!(fetched["jpeg"], data);
    let reply = json!({"peer":me,"submissionId":Uuid::new_v4(),"body":"saved","replyTo":target});
    desktop.call("/v1/messages", reply, 200).await?;
    let edit = json!({"id":id,"body":"caption","expectedEditedAt":0});
    guest.call("/v1/messages/edit", edit.clone(), 400).await?;
    desktop.call("/v1/messages/edit", edit, 200).await?;
    for activity in [
        json!({"peer":me,"typing":true}),
        json!({"peer":me,"receipts":[{"id":id,"read":true}]}),
    ] {
        phone.call("/v1/activity", activity, 400).await?;
    }
    let synced = page(&phone, false, 0).await?;
    assert_eq!(synced["messages"][0]["replyTo"], target);
    assert_eq!(synced["messages"][1]["body"], "caption");
    assert_eq!(synced["unreadCount"], 0);
    assert_eq!(page(&guest, false, 0).await?["messages"], json!([]));
    desktop
        .call(DELETE, json!({"sender":me,"id":id,"scope":"me"}), 200)
        .await?;
    phone.call(PREVIEW, target.clone(), 404).await?;
    phone.call("/v1/image", target, 404).await?;
    let mut wav = voice();
    for sample in wav[44..32_044].chunks_exact_mut(2) {
        sample.copy_from_slice(&i16::MIN.to_le_bytes());
    }
    let memo =
        json!({"kind":"voice","durationMs":2000,"size":wav.len(),"jpeg":STANDARD.encode(wav)});
    let upload = json!({"peer":me,"submissionId":Uuid::new_v4(),"body":"","image":memo});
    let sent = phone.call(path, upload, 200).await?;
    let target = json!({"sender":me,"id":sent["message"]["id"],"voice":true});
    public.call(PREVIEW, target.clone(), 401).await?;
    guest.call(PREVIEW, target.clone(), 404).await?;
    let expected = [vec![255; 24], vec![0; 24]].concat();
    assert_eq!(
        desktop.call(PREVIEW, target, 200).await?,
        json!({"waveform":expected})
    );
    Ok(())
}

// Two seconds of silence. The payload alone exceeds the ordinary request limit.
fn voice() -> Vec<u8> {
    let mut wav = b"RIFF".to_vec();
    wav.extend(64_036u32.to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes()); // PCM
    wav.extend(1u16.to_le_bytes()); // mono
    wav.extend(16_000u32.to_le_bytes());
    wav.extend(32_000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(64_000u32.to_le_bytes());
    wav.resize(64_044, 0);
    wav
}

fn check_message(message: &Value, metadata: &Value, body: &str) {
    assert_eq!(&message["attachment"], metadata);
    assert!(message.get("image").is_none());
    assert_eq!(message["body"], body);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reuse_requires_visible_media_in_the_senders_archive() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_first, public, alice, _) = owner(&a, &relay, "Alice").await?;
    let (_second, _, bob, _) = owner(&b, &relay, "Bob").await?;
    let eve = member(&public, &alice, &relay, "Eve").await?;
    pair(&a, &alice, &b, &bob)?;
    let aid = alice.link.remote_id().to_string();
    let bid = bob.link.remote_id().to_string();
    let mut bytes = Vec::new();
    jpeg_encoder::Encoder::new(&mut bytes, 80).encode(
        &[120; 3],
        1,
        1,
        jpeg_encoder::ColorType::Rgb,
    )?;
    let mut hash = String::new();
    for byte in Sha256::digest(&bytes) {
        write!(hash, "{byte:02x}")?;
    }
    let encoded = STANDARD.encode(&bytes);
    let image = json!({"width":1,"height":1,"sha256":hash});
    let direct = json!({"submissionId":Uuid::new_v4(),"peer":bid,"body":"photo","image":image});
    const UPLOAD: &str = "/v1/messages/image";
    public.call(UPLOAD, direct.clone(), 401).await?;
    let mut malformed = direct.clone();
    malformed["image"]["sha256"] = json!(hash.to_uppercase());
    alice.call(UPLOAD, malformed, 400).await?;
    alice.call(UPLOAD, direct.clone(), 428).await?;
    let mut raw = direct.clone();
    raw["image"]["jpeg"] = json!(encoded);
    alice.call(UPLOAD, raw.clone(), 400).await?;
    raw["image"].as_object_mut().unwrap().remove("sha256");
    let original = alice.call(UPLOAD, raw, 200).await?;
    let id = &original["message"]["id"];
    assert_eq!(
        alice.call(UPLOAD, direct.clone(), 200).await?["message"]["id"],
        *id
    );

    // Alice's photo can be sent into a different chat without any payload.
    // Even with the correct digest, another account on Alice's node cannot.
    let create = json!({"action":"create","title":"Notes","members":[]});
    let group = alice.call(GROUP, create.clone(), 200).await?;
    let other = eve.call(GROUP, create, 200).await?;
    let mut post = json!({"action":"send","group":other["id"],"submissionId":Uuid::new_v4(),
                          "body":"saved","image":image});
    eve.call(GROUP, post.clone(), 428).await?;
    post["group"] = group["id"].clone();
    let mut invalid = post.clone();
    invalid["image"]["height"] = json!(2);
    alice.call(GROUP, invalid, 400).await?;
    let sent = alice.call(GROUP, post.clone(), 200).await?;
    let copy = &sent["message"]["id"];
    assert_eq!(alice.call(GROUP, post, 200).await?["message"]["id"], *copy);
    alice
        .call(
            DELETE,
            json!({"sender":aid,"id":id,"scope":"everyone"}),
            200,
        )
        .await?;
    let mut target = json!({"action":"image","group":group["id"],"sender":aid,"id":copy});
    assert_eq!(
        alice.call(GROUP, target.clone(), 200).await?["jpeg"],
        encoded
    );
    let mut resend = direct;
    resend["submissionId"] = json!(Uuid::new_v4());
    let restored = alice.call(UPLOAD, resend.clone(), 200).await?;
    let new_id = &restored["message"]["id"];
    assert_ne!(id, new_id);
    alice
        .call(DELETE, json!({"sender":aid,"id":new_id,"scope":"me"}), 200)
        .await?;

    // Even when group replication needs to retain its original post, it
    // must never double as a source after the last visible copy is hidden.
    target["action"] = json!("delete");
    target["scope"] = json!("me");
    alice.call(GROUP, target, 200).await?;
    resend["submissionId"] = json!(Uuid::new_v4());
    alice.call(UPLOAD, resend, 428).await?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn files_and_voice_cross_nodes_without_becoming_photos() -> Result<()> {
    // Allow setup and cleanup their original minute in addition to the recovery window.
    timeout(Duration::from_secs(120), round_trip()).await?
}

async fn round_trip() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (sender, public, alice, _) = owner(&a, &relay, "Alice").await?;
    let (second, _, bob, _) = owner(&b, &relay, "Bob").await?;
    let outsider = member(&public, &alice, &relay, "Eve").await?;
    pair(&a, &alice, &b, &bob)?;
    let aid = alice.link.remote_id().to_string();
    let bid = bob.link.remote_id().to_string();
    assert_eq!(page(&alice, false, 0).await?["canSendAttachments"], true);

    // Exercise the larger transport budget, immutable retries, and lazy retrieval.
    const UPLOAD: &str = "/v1/messages/image";
    let mut bytes = vec![0x85; 512 * 1024];
    let file = json!({"kind":"file","name":"résumé.pdf","size":bytes.len()});
    let mut request = json!({"submissionId":Uuid::new_v4(),"peer":bid,"body":"notes","image":file});
    let data = STANDARD.encode(&bytes);
    request["image"]["jpeg"] = json!(data);
    let mut invalid = request.clone();
    invalid["image"]["name"] = json!("../escape");
    alice.call(UPLOAD, invalid, 400).await?;
    let sent = alice.call(UPLOAD, request.clone(), 200).await?;
    check_message(&sent["message"], &file, "notes");
    let target = json!({"sender":aid,"id":sent["message"]["id"]});
    bytes[0] ^= 1;
    let mut changed = request.clone();
    changed["image"]["jpeg"] = json!(STANDARD.encode(&bytes));
    alice.call(UPLOAD, changed, 409).await?;
    let inbox = wait_for(&bob, false, 0, |p| has(p, "messages", &target)).await?;
    check_message(&inbox["messages"][0], &file, "notes");
    // A malformed PDF stays downloadable, without a misleading preview.
    assert_eq!(bob.call(PREVIEW, target.clone(), 200).await?, json!({}));
    outsider.call("/v1/image", target.clone(), 404).await?;
    let fetched = bob.call("/v1/image", target.clone(), 200).await?;
    assert!(fetched["jpeg"] == data);

    let created = alice
        .call(GROUP, json!({"action":"create","members":[bid]}), 200)
        .await?;
    let group = created["id"].as_str().context("group ID")?;
    wait_for(&bob, true, 0, |p| p["invitations"][0]["id"] == group).await?;
    bob.call(
        GROUP,
        json!({"action":"respond","accept":true,"group":group}),
        200,
    )
    .await?;
    wait_for(&alice, true, 0, |p| {
        p["groups"][0]["group"]["members"]
            .as_array()
            .is_some_and(|m| m.len() == 2)
    })
    .await?;

    let wav = voice();
    let memo = json!({"kind":"voice","durationMs":2000,"size":wav.len()});
    let mut post =
        json!({"action":"send","submissionId":Uuid::new_v4(),"group":group,"body":"","image":memo});
    let encoded = STANDARD.encode(wav);
    post["image"]["jpeg"] = json!(encoded);
    let mut invalid = post.clone();
    invalid["image"]["durationMs"] = json!(1000);
    alice.call(GROUP, invalid, 400).await?;
    let echo = alice.call(GROUP, post.clone(), 200).await?;
    check_message(&echo["message"], &memo, "");
    assert_eq!(
        alice.call(GROUP, post, 200).await?["message"]["id"],
        echo["message"]["id"]
    );
    let fetch = json!({"action":"image","sender":aid,"group":group,"id":echo["message"]["id"]});
    let group_inbox = wait_for(&bob, true, 0, |p| has(p, "messages", &fetch)).await?;
    check_message(&group_inbox["messages"][0], &memo, "");
    assert!(bob.call(GROUP, fetch.clone(), 200).await?["jpeg"] == encoded);
    let mut voice_ref = json!({"group":group,"sender":aid,"id":fetch["id"]});
    bob.call(PREVIEW, voice_ref.clone(), 404).await?;
    voice_ref["voice"] = json!(true);
    assert_eq!(
        bob.call(PREVIEW, voice_ref.clone(), 200).await?,
        json!({"waveform":vec![0;48]})
    );
    // A delayed device receipt must keep its original timestamp across nodes.
    let id = fetch["id"].as_str().unwrap();
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis() as i64;
    let mark = json!({"action":"read","group":group,"ids":[id],"readAt":{(id):at}});
    bob.call(GROUP, mark, 200).await?;
    let read = wait_for(&alice, true, 0, |p| p["messages"][0]["status"] == "read").await?;
    assert_eq!(read["messages"][0]["readAt"], at);
    let mut delete = fetch.clone();
    delete["action"] = json!("delete");
    delete["scope"] = json!("everyone");
    alice.call(GROUP, delete, 200).await?;
    expect_removed(&bob, true, cursor(&group_inbox), &[&fetch]).await?;
    for device in [&alice, &bob] {
        device.call(PREVIEW, voice_ref.clone(), 404).await?;
        device.call(GROUP, fetch.clone(), 404).await?;
    }

    // A second file can queue while the recipient is offline. Use different
    // bytes so a cached copy of the first upload can't satisfy the download.
    drop(second);
    let retry = alice.call(UPLOAD, request.clone(), 200).await?;
    assert_eq!(retry["message"]["id"], target["id"]);
    request["submissionId"] = json!(Uuid::new_v4());
    let offline_data = STANDARD.encode(&bytes);
    request["image"]["jpeg"] = json!(offline_data);
    let queued = alice.call(UPLOAD, request.clone(), 200).await?;
    check_message(&queued["message"], &file, "notes");
    let offline = json!({"sender":aid,"id":queued["message"]["id"]});
    assert_ne!(offline["id"], target["id"]);
    assert_eq!(
        alice.call(UPLOAD, request, 200).await?["message"]["id"],
        offline["id"]
    );
    alice.send(&bid, "after offline upload", 200).await?;
    let (_online, _) = start(&b, &relay, None).await?;
    let bob = Phone::connect(&relay, &bid, &bob.token).await?;
    // A stale route can take three 10 s connects before a rescan. Allow a
    // fourth attempt, 1 + 2 + 4 s backoff, jitter and local file transfer.
    if let Err(error) = bob
        .expect_received_within(&aid, "after offline upload", Duration::from_secs(60))
        .await
    {
        let pending = match timeout(Duration::from_secs(2), page(&alice, false, 0)).await {
            Ok(Ok(sync)) => sync["messages"].as_array().map(|messages| {
                messages
                    .iter()
                    .filter(|m| m["recipient"] == bid && m["status"] == "saved")
                    .count()
            }),
            _ => None,
        };
        let stage = sender.last_delivery_stage();
        return Err(error.context(format!(
            "after Bob restarted: Alice pending for Bob={pending:?}, last stall stage={stage:?}"
        )));
    }
    let final_page = page(&bob, false, 0).await?;
    assert_eq!(final_page["messages"].as_array().unwrap().len(), 3);
    assert!(has(&final_page, "messages", &offline));
    assert!(bob.call("/v1/image", offline, 200).await?["jpeg"] == offline_data);
    assert!(bob.call("/v1/image", target.clone(), 200).await?["jpeg"] == data);
    let mut delete = target.clone();
    delete["scope"] = json!("everyone");
    alice.call(DELETE, delete, 200).await?;
    expect_removed(&bob, false, cursor(&final_page), &[&target]).await?;
    bob.call("/v1/image", target, 404).await?;
    Ok(())
}
