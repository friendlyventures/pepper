//! Drive createCalls on each device, with the same owner and native workers
//! as the ordinary acceptance test. Forward real responses, including null
//! reports while a probe handshake is pending.
use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the native worker built by tests/calling/run.py"]
async fn observed_voice() -> Result<()> {
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("run tests/calling/run.py")?;
    timeout(Duration::from_secs(90), run(Path::new(&exe), true, true)).await?
}

pub(super) async fn denied(phone: &Phone, command: Value) -> Result<()> {
    let body = phone.call(CALLS, command, 409).await?;
    ensure!(body.get("address").is_none() && body.get("addresses").is_none());
    ensure!(!body.to_string().contains("127.0.0.1"));
    Ok(())
}

pub(super) async fn connect(
    phone: &Phone,
    peer: EndpointId,
    sibling: Option<&Phone>,
    relay: &RelayUrl,
    id: Uuid,
    media: &mut Audio,
    mut trial: Option<&mut private::Trial>,
) -> Result<String> {
    let caller = sibling.is_none();
    let owner = phone.link.remote_id();
    let mut controller = Audio::spawn(tokio::process::Command::new("node").arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tests/calling/controller.mjs"
    )))?;
    let mut reply = json!({"ownerURL":format!("iroh://{owner}"), "peer":peer, "caller":caller, "id":id, "fallback":trial.is_some()});
    let mut invited = false;
    let mut opened = None;
    let mut confirmed = None;
    let mut sent = None;
    let mut unmuted = false;
    let mut port = None;
    loop {
        let command: Value = serde_json::from_str(&controller.ask(&reply.to_string()).await?)?;
        let action = command["action"].as_str().context("controller command")?;
        if action != "sync" && action != "active" {
            ensure!(command["id"] == id.to_string());
        }
        reply = match action {
            "sync" => {
                if sent.is_some() {
                    wait_call(phone, relay, |p| !p["active"]["signal"].is_null()).await?;
                } else if !caller {
                    wait_call(phone, relay, |p| p["active"]["state"] == "ringing").await?;
                } else if invited {
                    wait_call(phone, relay, |p| p["active"]["state"] == "connected").await?;
                }
                let page = phone.call(CALLS, command, 200).await?;
                ensure!(page["callsObservation"] == 1);
                page
            }
            "invite" => {
                ensure!(caller && command["peer"] == peer.to_string());
                invited = true;
                phone.call(CALLS, command, 200).await?
            }
            "accept" => {
                let sibling = sibling.context("caller cannot answer")?;
                let endpoint = iroh::SecretKey::generate().public();
                for op in ["observe", "observation"] {
                    denied(
                        phone,
                        json!({"action":op,"id":id,"generation":1,"endpoint":endpoint}),
                    )
                    .await?;
                }
                if trial.is_some() {
                    denied(phone, json!({"action":"homes","id":id})).await?;
                }
                let ringing = sibling.call(CALLS, json!({"action":"sync"}), 200).await?;
                ensure!(
                    ringing["active"]["state"] == "ringing"
                        && ringing["active"]["signal"].is_null()
                );
                let accepted = phone.call(CALLS, command.clone(), 200).await?;
                denied(sibling, command).await?;
                accepted
            }
            "open" => {
                ensure!(command["outgoing"] == caller);
                let raw = media.ask(&id.to_string()).await?;
                let offer: Value = serde_json::from_str(&raw)?;
                let ips: Vec<SocketAddr> = serde_json::from_value(offer["ips"].clone())?;
                ensure!(ips.len() == 1 && ips[0].ip().is_loopback());
                if trial.is_some() {
                    confirmed = Some(raw.clone());
                }
                opened = Some(offer);
                json!(raw)
            }
            "observe" => {
                let offer = opened.as_ref().context("missing native offer")?;
                ensure!(command["endpoint"] == offer["id"] && command["generation"] == 1);
                if let Some(other) = sibling {
                    denied(other, command.clone()).await?;
                }
                let mut grant = phone.call(CALLS, command.clone(), 200).await?;
                denied(phone, command.clone()).await?;
                let mut pending = command;
                pending["action"] = json!("observation");
                ensure!(
                    phone.call(CALLS, pending, 200).await?.get("address") == Some(&Value::Null)
                );
                ensure!(grant["owner"] == owner.to_string());
                ensure!((1..=5000).contains(&grant["ttlMs"].as_u64().context("grant TTL")?));
                // The binary excludes loopback from advertised addresses. Its
                // IPv4 socket binds wildcard. Only ever probe its local port.
                let addresses: Vec<SocketAddr> =
                    serde_json::from_value(grant["addresses"].clone())?;
                ensure!((1..=8).contains(&addresses.len()));
                let ipv4 = addresses
                    .iter()
                    .find(|a| a.is_ipv4())
                    .context("no local IPv4 owner port")?;
                port = Some(format!("127.0.0.1:{}", ipv4.port()));
                grant["addresses"] = json!([port]);
                grant
            }
            "probe" => {
                ensure!(command["paired"] == owner.to_string());
                let home = command["home"].as_str().context("owner offer")?;
                ensure!(serde_json::from_str::<Value>(home)? == json!({"id":owner,"ips":[port]}));
                ensure!(media.ask(&format!("probe\n{owner}\n{home}")).await? == "probed");
                json!(true)
            }
            "observation" => {
                let offer = opened.as_ref().context("missing native offer")?;
                ensure!(command["endpoint"] == offer["id"] && command["generation"] == 1);
                let mut wrong = command.clone();
                wrong["generation"] = json!(2);
                denied(phone, wrong).await?;
                let mut wrong = command.clone();
                wrong["endpoint"] = json!(iroh::SecretKey::generate().public());
                denied(phone, wrong).await?;
                if let Some(other) = sibling {
                    denied(other, command.clone()).await?;
                    let page = other.call(CALLS, json!({"action":"sync"}), 200).await?;
                    let snapshot = page.to_string();
                    ensure!(
                        page["active"].is_null()
                            && !snapshot.contains(offer["id"].as_str().context("endpoint")?)
                            && !snapshot.contains("127.0.0.1")
                            && page.get("addresses").is_none()
                    );
                }
                let report = phone.call(CALLS, command.clone(), 200).await?;
                if !report["address"].is_null() {
                    ensure!(
                        report["owner"] == owner.to_string() && report["endpoint"] == offer["id"]
                    );
                    ensure!(report["address"] == offer["ips"][0]);
                    denied(phone, command).await?;
                }
                report
            }
            "confirm" => {
                ensure!(command["paired"] == owner.to_string());
                let report = command["report"].as_str().context("proof")?;
                ensure!(Some(serde_json::from_str::<Value>(report)?) == opened);
                let result = media.ask(report).await?;
                ensure!(Some(serde_json::from_str::<Value>(&result)?) == opened);
                confirmed = Some(result.clone());
                json!(result)
            }
            "signal" => {
                let offer = confirmed.take().context("signal before confirmed probe")?;
                ensure!(command["data"] == offer && command["generation"] == 1);
                sent = Some(offer);
                phone.call(CALLS, command, 200).await?
            }
            "connect" => {
                let offer = remote(phone, relay, id).await?;
                ensure!(command["remote"] == offer && command["muted"] == true);
                let dial = if trial.is_some() {
                    format!("fallback\n{offer}")
                } else {
                    offer
                };
                ensure!(media.ask(&dial).await? == "connected");
                json!(true)
            }
            "mute" => {
                ensure!(command["muted"] == false && media.ask("unmute").await? == "unmuted");
                unmuted = true;
                json!(true)
            }
            "control" | "homes" | "offerHome" | "home" => {
                trial
                    .as_mut()
                    .context("unexpected fallback")?
                    .command(command, phone, sibling, peer, media)
                    .await?
            }
            "active" => {
                ensure!(unmuted);
                if let Some(trial) = trial {
                    trial.live(controller);
                } else {
                    drop(controller.child.stdin.take());
                    ensure!(controller.child.wait().await?.success());
                }
                return sent.context("no observed offer");
            }
            _ => anyhow::bail!("unexpected controller action {action}"),
        };
    }
}
