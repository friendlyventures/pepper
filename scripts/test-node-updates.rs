// Invoked by test-node-updates.mjs only. Use real passkey registration and
// authenticated Iroh sessions, never edit a database or a production node.
include!("../apps/node/tests/node.rs");

const UPDATES: &str = "/v1/node/updates";

async fn reconnect(relay: &RelayUrl, previous: &Phone) -> Result<Phone> {
    Phone::connect(
        relay,
        &previous.link.remote_id().to_string(),
        &previous.token,
    )
    .await
}

async fn wait_for_phase(
    admin: &bot_acceptance::Admin,
    phase: &str,
    version: &str,
    timeout_seconds: u64,
) -> Result<Value> {
    let start = tokio::time::Instant::now();
    let mut last = Value::Null;
    loop {
        // A short unreachable interval while the child process changes is expected.
        if let Ok(response) = admin.call("updates", json!({"action":"status"})).await {
            if response["phase"] == phase && response["current"] == version {
                return Ok(response);
            }
            ensure!(
                response["phase"] != "failed",
                "launcher failed: {}",
                response["detail"]
            );
            last = response["phase"].clone();
        }
        ensure!(
            start.elapsed() < Duration::from_secs(timeout_seconds),
            "didn't reach {phase} at {version}, last phase {last}"
        );
        sleep(Duration::from_millis(350)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn container_updates() -> Result<()> {
    let name = std::env::var("TEST_CONTAINER")?;
    let ui = std::env::var("TEST_SETUP")?.parse()?;
    let relay: RelayUrl = std::env::var("TEST_RELAY")?.parse()?;
    let origin = format!("http://{ui}");
    let grant = setup(ui, 200).await?;
    let id = grant["id"].as_str().context("missing node ID")?;
    let public = Phone::connect(&relay, id, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Test Owner").await?;
    let desktop = public.recover(&relay, &key, &owner).await?;
    let guest = member(&public, &owner, &relay, "Test Member").await?;
    let guest_id = guest.link.remote_id().to_string();
    let status = json!({"action":"status"});
    let initial = owner.call(UPDATES, status.clone(), 200).await?;
    ensure!(initial["automatic"] == false);
    ensure!(page(&guest, false, 0).await?.get("nodeUpdates").is_none());
    guest.call(UPDATES, status.clone(), 403).await?;
    public.call(UPDATES, status.clone(), 401).await?;
    let hour = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs()
        / 3600
        + 8)
        % 24;
    let enable = json!({"action":"configure","automatic":true,"hour":hour});
    guest.call(UPDATES, enable.clone(), 403).await?;
    let output = Command::new("docker")
        .args([
            "exec",
            &name,
            "pepper-node",
            "admin-code",
            "--data",
            "/data",
        ])
        .output()?;
    ensure!(output.status.success(), "admin code failed");
    let admin = bot_acceptance::Admin::login(
        &origin,
        std::str::from_utf8(&output.stdout)?.trim(),
        id.parse()?,
    )
    .await?;
    admin.call("updates", enable).await?;
    for phone in [&owner, &desktop] {
        wait_for(phone, false, 0, |p| {
            p["nodeUpdates"]["hour"] == hour && p["nodeUpdates"]["automatic"] == true
        })
        .await?;
    }
    owner
        .call(
            UPDATES,
            json!({"action":"configure","automatic":false,"hour":hour}),
            200,
        )
        .await?;
    wait_for(&desktop, false, 0, |p| {
        p["nodeUpdates"]["automatic"] == false
    })
    .await?;
    let initial = admin.call("updates", status.clone()).await?;
    ensure!(initial["automatic"] == false && initial["hour"] == hour);
    eprintln!("PASS web admin, two owner devices, member and anonymous access");
    owner.send(&guest_id, "before update", 200).await?;
    guest.expect_received(id, "before update").await?;
    owner.call(UPDATES, json!({"action":"check"}), 200).await?;
    let offer = wait_for_phase(&admin, "idle", "0.63.0", 30).await?;
    ensure!(offer["available"] == "0.63.1", "no update offer");
    let install = json!({"action":"install","version":"0.63.1","requestId":Uuid::new_v4()});
    guest.call(UPDATES, install.clone(), 403).await?;
    let job = desktop.call(UPDATES, install.clone(), 200).await?;
    ensure!(job["requestId"] == install["requestId"]);
    let interrupt = std::env::var("PEPPER_TEST_INTERRUPT").as_deref() == Ok("1");
    let phase = if interrupt { "checking" } else { "updated" };
    let installed = wait_for_phase(&admin, phase, "0.63.1", 115).await?;
    ensure!(installed["requestId"] == install["requestId"]);
    let owner = reconnect(&relay, &owner).await?;
    let guest = reconnect(&relay, &guest).await?;
    let desktop = reconnect(&relay, &desktop).await?;
    ensure!(page(&owner, false, 0).await?["nodeVersion"] == "0.63.1");
    ensure!(
        owner.call(UPDATES, install, 200).await?["phase"] == phase,
        "request replay"
    );
    guest.expect_received(id, "before update").await?;
    guest.send(id, "after update", 200).await?;
    desktop.expect_received(&guest_id, "after update").await?;
    let (previous, bad) = if interrupt {
        // Both owner devices must see the write made by the uncommitted trial.
        for args in [vec!["kill", "--signal=KILL", &name], vec!["start", &name]] {
            ensure!(Command::new("docker").args(args).output()?.status.success());
        }
        ("0.63.0", job)
    } else {
        eprintln!("PASS signed app install and probation, device access and delivery");
        std::fs::write(std::env::var("TEST_CHANNEL")?, "0.63.2")?;
        admin.call("updates", json!({"action":"check"})).await?;
        ensure!(wait_for_phase(&admin, "idle", "0.63.1", 30).await?["available"] == "0.63.2");
        let bad = json!({"action":"install","version":"0.63.2","requestId":Uuid::new_v4()});
        admin.call("updates", bad.clone()).await?;
        ("0.63.1", bad)
    };
    let back = wait_for_phase(&admin, "rolledBack", previous, 70).await?;
    ensure!(back["requestId"] == bad["requestId"] && back["available"].is_null());
    let owner = reconnect(&relay, &owner).await?;
    let guest = reconnect(&relay, &guest).await?;
    let desktop = reconnect(&relay, &desktop).await?;
    for phone in [&owner, &desktop] {
        let p = page(phone, false, 0).await?;
        ensure!(p["nodeVersion"] == previous && p["nodeUpdates"]["phase"] == "rolledBack");
        ensure!(p["nodeUpdates"]["automatic"] == false && p["nodeUpdates"]["hour"] == hour);
        let messages = p["messages"].as_array().context("missing messages")?;
        for text in ["before update", "after update"] {
            ensure!(
                messages.iter().filter(|m| m["body"] == text).count() == 1,
                "message lost or duplicated"
            );
        }
    }
    let js = reqwest::get(format!("{origin}/admin.js"))
        .await?
        .text()
        .await?;
    ensure!(
        js.contains("// test release 0.63.1") != interrupt,
        "wrong admin release"
    );
    owner.send(&guest_id, "after rollback", 200).await?;
    guest.expect_received(id, "after rollback").await?;
    guest.call(UPDATES, status, 403).await?;
    if interrupt {
        eprintln!("PASS abrupt termination after confirmed delivery, rollback and resync");
        return Ok(());
    }
    eprintln!(
        "PASS web-triggered failed upgrade, automatic rollback, identity, archive and traffic checks"
    );
    let reboot = Command::new("docker").args(["restart", &name]).output()?;
    ensure!(reboot.status.success(), "Docker restart failed");
    let persisted = wait_for_phase(&admin, "rolledBack", "0.63.1", 40).await?;
    ensure!(persisted["available"].is_null() && persisted["hour"] == hour);
    let owner = reconnect(&relay, &owner).await?;
    let desktop = reconnect(&relay, &desktop).await?;
    let guest = reconnect(&relay, &guest).await?;
    guest.expect_received(id, "after rollback").await?;
    desktop.expect_received(&guest_id, "after update").await?;
    let p = page(&owner, false, 0).await?;
    ensure!(p["nodeVersion"] == "0.63.1" && p["nodeUpdates"]["hour"] == hour);
    eprintln!("PASS container restart, failed release quarantine and paired client sync");
    std::fs::write(std::env::var("TEST_CHANNEL")?, "0.63.3")?;
    let active = (hour + 16) % 24;
    owner
        .call(
            UPDATES,
            json!({"action":"configure","automatic":true,"hour":active}),
            200,
        )
        .await?;
    admin.call("updates", json!({"action":"check"})).await?;
    let ready = wait_for_phase(&admin, "idle", "0.63.1", 25).await?;
    ensure!(ready["available"] == "0.63.3" && ready["automatic"] == true);
    drop((owner, desktop, guest));
    let recovered = wait_for_phase(&admin, "rolledBack", "0.63.1", 135).await?;
    ensure!(recovered["requestId"].is_string() && recovered["requestId"] != bad["requestId"]);
    ensure!(recovered["automatic"] == true && recovered["available"].is_null());
    eprintln!("PASS scheduled automatic install and rollback without a connected app");
    Ok(())
}
