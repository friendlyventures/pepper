//! A controlled loss of both direct paths. The answerer's home alone is
//! configured to forward, using a fresh listener and two independent grants.
use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires both test workers built by tests/calling/run.py"]
async fn private_voice() -> Result<()> {
    timeout(Duration::from_secs(90), exercise(false)).await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires both test workers built by tests/calling/run.py"]
async fn private_recovery() -> Result<()> {
    timeout(Duration::from_secs(90), exercise(true)).await?
}

fn init(data: &Path) -> Result<EndpointId> {
    let out = Command::new(BIN)
        .args(["init", "--data"])
        .arg(data)
        .output()?;
    ensure!(out.status.success());
    Ok(std::str::from_utf8(&out.stdout)?.trim().parse()?)
}

async fn node(
    data: &Path,
    owner: EndpointId,
    peer: EndpointId,
    relay: SocketAddr,
    host: bool,
) -> Result<(Audio, [String; 2])> {
    let mut command = tokio::process::Command::new(
        std::env::var_os("PEPPER_TEST_OPERATOR").context("operator executable")?,
    );
    command.args(["--ignored", "--exact", "operator", "--nocapture"]);
    if host {
        // The cfg(test) listener replaces this loopback marker with its own
        // ephemeral port. Never expose a wildcard listener in this fixture.
        command.env("PEPPER_CALL_HOME", format!("{owner}@127.0.0.1:39999"));
    }
    let mut worker = Audio::spawn(&mut command)?;
    let setup = json!({"data":data,"owner":owner,"peer":peer,"relay":relay});
    let tokens = serde_json::from_str(&worker.ask(&setup.to_string()).await?)?;
    Ok((worker, tokens))
}

async fn exercise(recover: bool) -> Result<()> {
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("voice executable")?;
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    ensure!(addr.ip().is_loopback());
    let relay = format!("http://{addr}").parse()?;
    let a = dir.path().join("alice");
    let b = dir.path().join("bob");
    let (alice, bob) = (init(&a)?, init(&b)?);
    ensure!(alice != bob);
    let (mut host, [primary, secondary]) = node(&a, alice, bob, addr, true).await?;
    let (mut guest, [outbound, _]) = node(&b, bob, alice, addr, false).await?;
    let answerer = Phone::connect(&relay, &alice.to_string(), &primary).await?;
    let sibling = Phone::connect(&relay, &alice.to_string(), &secondary).await?;
    let caller = Phone::connect(&relay, &bob.to_string(), &outbound).await?;
    for phone in [&answerer, &sibling, &caller] {
        phone.call(CALLS, json!({"action":"sync"}), 200).await?;
    }
    let id = Uuid::new_v4();
    let mut left = Audio::new(Path::new(&exe), "caller")?;
    let mut right = Audio::new(Path::new(&exe), "answerer")?;
    let mut local = Trial::default();
    let mut remote = Trial::default();
    let start = std::time::Instant::now();
    let (first_left, first_right) = tokio::try_join!(
        observed::connect(
            &caller,
            alice,
            None,
            &relay,
            id,
            &mut left,
            Some(&mut remote)
        ),
        observed::connect(
            &answerer,
            bob,
            Some(&sibling),
            &relay,
            id,
            &mut right,
            Some(&mut local)
        )
    )?;
    ensure!(local.agreement == remote.agreement && !local.agreement.is_null());
    println!(
        "private_home_controller_start_to_connected_ms={}",
        start.elapsed().as_millis()
    );
    for phase in ["duplex", "mute", "resume"] {
        let (l, r) = tokio::try_join!(left.ask(phase), right.ask(phase))?;
        println!("{phase} caller_rx {l} answerer_rx {r}");
    }
    if recover {
        tokio::try_join!(
            remote.recover(&caller, &relay, &mut left, &first_left),
            local.recover(&answerer, &relay, &mut right, &first_right)
        )?;
        println!(
            "private_home_controller_start_to_direct_ms={}",
            start.elapsed().as_millis()
        );
    }
    // Withdraw at the operator before either client revokes its own socket.
    // The listener must stop forwarding on its own, without waiting for TTL.
    let mut release = local.agreement.clone();
    release["action"] = json!("releaseHome");
    let lost = std::time::Instant::now();
    ensure!(answerer.call(CALLS, release, 200).await?["ready"] == false);
    observed::denied(&caller, remote.agreement.clone()).await?;
    if recover {
        let (l, r) = tokio::try_join!(left.ask("recovered"), right.ask("recovered"))?;
        println!("direct_after_withdrawal caller_rx {l} answerer_rx {r}");
    } else {
        tokio::try_join!(remote.withdraw(&mut left), local.withdraw(&mut right))?;
        println!(
            "withdrawal_and_virtual_timeout_ms={}",
            lost.elapsed().as_millis()
        );
    }
    caller
        .call(CALLS, json!({"action":"end","id":id}), 200)
        .await?;
    tokio::try_join!(left.stop(), right.stop())?;
    for phone in [&caller, &answerer, &sibling] {
        let page = wait_call(phone, &relay, |p| p["history"][0]["id"] == id.to_string()).await?;
        ensure!(page["active"].is_null() && page["history"][0]["outcome"] == "completed");
        ensure!(page["history"].as_array().context("history")?.len() == 1);
        let text = page.to_string();
        ensure!(!text.contains("127.0.0.1"));
        ensure!(!text.contains(local.listener.as_str().context("listener")?));
        for side in ["caller", "callee"] {
            for field in ["leg", "media"] {
                let key = local.agreement[side][field].as_str().context("device ID")?;
                ensure!(!text.contains(key));
            }
        }
    }
    for process in [&mut host, &mut guest] {
        drop(process.child.stdin.take());
        ensure!(process.child.wait().await?.success());
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Trial {
    controller: Option<Audio>,
    listener: Value,
    pub(super) agreement: Value,
    addresses: Value,
    checked_host: bool,
    checked_listener: bool,
}

impl Trial {
    pub(super) async fn command(
        &mut self,
        cmd: Value,
        phone: &Phone,
        sibling: Option<&Phone>,
        peer: EndpointId,
        media: &mut Audio,
    ) -> Result<Value> {
        let owner = phone.link.remote_id();
        let host = if sibling.is_some() { owner } else { peer };
        let action = cmd["action"].as_str().context("home action")?;
        if action == "control" {
            let op = &cmd["op"];
            if op["op"] == "allow" {
                ensure!(
                    !self.addresses.is_null()
                        && op["addresses"] == self.addresses
                        && op["listener"] == self.listener
                );
            }
            let raw = media.ask(&format!("home\n{op}")).await?;
            return Ok(json!(raw));
        }
        if let Some(other) = sibling {
            observed::denied(other, cmd.clone()).await?;
        }
        if action == "offerHome" && !self.checked_host {
            self.checked_host = true;
            let mut unpaired = cmd.clone();
            unpaired["host"] = json!(iroh::SecretKey::generate().public());
            observed::denied(phone, unpaired).await?;
        }
        if action == "home" && !self.checked_listener {
            self.checked_listener = true;
            let mut wrong = cmd.clone();
            wrong["listener"] = json!(iroh::SecretKey::generate().public());
            observed::denied(phone, wrong).await?;
        }
        let reply = phone.call(CALLS, cmd.clone(), 200).await?;
        if action == "homes" {
            ensure!(reply["homes"].as_array().context("homes")?.len() == 1);
            let choice = &reply["homes"][0];
            self.listener = choice["listener"].clone();
            ensure!(
                choice["host"] == host.to_string()
                    && self.listener != owner.to_string()
                    && self.listener != peer.to_string()
            );
        } else {
            ensure!(reply["listener"] == self.listener && reply["host"] == host.to_string());
        }
        if reply["ready"] == true {
            let ips: Vec<SocketAddr> = serde_json::from_value(reply["addresses"].clone())?;
            ensure!(ips.len() == 1 && ips[0].ip().is_loopback());
            ensure!((1..=15000).contains(&reply["ttlMs"].as_u64().context("grant TTL")?));
            self.agreement = cmd;
            self.addresses = reply["addresses"].clone();
        } else {
            ensure!(reply.get("addresses").is_none());
        }
        Ok(reply)
    }

    pub(super) fn live(&mut self, controller: Audio) {
        self.controller = Some(controller);
    }

    // Keep the authenticated owner watch running while each controller
    // ticks. Blocking on the peer here would also block the caller's retry.
    pub(super) async fn recover(
        &mut self,
        phone: &Phone,
        relay: &RelayUrl,
        media: &mut Audio,
        first: &str,
    ) -> Result<()> {
        let mut client = self.controller.take().context("controller not active")?;
        let initial: Value = serde_json::from_str(first)?;
        let changed = wait_call(phone, relay, |p| p["active"]["signal"]["generation"] == 2);
        tokio::pin!(changed);
        let mut peer = None;
        let mut wake = false;
        let mut offer = None;
        let mut renewed = false;
        let mut sent = false;
        let mut allowed = false;
        let mut reply = json!(true);
        loop {
            let input = reply.to_string();
            let command = client.ask(&input);
            tokio::pin!(command);
            let line = tokio::select! {
                line = &mut command => line?,
                page = &mut changed, if peer.is_none() => {
                    let page = page?;
                    ensure!(page["active"]["id"] == self.agreement["id"]);
                    let data = page["active"]["signal"]["data"].as_str().context("retry signal")?;
                    peer = Some(serde_json::from_str::<Value>(data)?);
                    wake = true;
                    command.await?
                }
            };
            if line == "recovered" {
                ensure!(renewed && sent && allowed && !wake);
                break;
            }
            let cmd: Value = serde_json::from_str(&line)?;
            let action = cmd["action"].as_str().context("retry command")?;
            ensure!(action == "sync" || cmd["id"] == self.agreement["id"]);
            reply = match action {
                "alive" => {
                    ensure!(media.ask("alive").await? == "true");
                    json!({"alive":true, "wake":std::mem::take(&mut wake)})
                }
                "sync" => phone.call(CALLS, cmd, 200).await?,
                "homes" => {
                    let page = phone.call(CALLS, cmd, 200).await?;
                    ensure!(page["homes"][0]["listener"] == self.listener);
                    page
                }
                "home" => {
                    ensure!(cmd == self.agreement);
                    let grant = phone.call(CALLS, cmd, 200).await?;
                    ensure!(grant["ready"] == true && grant["addresses"] == self.addresses);
                    renewed = true;
                    grant
                }
                "control" => {
                    let op = &cmd["op"];
                    match op["op"].as_str() {
                        Some("allow") => ensure!(
                            op["listener"] == self.listener && op["addresses"] == self.addresses
                        ),
                        Some("status") => (),
                        Some("directPrepare") => ensure!(offer.is_none() && op["generation"] == 2),
                        Some("directAllow") => {
                            ensure!(sent && !allowed && op["generation"] == 2);
                            ensure!(peer.as_ref() == Some(&op["remote"]));
                            allowed = true;
                        }
                        _ => anyhow::bail!("unexpected retry control"),
                    }
                    let raw = media.ask(&format!("home\n{op}")).await?;
                    if op["op"] == "directPrepare" {
                        let fresh: Value = serde_json::from_str(&raw)?;
                        ensure!(fresh["id"] != initial["id"]);
                        let ips: Vec<SocketAddr> = serde_json::from_value(fresh["ips"].clone())?;
                        ensure!(ips.len() == 1 && ips[0].ip().is_loopback());
                        offer = Some(raw.clone());
                    }
                    json!(raw)
                }
                "signal" => {
                    ensure!(!sent && cmd["generation"] == 2 && offer.is_some());
                    ensure!(cmd["data"].as_str() == offer.as_deref());
                    sent = true;
                    phone.call(CALLS, cmd, 200).await?
                }
                _ => anyhow::bail!("unexpected retry action {action}"),
            };
        }
        drop(client.child.stdin.take());
        ensure!(client.child.wait().await?.success());
        Ok(())
    }

    async fn withdraw(&mut self, media: &mut Audio) -> Result<()> {
        let mut client = self.controller.take().context("controller not active")?;
        let alive = media.ask("withdrawn").await?;
        ensure!(alive == "false");
        ensure!(client.ask(&alive).await? == "expired");
        drop(client.child.stdin.take());
        ensure!(client.child.wait().await?.success());
        Ok(())
    }
}
