//! Off by default. tests/calling/run.py supplies the native test executable.
//! Signaling crosses the normal owner protocol via the fixture relay. Media
//! uses only loopback, either directly or through an approved private home.
use super::*;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader, Lines};
use tokio::process::{Child as Worker, ChildStdout};

#[path = "../../../../tests/calling/group.rs"]
mod group;
#[path = "../../../../tests/calling/observed.rs"]
mod observed;
#[path = "../../../../tests/calling/private.rs"]
mod private;
#[path = "../../../../tests/calling/ring.rs"]
mod ring;
#[path = "../../../../tests/calling/video.rs"]
mod video;

const CALLS: &str = "/v1/calls";

struct Audio {
    child: Worker,
    replies: Lines<BufReader<ChildStdout>>,
}

impl Audio {
    fn new(exe: &Path, role: &str) -> Result<Self> {
        Self::spawn(
            tokio::process::Command::new(exe)
                .args(["--ignored", "--exact", "interop::device", "--nocapture"])
                .env("PEPPER_TEST_VOICE_ROLE", role),
        )
    }

    fn spawn(command: &mut tokio::process::Command) -> Result<Self> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let replies = BufReader::new(child.stdout.take().unwrap()).lines();
        Ok(Self { child, replies })
    }

    async fn ask(&mut self, input: &str) -> Result<String> {
        let pipe = self.child.stdin.as_mut().unwrap();
        pipe.write_all(input.as_bytes()).await?;
        pipe.write_all(b"\n").await?;
        while let Some(line) = self.replies.next_line().await? {
            if let Some(data) = line.strip_prefix("VOICE ") {
                return Ok(data.to_owned());
            }
        }
        anyhow::bail!("media worker stopped before replying")
    }

    async fn stop(&mut self) -> Result<()> {
        ensure!(self.ask("end").await? == "closed");
        ensure!(self.child.wait().await?.success());
        Ok(())
    }
}

async fn signal(phone: &Phone, id: Uuid, offer: &str) -> Result<()> {
    let parsed: Value = serde_json::from_str(offer)?;
    let ips: Vec<SocketAddr> = serde_json::from_value(parsed["ips"].clone())?;
    ensure!(!ips.is_empty() && ips.iter().all(|addr| addr.ip().is_loopback()));
    phone
        .call(
            CALLS,
            json!({"action":"signal","id":id,"generation":1,"data":offer}),
            200,
        )
        .await?;
    Ok(())
}

// Observe the same owner wake as a paired device. A home may commit between
// taking a revision and opening the wait stream, so always read revision first.
async fn wait_call(
    phone: &Phone,
    relay: &RelayUrl,
    check: impl Fn(&Value) -> bool,
) -> Result<Value> {
    wait_snapshot(phone, relay, json!({"action":"sync"}), check).await
}

async fn wait_snapshot(
    phone: &Phone,
    relay: &RelayUrl,
    sync: Value,
    check: impl Fn(&Value) -> bool,
) -> Result<Value> {
    timeout(Duration::from_secs(12), async {
        loop {
            let revision = phone.call(SYNC, Value::Null, 200).await?["wakeRevision"].clone();
            let page = phone.call(CALLS, sync.clone(), 200).await?;
            if check(&page) {
                return Ok(page);
            }
            let addr = EndpointAddr::new(phone.link.remote_id()).with_relay_url(relay.clone());
            let watch = phone._endpoint.connect(addr, b"pepper/wake/1").await?;
            let (mut tx, mut rx) = watch.open_bi().await?;
            tx.write_all(&serde_json::to_vec(
                &json!({"revision":revision,"token":phone.token}),
            )?)
            .await?;
            tx.finish()?;
            ensure!(rx.read_to_end(2).await? == b"ok");
        }
    })
    .await
    .context("call snapshot did not converge")?
}

