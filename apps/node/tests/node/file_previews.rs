use super::*;
use base64::engine::general_purpose::STANDARD;

const PREVIEW: &str = "/v1/file-preview";
// One square page with a solid red left half. Check the actual raster, not just MIME.
const PDF: &[u8] = b"%PDF-1.4\n\
1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> /Contents 4 0 R >>\nendobj\n\
4 0 obj\n<< /Length 24 >>\nstream\n1 0 0 rg 0 0 36 72 re f\nendstream\nendobj\n\
xref\n0 5\n0000000000 65535 f\r\n0000000009 00000 n\r\n0000000058 00000 n\r\n\
0000000115 00000 n\r\n0000000217 00000 n\r\n\
trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n290\n%%EOF\n";

fn file(name: &str, bytes: &[u8]) -> Value {
    json!({"kind":"file","name":name,"size":bytes.len(),"jpeg":STANDARD.encode(bytes)})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_preview_is_denied_if_message_is_deleted_during_render() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let socket = dir.path().join("preview.sock");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_first, _, alice, _) = owner(&a, &relay, "Alice").await?;
    let (second, _, bob, _) = owner(&b, &relay, "Bob").await?;
    pair(&a, &alice, &b, &bob)?;
    let sent = alice
        .call(
            "/v1/messages/image",
            json!({"peer":bob.link.remote_id(),"submissionId":Uuid::new_v4(),
                   "body":"","image":file("Map.pdf", PDF)}),
            200,
        )
        .await?;
    let target = json!({"sender":alice.link.remote_id(),"id":sent["message"]["id"]});
    wait_for(&bob, false, 0, |p| has(p, "messages", &target)).await?;
    drop(second);

    let listener = tokio::net::UnixListener::bind(&socket)?;
    let (node, addr) = start_with_preview(&b, &relay, None, Some(&socket)).await?;
    let (received_tx, received_rx) = tokio::sync::oneshot::channel();
    let (reply_tx, reply_rx) = tokio::sync::oneshot::channel::<()>();
    let fake_sidecar = tokio::spawn(async move {
        let (mut peer, _) = listener.accept().await?;
        let mut header = [0u8; 8];
        peer.read_exact(&mut header).await?;
        ensure!(&header[..4] == b"PV1\x01", "unexpected preview request");
        let mut document = vec![0; u32::from_be_bytes(header[4..8].try_into()?) as usize];
        peer.read_exact(&mut document).await?;
        ensure!(document == PDF, "unexpected document bytes");
        let _ = received_tx.send(());
        reply_rx.await?;
        let card = br#"{"pages":1}"#;
        peer.write_u32(card.len() as u32).await?;
        peer.write_all(card).await?;
        Ok::<_, anyhow::Error>(())
    });
    let _ = iroh_relay::tls::default_provider()
        .as_ref()
        .clone()
        .install_default();
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()?;
    let deletion_http = http.clone();
    let url = format!("http://{addr}{PREVIEW}");
    let token = bob.token.clone();
    let request_target = target.clone();
    let pending = tokio::spawn(async move {
        http.post(url)
            .bearer_auth(token)
            .json(&request_target)
            .send()
            .await
    });
    timeout(Duration::from_secs(5), received_rx).await??;
    let mut deletion = target;
    deletion["scope"] = json!("me");
    let deleted = deletion_http
        .post(format!("http://{addr}{DELETE}"))
        .bearer_auth(&bob.token)
        .json(&deletion)
        .send()
        .await?;
    assert_eq!(deleted.status(), 200);
    let _ = reply_tx.send(());
    fake_sidecar.await??;
    assert_eq!(pending.await??.status(), 404);
    drop(node);
    Ok(())
}

