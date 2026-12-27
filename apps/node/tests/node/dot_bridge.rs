//! Disposable Iroh → Python worker → HTTPS → MCP acceptance. No deployed services.
//! See examples/dot-bridge/README.md for the standalone checkout and test setup.
use super::bot_acceptance::{disposable_admin, drain, post, sync};
use super::*;
use std::{fs, io::Write, path::PathBuf, process::Stdio};

async fn group_answer(phone: &Phone, bot: &str, source: &Value) -> Result<Value> {
    let matches = |m: &Value| m["sender"] == bot && m["replyTo"]["id"] == source["id"];
    let page = super::wait_for(phone, true, 0, |page| {
        page["messages"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(matches))
    })
    .await
    .context("missing threaded group reply")?;
    let reply = page["messages"]
        .as_array()
        .context("messages")?
        .iter()
        .find(|m| matches(m))
        .context("group reply")?;
    ensure!(
        reply["replyTo"]["sender"] == source["sender"]
            && reply["body"]
                == format!(
                    "Group reply to {}",
                    source["body"].as_str().context("group text")?
                )
    );
    Ok(reply.clone())
}

fn credential(dir: &Path, secret: &str) -> Result<tempfile::NamedTempFile> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    writeln!(file, "{secret}")?;
    Ok(file)
}

async fn revision(phone: &Phone, bot: &str) -> Result<Value> {
    let page = sync(phone, false, 0).await?;
    let contact = page["contacts"]
        .as_array()
        .context("contacts")?
        .iter()
        .find(|c| c["id"] == bot)
        .context("bot not assigned")?;
    ensure!(contact["bot"]["accessRevision"].is_string());
    Ok(contact["bot"]["accessRevision"].clone())
}

