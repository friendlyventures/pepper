//! Incoming voice across the real owner protocol and native direct media.
//! A disposable home's in-memory outbox replaces all provider traffic.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

const RING: &str = "/v1/calls/ring";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn opaque() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

struct Rig {
    _server: Process,
    relay: RelayUrl,
    home: Audio,
    caller: Phone,
    phone: Phone,
    sibling: Phone,
    scoped: Phone,
    registration: Value,
    _dir: tempfile::TempDir,
}

impl Rig {
    async fn new(fallback: bool) -> Result<Self> {
        let (server, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
        ensure!(addr.ip().is_loopback());
        let relay = format!("http://{addr}").parse()?;
        let mut home = Audio::spawn(
            tokio::process::Command::new(
                std::env::var_os("PEPPER_TEST_OPERATOR").context("operator executable")?,
            )
            .args(["--ignored", "--exact", "ring_operator", "--nocapture"]),
        )?;
        let registration = json!({"action":"register","route":opaque(),"callRoute":opaque(),
            "trigger":opaque(),"credential":format!("ring1.{}",opaque()),"expires":now()+600_000});
        let dir = tempfile::tempdir()?;
        let setup = json!({"fallback":fallback,"data":dir.path(),"relay":addr,"route":registration["route"]});
        let keys: Value = serde_json::from_str(&home.ask(&setup.to_string()).await?)?;
        let alice = keys["alice"].as_str().context("caller endpoint")?;
        let bob = keys["bob"].as_str().context("recipient endpoint")?;
        let caller = Phone::connect(&relay, alice, keys["caller"].as_str().unwrap()).await?;
        let phone = Phone::connect(&relay, bob, keys["phone"].as_str().unwrap()).await?;
        let sibling = Phone::connect(&relay, bob, keys["sibling"].as_str().unwrap()).await?;
        let scoped =
            Phone::connect(&relay, bob, registration["credential"].as_str().unwrap()).await?;
        let probe = json!({"action":"sync","probe":bob});
        ensure!(caller.call(CALLS, probe.clone(), 200).await?["peers"] == json!([]));
        sibling.call(RING, registration.clone(), 409).await?;
        let page = phone.call(RING, registration.clone(), 200).await?;
        ensure!(page["expiresAt"] == registration["expires"]);
        // The recipient has never sent a foreground calls sync.
        ensure!(caller.call(CALLS, probe, 200).await?["peers"] == json!([bob]));
        let outsider = Phone::connect(
            &relay,
            keys["untrusted"].as_str().unwrap(),
            keys["other"].as_str().unwrap(),
        )
        .await?;
        let page = outsider
            .call(CALLS, json!({"action":"sync","probe":bob}), 200)
            .await?;
        ensure!(page["peers"] == json!([]));
        outsider
            .call(
                CALLS,
                json!({"action":"invite","peer":bob,"id":Uuid::new_v4()}),
                409,
            )
            .await?;
        scoped.call(SYNC, Value::Null, 401).await?;
        scoped.call(CALLS, json!({"action":"sync"}), 401).await?;
        Ok(Self {
            _server: server,
            relay,
            home,
            caller,
            phone,
            sibling,
            scoped,
            registration,
            _dir: dir,
        })
    }

    async fn finish(mut self) -> Result<()> {
        drop(self.home.child.stdin.take());
        ensure!(self.home.child.wait().await?.success());
        Ok(())
    }

    async fn delivery(&mut self, action: &str) -> Result<Value> {
        let packet: Value = serde_json::from_str(&self.home.ask("next").await?)?;
        let event = Uuid::parse_str(packet["event"].as_str().context("event")?)?;
        ensure!(event.get_version_num() == 4);
        // Exact wire shape: no contact info, secrets, call ID or media offers.
        ensure!(
            packet
                == json!({"action":action,"event":event,"expires":packet["expires"],
            "route":self.registration["route"],"callRoute":self.registration["callRoute"]})
        );
        Ok(packet)
    }

    async fn invite(&mut self) -> Result<(Uuid, Value)> {
        let id = Uuid::new_v4();
        let invite = json!({"action":"invite","peer":self.phone.link.remote_id(),"id":id});
        let page = self.caller.call(CALLS, invite, 200).await?;
        let ring = self.delivery("ring").await?;
        ensure!(ring["event"] != id.to_string());
        let started = page["active"]["startedAt"].as_u64().context("startedAt")?;
        ensure!(
            ring["expires"] == started + 30_000 && ring["expires"] == page["active"]["expiresAt"]
        );
        Ok((id, ring))
    }

    async fn resolve(&self, ring: &Value, code: u16) -> Result<Value> {
        let body = json!({"event":ring["event"],"request":{"action":"resolve"}});
        let page = self.scoped.call(RING, body, code).await?;
        if code == 200 {
            let mut expected = json!({"version":1,"active":page["active"]});
            if !page["active"].is_null() {
                expected["callsRingback"] = json!(1);
            }
            ensure!(page == expected);
        }
        Ok(page["active"].clone())
    }

    async fn wake(&self, id: Uuid, ring: &Value) -> Result<Audio> {
        let mut worker = Audio::spawn(
            tokio::process::Command::new(
                std::env::var_os("PEPPER_TEST_VOICE_BIN").context("native worker")?,
            )
            .args([
                "--ignored",
                "--exact",
                "interop::ring::answer",
                "--nocapture",
            ])
            .env("PEPPER_TEST_RING_RELAY", self.relay.to_string()),
        )?;
        let launch = json!({"event":ring["event"], "expires":ring["expires"],
            "owner":self.phone.link.remote_id(), "credential":self.scoped.token});
        let state: Value = serde_json::from_str(&worker.ask(&launch.to_string()).await?)?;
        ensure!(state["callId"] == id.to_string() && state["expiresAt"] == ring["expires"]);
        Ok(worker)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires both test workers in tests/calling/run.py"]
async fn sleeping_voice() -> Result<()> {
    timeout(Duration::from_secs(70), answer()).await?
}

async fn answer() -> Result<()> {
    let mut rig = Rig::new(false).await?;
    let (id, ring) = rig.invite().await?;
    let mut receiver = rig.wake(id, &ring).await?;
    let before = rig
        .caller
        .call(CALLS, json!({"action":"sync"}), 200)
        .await?;
    ensure!(before["active"]["state"] == "ringing" && before["active"]["signal"].is_null());
    // Resolving a wake cannot start ringback. Only the verified phone
    // reports actual presentation, without claiming the answer.
    ensure!(before["active"]["ringing"] == false);
    ensure!(receiver.ask("presented").await? == "presented");
    let shown = wait_call(&rig.caller, &rig.relay, |p| p["active"]["ringing"] == true).await?;
    ensure!(shown["active"]["id"] == id.to_string());
    ensure!(shown["active"]["answeredAt"].is_null());
    ensure!(!shown.to_string().contains(ring["event"].as_str().unwrap()));
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("caller worker")?;
    let mut sender = Audio::new(Path::new(&exe), "caller")?;
    let outbound = sender.ask(&id.to_string()).await?;

    // The isolated native process resolves, accepts and exchanges its own
    // offer with the paired home, independently of the foreground stack.
    let start = std::time::Instant::now();
    let ((), _) = tokio::try_join!(
        async {
            ensure!(receiver.ask("answer").await? == "connected");
            Ok::<_, anyhow::Error>(())
        },
        async {
            wait_call(&rig.caller, &rig.relay, |p| {
                p["active"]["state"] == "connected"
            })
            .await?;
            signal(&rig.caller, id, &outbound).await?;
            let offer = remote(&rig.caller, &rig.relay, id).await?;
            let parsed: Value = serde_json::from_str(&offer)?;
            let addresses: Vec<SocketAddr> = serde_json::from_value(parsed["ips"].clone())?;
            ensure!(!addresses.is_empty() && addresses.iter().all(|a| a.ip().is_loopback()));
            ensure!(sender.ask(&offer).await? == "connected");
            Ok::<_, anyhow::Error>(())
        }
    )?;
    println!(
        "native_answer_to_connected_ms={}",
        start.elapsed().as_millis()
    );
    ensure!(receiver.ask("activate").await? == "active");
    let sibling = rig
        .sibling
        .call(CALLS, json!({"action":"sync"}), 200)
        .await?;
    ensure!(sibling["active"].is_null() && !sibling.to_string().contains("127.0.0.1"));
    rig.sibling
        .call(CALLS, json!({"action":"accept","id":id}), 409)
        .await?;
    for phase in ["duplex", "mute", "resume"] {
        let (left, right) = tokio::try_join!(sender.ask(phase), receiver.ask(phase))?;
        println!("native {phase} caller_rx {left} recipient_rx {right}");
    }
    // Opening the app after a system answer upgrades only the winning device.
    let media = json!({"video":true,"screenSend":true,"screenReceive":true});
    let sync = json!({"action":"sync","media":media});
    let mut adopt = sync.clone();
    adopt["adoptVisual"] = json!({"id":id,"event":ring["event"]});
    rig.sibling.call(CALLS, adopt.clone(), 409).await?;
    rig.caller.call(CALLS, sync.clone(), 200).await?;
    let granted = rig.phone.call(CALLS, adopt, 200).await?;
    ensure!(granted["active"]["adoptVisual"] == true && granted["active"]["peerMedia"] == media);
    let caller = rig.caller.call(CALLS, sync, 200).await?;
    ensure!(caller["active"]["peerMedia"] == media);
    let (left, right) = tokio::try_join!(sender.ask("upgrade"), receiver.ask("upgrade"))?;
    println!("native upgrade caller_rx {left} recipient_rx {right}");
    ensure!(receiver.ask("deactivate").await? == "inactive");
    rig.caller
        .call(CALLS, json!({"action":"end","id":id}), 200)
        .await?;
    tokio::try_join!(sender.stop(), receiver.stop())?;
    for device in [&rig.phone, &rig.sibling, &rig.caller] {
        let page = device.call(CALLS, json!({"action":"sync"}), 200).await?;
        let rows = page["history"].as_array().context("history")?;
        ensure!(
            rows.len() == 1 && rows[0]["outcome"] == "completed" && rows[0]["id"] == id.to_string()
        );
        ensure!(!page.to_string().contains(ring["event"].as_str().unwrap()));
    }
    rig.finish().await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires both test workers in tests/calling/run.py"]
async fn stale_rings() -> Result<()> {
    timeout(Duration::from_secs(95), stale()).await?
}

async fn stale() -> Result<()> {
    let mut rig = Rig::new(false).await?;
    let (id, first) = rig.invite().await?;
    rig.scoped
        .call(
            RING,
            json!({"event":first["event"],"request":{"action":"accept","id":id}}),
            409,
        )
        .await?;
    for _ in 0..2 {
        let active = rig.resolve(&first, 200).await?;
        ensure!(active["id"] == id.to_string() && active["ringEvent"] == first["event"]);
        ensure!(active["expiresAt"] == first["expires"] && active["signal"].is_null());
    }
    let early = json!({"action":"signal","id":id,"generation":1,"data":"early"});
    rig.scoped
        .call(RING, json!({"event":first["event"],"request":early}), 409)
        .await?;
    rig.caller
        .call(CALLS, json!({"action":"cancel","id":id}), 200)
        .await?;
    let mut stop = first.clone();
    stop["action"] = json!("stop");
    ensure!(rig.delivery("stop").await? == stop);
    // Process a delayed copy after cancellation, then again while a new
    // call rings. An old event cannot resolve or answer a newer call.
    ensure!(rig.resolve(&first, 200).await?.is_null());
    let (second, pending) = rig.invite().await?;
    ensure!(pending["event"] != first["event"]);
    ensure!(rig.resolve(&first, 200).await?.is_null());
    let late = rig
        .scoped
        .call(
            RING,
            json!({"event":first["event"],"request":{"action":"accept","id":second}}),
            200,
        )
        .await?;
    ensure!(late == json!({"version":1,"active":null}));
    let mut losing = rig.wake(second, &pending).await?;
    let normal = rig.phone.call(CALLS, json!({"action":"sync"}), 200).await?;
    ensure!(normal["active"]["ringEvent"] == pending["event"]);
    let sibling = rig
        .sibling
        .call(CALLS, json!({"action":"sync"}), 200)
        .await?;
    ensure!(
        sibling["active"]["id"] == second.to_string() && sibling["active"]["ringEvent"].is_null()
    );
    rig.sibling
        .call(CALLS, json!({"action":"accept","id":second}), 200)
        .await?;
    ensure!(losing.ask("lost").await? == "ended");
    ensure!(losing.child.wait().await?.success());
    let stop = rig.delivery("stop").await?;
    ensure!(stop["event"] == pending["event"] && stop["expires"] == pending["expires"]);
    ensure!(rig.resolve(&pending, 200).await?.is_null());
    rig.sibling
        .call(CALLS, json!({"action":"end","id":second}), 200)
        .await?;

    let (third, expiring) = rig.invite().await?;
    let mut native = rig.wake(third, &expiring).await?;
    // Withhold every provider stop. The original wall-clock deadline
    // must end the ring, even after a duplicate wake late in the window.
    let remaining = || expiring["expires"].as_u64().unwrap().saturating_sub(now());
    // Owner streams close after 30s idle. Keep ordinary devices online
    // without delivering any push events to the native receiver.
    while remaining() > 6_000 {
        sleep(Duration::from_millis(
            remaining().saturating_sub(4_000).min(10_000),
        ))
        .await;
        let page = rig
            .caller
            .call(CALLS, json!({"action":"sync"}), 200)
            .await?;
        ensure!(page["active"]["id"] == third.to_string());
        rig.sibling.call(SYNC, Value::Null, 200).await?;
        rig.phone.call(SYNC, Value::Null, 200).await?;
        ensure!(rig.resolve(&expiring, 200).await?["expiresAt"] == expiring["expires"]);
    }
    sleep(Duration::from_millis(remaining() + 100)).await;
    ensure!(native.ask("expired").await? == "ended");
    ensure!(native.child.wait().await?.success());
    ensure!(rig.resolve(&expiring, 200).await?.is_null());
    let page = rig
        .caller
        .call(CALLS, json!({"action":"sync"}), 200)
        .await?;
    let missed = page["history"]
        .as_array()
        .context("history")?
        .iter()
        .find(|row| row["id"] == third.to_string())
        .context("expired entry")?;
    ensure!(missed["endedAt"] == expiring["expires"]);
    println!("Original 30s deadline preserved across duplicate and lost stop");

    rig.sibling
        .call(CALLS, json!({"action":"sync"}), 200)
        .await?;
    let (fourth, revoked) = rig.invite().await?;
    ensure!(rig.resolve(&revoked, 200).await?["id"] == fourth.to_string());
    rig.phone.call("/v1/logout", json!({}), 200).await?;
    rig.resolve(&revoked, 401).await?;
    rig.caller
        .call(CALLS, json!({"action":"cancel","id":fourth}), 200)
        .await?;
    rig.finish().await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires both test workers and the caller controller in tests/calling/run.py"]
async fn sleeping_recovery() -> Result<()> {
    timeout(Duration::from_secs(85), recover()).await?
}

async fn recover() -> Result<()> {
    let mut rig = Rig::new(true).await?;
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("caller worker")?;
    let mut sender = Audio::new(Path::new(&exe), "caller")?;
    let id = Uuid::new_v4();
    let mut trial = private::Trial::default();
    let peer = rig.phone.link.remote_id();
    let relay = rig.relay.clone();
    // Use a new connection for the same paired caller, just as a foreground
    // controller would after the capability check. No incoming client yet.
    let caller = Phone::connect(
        &relay,
        &rig.caller.link.remote_id().to_string(),
        &rig.caller.token,
    )
    .await?;
    let start = std::time::Instant::now();
    let (first, mut receiver) = tokio::try_join!(
        observed::connect(
            &caller,
            peer,
            None,
            &relay,
            id,
            &mut sender,
            Some(&mut trial)
        ),
        async {
            let ring = rig.delivery("ring").await?;
            let mut receiver = rig.wake(id, &ring).await?;
            ensure!(receiver.ask("answer").await? == "connected");
            ensure!(receiver.ask("activate").await? == "active");
            Ok::<_, anyhow::Error>(receiver)
        }
    )?;
    // The caller's initial direct dial targets a reserved, silent UDP port.
    // Its real controller must report peerHome before the first tone.
    let status = sender.ask("home\n{\"op\":\"status\"}").await?;
    ensure!(serde_json::from_str::<Value>(&status)?["route"] == 2);
    println!(
        "sleeping_controller_to_private_ms={}",
        start.elapsed().as_millis()
    );
    for phase in ["duplex", "mute", "resume"] {
        let (left, right) = tokio::try_join!(sender.ask(phase), receiver.ask(phase))?;
        println!("private {phase} caller_rx {left} recipient_rx {right}");
    }
    trial.recover(&caller, &relay, &mut sender, &first).await?;
    println!(
        "sleeping_controller_to_direct_ms={}",
        start.elapsed().as_millis()
    );
    // Remove the listener grant before checking both directions a final
    // time. Neither endpoint may open another call or replace its audio handle.
    let mut release = trial.agreement.clone();
    release["action"] = json!("releaseHome");
    ensure!(caller.call(CALLS, release, 200).await?["ready"] == false);
    observed::denied(&caller, trial.agreement.clone()).await?;
    let (l, r) = tokio::try_join!(sender.ask("recovered"), receiver.ask("recovered"))?;
    println!("sleeping_recovered caller_rx {l} recipient_rx {r}");
    ensure!(receiver.ask("deactivate").await? == "inactive");
    caller
        .call(CALLS, json!({"action":"end","id":id}), 200)
        .await?;
    tokio::try_join!(sender.stop(), receiver.stop())?;
    let page = rig.phone.call(CALLS, json!({"action":"sync"}), 200).await?;
    ensure!(page["history"].as_array().context("history")?.len() == 1);
    ensure!(
        page["history"][0]["id"] == id.to_string() && page["history"][0]["outcome"] == "completed"
    );
    rig.finish().await
}