async fn remote(phone: &Phone, relay: &RelayUrl, id: Uuid) -> Result<String> {
    let page = wait_call(phone, relay, |p| !p["active"]["signal"].is_null()).await?;
    let live = &page["active"];
    ensure!(live["id"] == id.to_string() && live["state"] == "connected");
    ensure!(live["signal"]["generation"] == 1);
    Ok(live["signal"]["data"]
        .as_str()
        .context("missing offer")?
        .to_owned())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the native worker built by tests/calling/run.py"]
async fn same_home_voice() -> Result<()> {
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("run tests/calling/run.py")?;
    timeout(Duration::from_secs(90), run(Path::new(&exe), false, false)).await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the native worker built by tests/calling/run.py"]
async fn federated_voice() -> Result<()> {
    let exe = std::env::var_os("PEPPER_TEST_VOICE_BIN").context("run tests/calling/run.py")?;
    timeout(Duration::from_secs(90), run(Path::new(&exe), true, false)).await?
}

async fn run(exe: &Path, federated: bool, discover: bool) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    ensure!(addr.ip().is_loopback());
    let relay = format!("http://{addr}").parse()?;
    let a = dir.path().join("alice");
    let b = dir.path().join("bob");
    let (node, public, alice, key) = owner(&a, &relay, "Alice").await?;
    let (_other, mut bob) = if federated {
        let (second, _, phone, _) = owner(&b, &relay, "Bob").await?;
        ensure!(node.0.id() != second.0.id());
        (Some(second), phone)
    } else {
        (None, member(&public, &alice, &relay, "Bob").await?)
    };
    let mut sibling = public.recover(&relay, &key, &alice).await?;
    let sync = json!({"action":"sync"});
    public.call(CALLS, sync.clone(), 401).await?;
    for phone in [&alice, &bob, &sibling] {
        ensure!(phone.call(SYNC, Value::Null, 200).await?["callsVersion"] == 1);
        phone.call(CALLS, sync.clone(), 200).await?;
    }
    if federated {
        // A real token from the other home cannot operate this account.
        std::mem::swap(&mut bob.token, &mut sibling.token);
        bob.call(CALLS, sync.clone(), 401).await?;
        std::mem::swap(&mut bob.token, &mut sibling.token);
        let peer = alice.link.remote_id();
        ensure!(peer != bob.link.remote_id());
        let probe = json!({"action":"sync","probe":peer});
        ensure!(bob.call(CALLS, probe.clone(), 200).await?["peers"] == json!([]));
        bob.call(
            CALLS,
            json!({"action":"invite","peer":peer,"id":Uuid::new_v4()}),
            409,
        )
        .await?;
        let untouched = alice.call(CALLS, sync.clone(), 200).await?;
        ensure!(untouched["active"].is_null() && untouched["history"] == json!([]));
        pair(&a, &alice, &b, &bob)?;
        // Only the two new test accounts exist. A cached negative capability
        // may outlive the contact update, so wait for explicit readiness.
        timeout(Duration::from_secs(12), async {
            while bob.call(CALLS, probe.clone(), 200).await?["peers"] != json!([peer]) {
                sleep(Duration::from_millis(500)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await
        .context("remote voice capability was not advertised")??;
        println!("Rejected foreign token and non-contact invite before pairing two homes");
    }
    let id = Uuid::new_v4();
    let mut caller = Audio::new(exe, "caller")?;
    let mut answerer = Audio::new(exe, "answerer")?;
    let start = std::time::Instant::now();
    let call = id.to_string();
    let (outgoing, incoming) = if discover {
        let offers = tokio::try_join!(
            observed::connect(
                &bob,
                alice.link.remote_id(),
                None,
                &relay,
                id,
                &mut caller,
                None
            ),
            observed::connect(
                &alice,
                bob.link.remote_id(),
                Some(&sibling),
                &relay,
                id,
                &mut answerer,
                None
            )
        )?;
        ensure!(sibling.call(CALLS, sync.clone(), 200).await?["active"].is_null());
        println!("Verified paired-home discovery on both media sockets via callSession");
        offers
    } else {
        let invite = json!({"action":"invite","id":id,"peer":alice.link.remote_id()});
        bob.call(CALLS, invite, 200).await?;
        for device in [&alice, &sibling] {
            let page = wait_call(device, &relay, |p| p["active"]["state"] == "ringing").await?;
            ensure!(page["active"]["id"] == id.to_string());
            ensure!(page["active"]["signal"].is_null());
        }
        let accept = json!({"action":"accept","id":id});
        alice.call(CALLS, accept.clone(), 200).await?;
        sibling.call(CALLS, accept, 409).await?;
        wait_call(&bob, &relay, |p| p["active"]["state"] == "connected").await?;
        let (outgoing, incoming) = tokio::try_join!(caller.ask(&call), answerer.ask(&call))?;
        signal(&bob, id, &outgoing).await?;
        signal(&alice, id, &incoming).await?;
        ensure!(sibling.call(CALLS, sync.clone(), 200).await?["active"].is_null());
        let for_bob = remote(&bob, &relay, id).await?;
        let for_alice = remote(&alice, &relay, id).await?;
        ensure!(for_bob == incoming && for_alice == outgoing);
        let (left, right) = tokio::try_join!(caller.ask(&for_bob), answerer.ask(&for_alice))?;
        ensure!(left == "connected" && right == "connected");
        (outgoing, incoming)
    };
    let event = if discover {
        "controller_start"
    } else {
        "invite"
    };
    println!(
        "{event}_to_both_connected_ms={}",
        start.elapsed().as_millis()
    );
    for phase in ["duplex", "mute", "resume"] {
        let (left, right) = tokio::try_join!(caller.ask(phase), answerer.ask(phase))?;
        println!("{phase} caller_rx {left} answerer_rx {right}");
    }
    let end = json!({"action":"end","id":id});
    bob.call(CALLS, end.clone(), 200).await?;
    bob.call(CALLS, end, 200).await?;
    tokio::try_join!(caller.stop(), answerer.stop())?;
    for (phone, peer, direction) in [
        (&bob, alice.link.remote_id(), "outgoing"),
        (&alice, bob.link.remote_id(), "incoming"),
        (&sibling, bob.link.remote_id(), "incoming"),
    ] {
        let page = wait_call(phone, &relay, |p| p["history"][0]["id"] == call).await?;
        ensure!(page["active"].is_null());
        ensure!(page["history"].as_array().context("history")?.len() == 1);
        let entry = &page["history"][0];
        ensure!(entry["id"] == call && entry["outcome"] == "completed");
        ensure!(entry["peer"] == peer.to_string() && entry["direction"] == direction);
        let serialized = page.to_string();
        ensure!(!serialized.contains("signal") && !serialized.contains("127.0.0.1"));
        for offer in [&outgoing, &incoming] {
            let value: Value = serde_json::from_str(offer)?;
            ensure!(!serialized.contains(value["id"].as_str().context("no media ID")?));
        }
    }
    println!("Verified two-way Opus, mute, resume, teardown and synced history");
    Ok(())
}