#[tokio::test]
async fn preview_service_rejects_invalid_and_oversized_frames() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let socket = dir.path().join("preview.sock");
    let mut service = Process::new(
        Command::new(BIN)
            .arg("preview-service")
            .arg("--socket")
            .arg(&socket)
            .spawn()?,
    );
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        sleep(Duration::from_millis(20)).await;
    }
    ensure!(socket.exists(), "preview service did not start");
    for frame in [
        [b'P', b'V', b'0', 1, 0, 0, 0, 1],
        [b'P', b'V', b'1', 1, 2, 0, 0, 1],
    ] {
        let mut stream = tokio::net::UnixStream::connect(&socket).await?;
        stream.write_all(&frame).await?;
        stream.shutdown().await?;
        let mut byte = [0];
        assert_eq!(
            timeout(Duration::from_secs(1), stream.read(&mut byte)).await??,
            0
        );
    }
    assert!(service.0.try_wait()?.is_none());
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn federated_file_previews_follow_access_to_the_original() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (first, public, alice, _) = owner(&a, &relay, "Alice").await?;
    let (second, _, bob, _) = owner(&b, &relay, "Bob").await?;
    let outsider = member(&public, &alice, &relay, "Eve").await?;
    pair(&a, &alice, &b, &bob)?;
    let aid = alice.link.remote_id();
    let bid = bob.link.remote_id();

    let note = file("Walk.md", b"Meet at the harbour");
    let send = json!({"peer":bid,"submissionId":Uuid::new_v4(),"body":"","image":note});
    let sent = alice.call("/v1/messages/image", send, 200).await?;
    let direct = json!({"sender":aid,"id":sent["message"]["id"]});
    wait_for(&bob, false, 0, |p| has(p, "messages", &direct)).await?;
    outsider.call(PREVIEW, direct.clone(), 404).await?;
    let text = bob.call(PREVIEW, direct.clone(), 200).await?;
    assert_eq!(text, json!({"excerpt":"Meet at the harbour"}));
    assert_eq!(
        bob.call("/v1/image", direct.clone(), 200).await?["jpeg"],
        note["jpeg"]
    );

    let created = alice
        .call(GROUP, json!({"action":"create","members":[bid]}), 200)
        .await?;
    let group = &created["id"];
    wait_for(&bob, true, 0, |p| p["invitations"][0]["id"] == *group).await?;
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
    let send = json!({"action":"send","group":group,"submissionId":Uuid::new_v4(),
                      "body":"","image":file("Map.pdf", PDF)});
    let post = alice.call(GROUP, send, 200).await?;
    let target = json!({"sender":aid,"group":group,"id":post["message"]["id"]});
    wait_for(&bob, true, 0, |p| has(p, "messages", &target)).await?;
    outsider.call(PREVIEW, target.clone(), 400).await?;

    // Reopen Bob's archive. The preview must work over HTTP without a connection
    // to the sender or a thumbnail cached when the message arrived.
    drop(second);
    drop(first);
    let socket = dir.path().join("preview.sock");
    let (unserved, addr) = start_with_preview(&b, &relay, None, Some(&socket)).await?;
    let _ = iroh_relay::tls::default_provider()
        .as_ref()
        .clone()
        .install_default();
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()?;
    let post = |path: &str, data: &Value| http.post(format!("http://{addr}{path}")).json(data);
    let read = |data: &Value| post(PREVIEW, data).bearer_auth(&bob.token);
    for request in [&direct, &target] {
        assert_eq!(post(PREVIEW, request).send().await?.status(), 401);
    }
    assert_eq!(
        read(&direct)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?,
        text
    );
    assert_eq!(
        read(&target)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?,
        json!({})
    );
    drop(unserved);
    let sidecar = Process::new(
        Command::new(BIN)
            .arg("preview-service")
            .arg("--socket")
            .arg(&socket)
            .spawn()?,
    );
    for _ in 0..100 {
        if socket.exists() {
            break;
        }
        sleep(Duration::from_millis(20)).await;
    }
    ensure!(socket.exists(), "preview service did not start");
    let (_reopened, addr) = start_with_preview(&b, &relay, None, Some(&socket)).await?;
    let post = |path: &str, data: &Value| http.post(format!("http://{addr}{path}")).json(data);
    let read = |data: &Value| post(PREVIEW, data).bearer_auth(&bob.token);
    let response = read(&target).send().await?.error_for_status()?;
    assert_eq!(response.headers()["cache-control"], "no-store");
    let card: Value = response.json().await?;
    assert_eq!(card["pages"], 1);
    let jpeg = STANDARD.decode(card["thumbnail"].as_str().context("missing thumbnail")?)?;
    let image = image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg)?.to_rgb8();
    let w = image.width();
    assert!((4..=600).contains(&w) && image.height() == w);
    let [r, g, b] = image.get_pixel(w / 4, w / 2).0;
    assert!(r > 220 && g < 30 && b < 30);
    assert!(image.get_pixel(3 * w / 4, w / 2).0.iter().all(|&c| c > 220));

    let mut action = target.clone();
    action["action"] = json!("image");
    let group_action = |data: &Value| post(GROUP, data).bearer_auth(&bob.token);
    let original: Value = group_action(&action)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(original["jpeg"], STANDARD.encode(PDF));
    drop(sidecar);
    assert_eq!(
        read(&target)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await?,
        json!({})
    );
    let still_available: Value = group_action(&action)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(still_available["jpeg"], STANDARD.encode(PDF));
    action["action"] = json!("delete");
    action["scope"] = json!("me");
    group_action(&action).send().await?.error_for_status()?;
    assert_eq!(read(&target).send().await?.status(), 404);
    Ok(())
}
