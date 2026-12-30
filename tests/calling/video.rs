//! Federated visual calls over direct media. Each client has its own JS
//! controller, paired owner stream and isolated native audio and video worker.
use super::*;
use tokio::sync::Barrier;

fn sync() -> Value {
    json!({"action":"sync","media":{"video":true,"screenSend":true,"screenReceive":true}})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the mobile and native fixtures in tests/calling/run.py"]
async fn federated_video() -> Result<()> {
    timeout(Duration::from_secs(60), exercise(Scenario::Video)).await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the mobile and native fixtures in tests/calling/run.py"]
async fn background_continuation() -> Result<()> {
    timeout(Duration::from_secs(60), exercise(Scenario::Continuation)).await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the mobile and native fixtures in tests/calling/run.py"]
async fn voice_upgrade() -> Result<()> {
    timeout(Duration::from_secs(60), exercise(Scenario::Upgrade)).await?
}

#[derive(Clone, Copy, PartialEq)]
enum Scenario {
    Video,
    Continuation,
    Upgrade,
}

async fn exercise(scenario: Scenario) -> Result<()> {
    let background = scenario == Scenario::Continuation;
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    ensure!(addr.ip().is_loopback());
    let relay = format!("http://{addr}").parse()?;
    let a = dir.path().join("alice");
    let b = dir.path().join("bob");
    let (_left, _, alice, _) = owner(&a, &relay, "Alice").await?;
    let (_right, public, bob, key) = owner(&b, &relay, "Bob").await?;
    let sibling = public.recover(&relay, &key, &bob).await?;
    let (from, to) = (alice.link.remote_id(), bob.link.remote_id());
    ensure!(from != to);
    pair(&a, &alice, &b, &bob)?;
    for phone in [&alice, &bob] {
        let ready = phone.call(SYNC, Value::Null, 200).await?;
        ensure!(ready["callsMedia"] == 1);
        if background {
            ensure!(ready["callsContinuation"] == 1);
        }
        phone.call(CALLS, sync(), 200).await?;
    }
    // The voice-only sibling must not be offered the video invitation.
    sibling.call(CALLS, json!({"action":"sync"}), 200).await?;
    let id = Uuid::new_v4();
    let barrier = Barrier::new(2);
    let start = std::time::Instant::now();
    tokio::try_join!(
        device(&alice, to, None, &relay, id, &barrier, scenario),
        device(&bob, from, Some(&sibling), &relay, id, &barrier, scenario),
    )?;
    println!(
        "controller_start_through_{}_ms={}",
        if scenario == Scenario::Upgrade {
            "voice_upgrade"
        } else if background {
            "continuation"
        } else {
            "camera_and_both_presenters"
        },
        start.elapsed().as_millis()
    );
    alice
        .call(CALLS, json!({"action":"end","id":id}), 200)
        .await?;
    if background {
        // The answerer never probed the caller. Verify fresh eligibility
        // before a history refresh could re-advertise Alice's capabilities.
        let mut probe = sync();
        probe["probe"] = json!(from);
        wait_snapshot(&bob, &relay, probe, |p| {
            p["active"].is_null() && p["videoPeers"] == json!([from])
        })
        .await?;
    }
    for phone in [&alice, &bob, &sibling] {
        let page = wait_call(phone, &relay, |p| p["history"][0]["id"] == id.to_string()).await?;
        let entry = &page["history"][0];
        ensure!(
            page["active"].is_null() && page["history"].as_array().context("history")?.len() == 1
        );
        ensure!(entry["outcome"] == "completed");
        ensure!((entry["mode"] == "video") == (scenario != Scenario::Upgrade));
        ensure!(!entry.to_string().contains("127.0.0.1") && entry.get("signal").is_none());
    }
    Ok(())
}

async fn device(
    phone: &Phone,
    peer: EndpointId,
    sibling: Option<&Phone>,
    relay: &RelayUrl,
    id: Uuid,
    barrier: &Barrier,
    scenario: Scenario,
) -> Result<()> {
    let upgrade = scenario == Scenario::Upgrade;
    let background = scenario == Scenario::Continuation;
    let caller = sibling.is_none();
    let role = if caller { "caller" } else { "answerer" };
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("voice fixture")?;
    let mut media = Audio::new(Path::new(&exe), role)?;
    let mut client = Audio::spawn(tokio::process::Command::new("node").arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tests/calling/controller.mjs"
    )))?;
    let mut reply = json!({"ownerURL":format!("iroh://{}",phone.link.remote_id()),"peer":peer,"id":id,"caller":caller,"video":true,"background":background,"upgrade":upgrade});
    let mut invited = false;
    let mut offer = None;
    let mut connected = false;
    let mut pending = false;
    let mut stage: u8 = 0;
    let mut sources = if upgrade && caller {
        vec![
            "camera",
            "camera.off",
            "camera",
            "screen",
            "screen.off",
            "camera.off",
        ]
    } else if upgrade {
        vec![
            "camera",
            "camera.off",
            "camera",
            "screen",
            "camera.off",
            "screen.off",
        ]
    } else if background {
        if caller {
            vec!["camera", "camera.off"]
        } else {
            vec![]
        }
    } else if caller {
        vec!["camera", "camera.off", "screen", "screen.off"]
    } else {
        vec!["screen", "screen.off"]
    }
    .into_iter();
    loop {
        let cmd: Value = serde_json::from_str(&client.ask(&reply.to_string()).await?)?;
        let action = cmd["action"].as_str().context("video command")?;
        ensure!(matches!(action, "sync" | "active") || cmd["id"] == id.to_string());
        reply = match action {
            "sync" => {
                // A bare sync would drop the lease. Use the controller's own
                // advertised capabilities during the owner wake as well.
                ensure!(cmd["media"] == sync()["media"]);
                if pending {
                    pending = false;
                    wait_snapshot(phone, relay, cmd, |p| p["active"]["screen"] == true).await?
                } else if connected {
                    let page = phone.call(CALLS, cmd, 200).await?;
                    if background && stage == 2 {
                        let live = &page["active"];
                        ensure!(live["id"] == id.to_string() && live["state"] == "connected");
                        ensure!(live["camera"] == false && live["peerCamera"] == false);
                    }
                    page
                } else if offer.is_some() {
                    wait_snapshot(phone, relay, cmd, |p| {
                        p["active"]["signal"]["generation"] == 1
                    })
                    .await?
                } else if !caller {
                    wait_snapshot(phone, relay, cmd, |p| p["active"]["state"] == "ringing").await?
                } else if invited {
                    wait_snapshot(phone, relay, cmd, |p| p["active"]["state"] == "connected")
                        .await?
                } else {
                    phone.call(CALLS, cmd, 200).await?
                }
            }
            "invite" => {
                ensure!(
                    caller
                        && (cmd["mode"] == "video") != upgrade
                        && cmd["peer"] == peer.to_string()
                );
                invited = true;
                phone.call(CALLS, cmd, 200).await?
            }
            "accept" => {
                ensure!(cmd.get("mode").is_none() || cmd["mode"] == "voice");
                let other = sibling.context("caller cannot answer")?;
                ensure!(
                    other.call(CALLS, json!({"action":"sync"}), 200).await?["active"].is_null()
                        != upgrade
                );
                let page = phone.call(CALLS, cmd, 200).await?;
                ensure!(page["active"]["camera"] == false);
                // The controller chooses the transport immediately. Waiting for
                // the next owner update here would mask a voice-only downgrade.
                ensure!(
                    page["active"]["peerMedia"] == sync()["media"],
                    "missing caller capabilities on initial accept"
                );
                page
            }
            "openMedia" => {
                ensure!(cmd["outgoing"] == caller && offer.is_none());
                let raw = media.ask(&format!("video\n{id}")).await?;
                let parsed: Value = serde_json::from_str(&raw)?;
                let ips: Vec<SocketAddr> = serde_json::from_value(parsed["ips"].clone())?;
                ensure!(ips.len() == 1 && ips[0].ip().is_loopback());
                offer = Some(raw.clone());
                json!(raw)
            }
            "signal" => {
                ensure!(cmd["generation"] == 1 && cmd["data"].as_str() == offer.as_deref());
                phone.call(CALLS, cmd, 200).await?
            }
            "connect" => {
                let page = phone.call(CALLS, sync(), 200).await?;
                let live = &page["active"];
                ensure!(
                    live["id"] == id.to_string()
                        && live["signal"]["data"] == cmd["remote"]
                        && cmd["muted"] == true
                );
                ensure!(live["peerMedia"] == sync()["media"]);
                ensure!(media.ask(cmd["remote"].as_str().context("offer")?).await? == "connected");
                json!(true)
            }
            "mute" => {
                ensure!(
                    !connected && cmd["muted"] == false && media.ask("unmute").await? == "unmuted"
                );
                connected = true;
                json!(true)
            }
            "status" => serde_json::from_str(&media.ask("status").await?)?,
            "source" => {
                let track = cmd["track"].as_str().context("track")?;
                let on = cmd["on"].as_bool().context("toggle")?;
                let name = if on {
                    track.to_string()
                } else {
                    format!("{track}.off")
                };
                ensure!(
                    connected && sources.next() == Some(name.as_str()),
                    "unexpected {role} {name}"
                );
                if track == "screen" && on {
                    let page = phone.call(CALLS, sync(), 200).await?;
                    ensure!(
                        page["active"]["screen"] == true && page["active"]["peerScreen"] == false
                    );
                }
                let mut op =
                    json!({"op":"source","generation":1,"source":if on {track} else {"off"}});
                if upgrade {
                    op["track"] = json!(track);
                }
                ensure!(media.ask(&format!("source\n{op}")).await? == "true");
                json!(true)
            }
            "camera" | "screen" => {
                let page = phone.call(CALLS, cmd, 200).await?;
                pending = page["active"]["screenPending"] == true;
                page
            }
            "step" => {
                ensure!(cmd["step"] == stage);
                if background && stage == 2 {
                    // Only the controllers may restore foreground availability.
                    // A fixture sync here would re-advertise the device.
                    barrier.wait().await;
                    stage += 1;
                    reply = json!(true);
                    continue;
                }
                if upgrade {
                    // [camera, screen] on the caller and answerer, respectively.
                    let off = [false, false];
                    let camera = [true, false];
                    let screen = [false, true];
                    let both = [true, true];
                    let states = [
                        (off, off),
                        (camera, off),
                        (camera, camera),
                        (off, camera),
                        (off, off),
                        (camera, camera),
                        (both, camera),
                        (camera, camera),
                        (camera, both),
                        (camera, screen),
                        (camera, off),
                        (off, off),
                    ];
                    let (left, right) = states[stage as usize];
                    let ([local, sharing], [remote, viewing]) =
                        if caller { (left, right) } else { (right, left) };
                    let page = wait_snapshot(phone, relay, sync(), |p| {
                        p["active"]["camera"] == local
                            && p["active"]["peerCamera"] == remote
                            && p["active"]["screen"] == sharing
                            && p["active"]["peerScreen"] == viewing
                    })
                    .await?;
                    ensure!(page["active"]["id"] == id.to_string());
                    if viewing {
                        observed::denied(phone, json!({"action":"screen","id":id,"enabled":true}))
                            .await?;
                    }
                    // Match each sample across both processes before sending the next
                    // IDR. A newer IDR may legitimately supersede one left unread.
                    let frames = if left == both || right == both { 10 } else { 4 };
                    for n in 1..=frames {
                        barrier.wait().await;
                        let sample = json!({
                            "local":[local,sharing],"remote":[remote,viewing],
                            "sample":stage * 10 + n,
                        });
                        ensure!(media.ask(&format!("sample\n{sample}")).await? == "true");
                        sleep(Duration::from_millis(50)).await;
                    }
                    if viewing || sharing {
                        println!(
                            "{role} stage={stage} verified_frames_per_track={frames} local_camera={local} remote_camera={remote} screen_send={sharing} screen_receive={viewing}"
                        );
                    }
                    barrier.wait().await;
                    stage += 1;
                    reply = json!(true);
                    continue;
                }
                let incoming = match (caller, stage) {
                    (false, 0) => Some("readCamera"),
                    (false, 1) | (true, 3) if !background => Some("readScreen"),
                    _ => None,
                };
                if let Some(read) = incoming {
                    ensure!(media.ask(read).await? == "true");
                }
                let local_camera = caller && stage == 0;
                let local_screen =
                    !background && ((caller && stage == 1) || (!caller && stage == 3));
                let mut snapshot = sync();
                if background && stage == 1 {
                    // Neither a stale call ID nor the right ID on an unselected
                    // device may return the live call or its signaling data.
                    for (device, key) in [(phone, Uuid::new_v4())]
                        .into_iter()
                        .chain(sibling.map(|other| (other, id)))
                    {
                        let denied = device
                            .call(CALLS, json!({"action":"sync","holding":key}), 200)
                            .await?;
                        ensure!(denied["active"].is_null() && denied["peers"] == json!([]));
                    }
                    snapshot["holding"] = json!(id);
                }
                let page = wait_snapshot(phone, relay, snapshot, |p| {
                    let state = &p["active"];
                    state["camera"] == local_camera
                        && state["peerCamera"] == (!caller && stage == 0)
                        && state["screen"] == local_screen
                        && state["peerScreen"] == (incoming == Some("readScreen"))
                })
                .await?;
                ensure!(page["active"]["id"] == id.to_string());
                if incoming == Some("readScreen") {
                    observed::denied(phone, json!({"action":"screen","id":id,"enabled":true}))
                        .await?;
                }
                // Hold each active source through 20 audio frames. Both sides
                // must see each state before the next local gesture.
                if local_camera || local_screen || background {
                    sleep(Duration::from_millis(400)).await;
                }
                barrier.wait().await;
                stage += 1;
                json!(true)
            }
            "active" => {
                ensure!(
                    stage
                        == if upgrade {
                            12
                        } else if background {
                            3
                        } else {
                            5
                        }
                );
                ensure!(sources.next().is_none());
                break;
            }
            _ => anyhow::bail!("unexpected {role} action {action}"),
        };
    }
    drop(client.child.stdin.take());
    ensure!(client.child.wait().await?.success());
    println!("{role} audio during video {}", media.ask("done").await?);
    barrier.wait().await;
    media.stop().await
}