async fn wait_for(dir: &Path, stage: &str, processes: &mut [&mut Process]) -> Result<()> {
    // SIGKILL leaves the old bot session leased until QUIC or the node's
    // 60-second idle timeout notices. Allow for the reconnect backoff too.
    timeout(Duration::from_secs(150), async {
        while !dir.join(stage).exists() {
            for (index, child) in processes.iter_mut().enumerate() {
                if let Some(status) = child.0.try_wait()? {
                    anyhow::bail!("child {index} exited ({status}) waiting for {stage}");
                }
            }
            sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    })
    .await
    .with_context(|| format!("timeout waiting for {stage}"))?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the Dot bridge worker venv, Node.js and OpenSSL"]
async fn dot_bridge_owner_dm() -> Result<()> {
    let bridge = std::env::var_os("PEPPER_DOT_BRIDGE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dot-pepper-bridge")
        })
        .canonicalize()
        .context("check out dot-pepper-bridge beside Pepper or set PEPPER_DOT_BRIDGE_DIR")?;
    let python = std::env::var_os("PEPPER_DOT_BRIDGE_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| bridge.join("worker/.venv/bin/python"));
    ensure!(
        python.is_file(),
        "create the bridge worker virtual environment or set PEPPER_DOT_BRIDGE_PYTHON"
    );
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let data = root.join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, grant["id"].as_str().context("node")?, "").await?;
    let (owner, _) = public.enroll(&relay, &grant, "Owner").await?;
    let remote = root.join("remote");
    let (_remote, _, guest, _) = super::owner(&remote, &relay, "Guest").await?;
    pair(&data, &owner, &remote, &guest)?;
    let outsider = member(&public, &owner, &relay, "Outside the group").await?;
    let id = owner.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let created = admin
        .call(
            "create",
            json!({
                "name":"Dot test", "description":"Local test",
                "requestId":Uuid::new_v4(), "photo":null
            }),
        )
        .await?;
    let bot = created["id"].as_str().context("no bot")?;
    // Permit an outsider to DM the bot to exercise the worker's own gate.
    // The group guest must be able to invoke the bot without a DM assignment.
    admin
        .call(
            "assign",
            json!({"id":bot,"people":[id,outsider.link.remote_id()],"assigned":true}),
        )
        .await?;
    let detail = admin.call("detail", json!({"id":bot})).await?;
    let token = detail["token"].as_str().context("no token")?;
    let group = owner
        .call(
            GROUP,
            json!({"action":"create","members":[guest.link.remote_id()],"title":"Dot test"}),
            200,
        )
        .await?;
    let group = group["id"].as_str().context("group")?;
    super::wait_for(&guest, true, 0, |p| p["invitations"][0]["id"] == group).await?;
    guest
        .call(
            GROUP,
            json!({"action":"respond","accept":true,"group":group}),
            200,
        )
        .await?;
    super::wait_for(&owner, true, 0, |p| {
        p["groups"][0]["group"]["members"]
            .as_array()
            .is_some_and(|m| m.len() == 2)
    })
    .await?;
    let policy = admin.call("bot-access", json!({"id":bot})).await?;
    let selected = admin
        .call(
            "set-bot-access",
            json!({
                "id":bot, "revision":policy["revision"], "groupMode":"selected",
                "groups":[group], "ownerAlerts":true, "directMessages":true
            }),
        )
        .await?;
    let cert = root.join("cert.pem");
    let key = root.join("key.pem");
    ensure!(
        Command::new("openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:P-256",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
                "-addext",
                "subjectAltName=IP:127.0.0.1",
                "-keyout"
            ])
            .arg(key)
            .arg("-out")
            .arg(&cert)
            .stderr(Stdio::null())
            .status()?
            .success(),
        "failed to create ephemeral certificate"
    );
    let secret = || format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let site = secret();
    let worker = secret();
    let token_file = credential(root, token)?;
    let site_file = credential(root, &site)?;
    let worker_file = credential(root, &worker)?;
    let mut gateway = Process::new(
        Command::new("node")
            .arg("tests/node/dot_bridge.mjs")
            .arg(root)
            .arg(bridge.join("gateway"))
            .env_clear()
            .env("PATH", std::env::var_os("PATH").context("PATH")?)
            .env("BRIDGE_SITE_TOKEN", &site)
            .env("BRIDGE_WORKER_TOKEN", &worker)
            .spawn()
            .context("start test gateway")?,
    );
    wait_for(root, "origin", &mut [&mut gateway]).await?;
    let origin = fs::read_to_string(root.join("origin"))?;
    let spawn = || -> Result<Process> {
        Ok(Process::new(
            Command::new(&python)
                .arg(bridge.join("worker/worker.py"))
                .env_clear()
                .env("PEPPER_NODE_ID", id.to_string())
                .env("PEPPER_BOT_ID", bot)
                .env("PEPPER_BOT_TOKEN_FILE", token_file.path())
                .env("PEPPER_OWNER_PHOTOS", "1")
                .env("PEPPER_GROUP_REPLIES", "1")
                .env("PEPPER_RELAY_URLS", relay.as_str())
                .env("BRIDGE_URL", &origin)
                .env("BRIDGE_CA_FILE", &cert)
                .env("BRIDGE_SITE_TOKEN_FILE", site_file.path())
                .env("BRIDGE_WORKER_TOKEN_FILE", worker_file.path())
                .env("BRIDGE_TEST_LOOPBACK", "1")
                .env("BRIDGE_STATE_DIR", root.join("state"))
                .spawn()
                .context("start worker with local venv")?,
        ))
    };
    let mut first = spawn()?;
    timeout(Duration::from_secs(45), async {
        while admin.call("detail", json!({"id":bot})).await?["bot"]["status"] != "connected" {
            if let Some(status) = first.0.try_wait()? {
                anyhow::bail!("worker startup failed ({status})");
            }
            sleep(Duration::from_millis(200)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("worker did not authenticate")??;
    let access = revision(&owner, bot).await?;
    let outsider_access = revision(&outsider, bot).await?;
    outsider
        .call(
            "/v1/messages",
            json!({
                "submissionId":Uuid::new_v4(), "peer":bot,
                "accessRevision":outsider_access, "body":"Guest DM"
            }),
            200,
        )
        .await?;
    let added = owner
        .call(
            "/v1/bots/group",
            json!({
                "group":group, "id":bot,
                "accessRevision":access, "requestId":Uuid::new_v4()
            }),
            200,
        )
        .await?;
    let roster = super::wait_for(&guest, true, 0, |p| {
        // The seat arrives before its signed profile and current policy epoch.
        p["groups"][0]["group"]["members"]
            .as_array()
            .is_some_and(|members| {
                members
                    .iter()
                    .any(|m| m["id"] == bot && m["bot"]["status"] == "connected")
            })
    })
    .await?;
    let guest_revision = &roster["groups"][0]["group"]["botAccessRevision"];
    ensure!(
        roster["groups"][0]["group"]["members"]
            .as_array()
            .context("group members")?
            .iter()
            .any(|m| m["id"] == bot && m["bot"]["assigned"] == false),
        "guest should see the bot without a direct assignment"
    );
    // Plain text and replies to people must never reach either responder.
    let ordinary = post(&owner, group, "@Dot group", json!({})).await?;
    super::wait_for(&guest, true, 0, |p| has(p, "messages", &ordinary)).await?;
    post(
        &guest,
        group,
        "Human followup",
        json!({
            "botAccessRevision":guest_revision,
            "replyTo":{"id":ordinary["id"],"sender":ordinary["sender"]}
        }),
    )
    .await
    .context("ordinary reply")?;
    let mention = post(
        &owner,
        group,
        "Dot group",
        json!({
            "botAccessRevision":added["botAccessRevision"],
            "mentions":[{"id":bot,"start":0,"length":3}]
        }),
    )
    .await
    .context("owner mention")?;
    group_answer(&guest, bot, &mention).await?;
    let guest_mention = post(
        &guest,
        group,
        "Dot guest",
        json!({
            "botAccessRevision":guest_revision,
            "mentions":[{"id":bot,"start":0,"length":3}]
        }),
    )
    .await
    .context("remote guest mention")?;
    let answer = group_answer(&guest, bot, &guest_mention).await?;
    let followup = post(
        &guest,
        group,
        "Followup",
        json!({
            "botAccessRevision":guest_revision, "replyTo":{"id":answer["id"],"sender":bot}
        }),
    )
    .await
    .context("remote guest reply")?;
    group_answer(&owner, bot, &followup).await?;
    // Withdraw group access while Dot holds a real event. The established
    // stream is invalidated, but the same worker must resume owner DMs.
    post(
        &guest,
        group,
        "Withdrawn",
        json!({
            "botAccessRevision":guest_revision, "replyTo":{"id":answer["id"],"sender":bot}
        }),
    )
    .await
    .context("remote guest pending reply")?;
    wait_for(root, "handling_group", &mut [&mut gateway, &mut first]).await?;
    admin
        .call(
            "set-bot-access",
            json!({
                "id":bot, "revision":selected["revision"], "groupMode":"none",
                "groups":[], "ownerAlerts":true, "directMessages":true
            }),
        )
        .await?;
    wait_for(root, "withdrawn", &mut [&mut gateway, &mut first]).await?;
    let access = revision(&owner, bot).await?;
    // A captionless photo must arrive as actual pixels, even after replay.
    let mut jpeg = Vec::new();
    let mut rgb = vec![0u8; 512 * 512 * 3];
    for (i, pixel) in rgb.chunks_exact_mut(3).enumerate() {
        let shade = ((i % 512 * 7 + i / 512 * 13) % 256) as u8;
        pixel.fill(shade);
    }
    jpeg_encoder::Encoder::new(&mut jpeg, 78).encode(
        &rgb,
        512,
        512,
        jpeg_encoder::ColorType::Rgb,
    )?;
    ensure!(jpeg.len() > 32_768 && jpeg.len() <= 393_216);
    let dm = owner
        .call(
            "/v1/messages/image",
            json!({
                "submissionId":Uuid::new_v4(), "peer":bot,
                "accessRevision":access, "body":"",
                "image":{"width":512,"height":512,
                    "jpeg":base64::engine::general_purpose::STANDARD.encode(&jpeg)}
            }),
            200,
        )
        .await?;
    wait_for(root, "stored", &mut [&mut gateway, &mut first]).await?;
    // The agent has not fetched the photo. A durable bridge receipt is
    // already visible, independently of the eventual reply and final ACK.
    let progress = async |active: bool| {
        timeout(Duration::from_secs(15), async {
            loop {
                let page = sync(&owner, false, 0).await?;
                let item = page["messages"]
                    .as_array()
                    .context("messages")?
                    .iter()
                    .find(|m| m["id"] == dm["message"]["id"])
                    .context("photo")?;
                ensure!(item["readAt"].is_null());
                let typing = page["typing"]
                    .as_array()
                    .context("typing")?
                    .contains(&json!(bot));
                if !active {
                    ensure!(!typing, "typing before the agent opened the photo");
                }
                if item["status"] == "delivered" && active == typing {
                    break;
                }
                sleep(Duration::from_millis(100)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await
        .context("missing delivery or typing")?
    };
    progress(false).await?;
    fs::write(root.join("read"), "")?;
    progress(true).await?;
    sleep(Duration::from_millis(6500)).await;
    ensure!(
        sync(&owner, false, 0).await?["typing"]
            .as_array()
            .context("typing")?
            .contains(&json!(bot)),
        "typing lease was not renewed"
    );
    fs::write(root.join("answer"), "")?;
    wait_for(root, "received", &mut [&mut gateway, &mut first]).await?;
    let received = fs::read(root.join("seen.jpg"))?;
    let decoded = jpeg_decoder::Decoder::new(received.as_slice()).decode()?;
    let original = jpeg_decoder::Decoder::new(jpeg.as_slice()).decode()?;
    ensure!(decoded.len() == original.len());
    let error: usize = decoded
        .iter()
        .zip(&original)
        .map(|(a, b)| a.abs_diff(*b) as usize)
        .sum();
    ensure!(error / decoded.len() < 35, "photo changed in transit");
    drop(first);
    fs::write(root.join("resume"), "")?;
    let mut second = spawn()?;
    wait_for(root, "completed", &mut [&mut gateway, &mut second]).await?;
    // The original devices can time out while the replacement acquires the lease.
    let owner = Phone::connect(&relay, &id.to_string(), &owner.token).await?;
    ensure!(
        !sync(&owner, false, 0).await?["typing"]
            .as_array()
            .context("typing")?
            .contains(&json!(bot)),
        "late typing after reply"
    );
    let outsider = Phone::connect(
        &relay,
        &outsider.link.remote_id().to_string(),
        &outsider.token,
    )
    .await?;
    let messages = drain(&owner, false, &mut 0, bot).await?;
    ensure!(
        messages.len() == 2
            && messages[0]["body"] == "Owner reply"
            && messages[0]["image"]["width"] == 1
            && messages[0]["image"]["height"] == 1
            && messages[0]["replyTo"]["id"] == dm["message"]["id"]
            && messages[1]["body"] == "Owner alert"
            && messages[1]["replyTo"].is_null(),
        "expected exactly one threaded reply and one standalone notification"
    );
    ensure!(
        drain(&outsider, false, &mut 0, bot).await?.is_empty(),
        "non-owner DM received a reply"
    );
    ensure!(
        drain(&owner, true, &mut 0, group)
            .await?
            .iter()
            .filter(|m| m["sender"] == bot && m["botNotice"] != true)
            .count()
            == 3,
        "expected exactly three threaded group replies"
    );
    admin
        .call("revoke", json!({"id":bot,"requestId":Uuid::new_v4()}))
        .await?;
    timeout(Duration::from_secs(45), async {
        loop {
            if let Some(status) = second.0.try_wait()? {
                ensure!(
                    status.code() == Some(78),
                    "worker failed to stop on revoked authorization"
                );
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .context("worker did not stop after revocation")??;
    Ok(())
}
