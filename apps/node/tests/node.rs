// Public interfaces only. All people and phones use the same local relay.
#[path = "node/attachments.rs"]
mod attachments;
#[path = "node/bot_acceptance.rs"]
mod bot_acceptance;
#[path = "node/bot_examples.rs"]
mod bot_examples;
#[cfg(target_os = "macos")]
#[path = "node/calling.rs"]
mod calling;
#[path = "node/deletion.rs"]
mod deletion;
#[path = "node/desktop_link.rs"]
mod desktop_link;
#[path = "node/direct_ports.rs"]
mod direct_ports;
#[path = "node/dot_bridge.rs"]
mod dot_bridge;
#[path = "node/file_previews.rs"]
mod file_previews;
#[path = "node/presence.rs"]
mod presence;
#[path = "node/profile.rs"]
mod profile;

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ciborium::{cbor, value::Value::Bytes};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl,
    endpoint::{Connection, presets},
};
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    net::SocketAddr,
    path::Path,
    process::{Child, Command},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::{sleep, timeout},
};
use uuid::Uuid;

const BIN: &str = env!("CARGO_BIN_EXE_pepper-node");
const SYNC: &str = "/v1/sync?after=0";

const RP: &str = "peppermessenger.com";
const INVITE: &str = "/v1/guests/invite";
const START: &str = "/v1/guests/start";
const FINISH: &str = "/v1/guests/finish";
const RECOVER: &str = "/v1/recover/finish";

struct Process(Child, Option<tempfile::NamedTempFile>);

impl Process {
    fn new(child: Child) -> Self {
        Self(child, None)
    }

    fn last_delivery_stage(&self) -> Option<String> {
        let log = std::fs::read_to_string(self.1.as_ref()?.path()).ok()?;
        // Child logs may also contain setup links. Only report the stage.
        log.lines()
            .rev()
            .find(|line| line.starts_with("DM delivery stalled "))?
            .split_whitespace()
            .find_map(|word| word.strip_prefix("stage=").map(str::to_owned))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// Let each listener own its port from the outset. Probing a port after releasing
// a reservation can connect to a different process during parallel startup.
async fn launch(command: &mut Command, flag: &str) -> Result<(Process, SocketAddr)> {
    // A node can announce both the device service and the private setup UI.
    let prefix = match flag {
        "--setup-ui" => "Setup UI listening at http://",
        "--bind" if command.get_args().next().is_some_and(|arg| arg == "relay") => {
            "Relay listening at http://"
        }
        "--bind" => "Device service listening at http://",
        _ => anyhow::bail!("unexpected listener flag: {flag}"),
    };
    // The suite launches a relay per test, often against a freshly linked
    // binary. Bound concurrent cold starts, releasing the slot at readiness
    // so tests can keep several servers alive without blocking each other.
    static STARTING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _slot = STARTING.acquire().await?;
    let log = tempfile::NamedTempFile::new()?;
    let started = tokio::time::Instant::now();
    let mut process = Process::new(
        command
            .arg(format!("{flag}=127.0.0.1:0"))
            .stderr(log.reopen()?)
            .spawn()?,
    );
    let pid = process.0.id();
    loop {
        if let Some(status) = process.0.try_wait()? {
            anyhow::bail!(
                "child {pid} exited ({status}) before printing {prefix:?}, stderr: {:?}",
                std::fs::read_to_string(log.path())?
            );
        }
        let output = std::fs::read_to_string(log.path())?;
        if let Some((lines, _)) = output.rsplit_once('\n')
            && let Some(addr) = lines.lines().find_map(|line| line.strip_prefix(prefix))
        {
            process.1 = Some(log);
            return Ok((process, addr.parse()?));
        }
        let elapsed = started.elapsed();
        ensure!(
            elapsed < Duration::from_secs(20),
            "child {pid} still running after {elapsed:?} waiting for {prefix:?}, stderr: {output:?}"
        );
        sleep(Duration::from_millis(20)).await;
    }
}

async fn start(
    data: &Path,
    relay: &RelayUrl,
    registration: Option<bool>,
) -> Result<(Process, SocketAddr)> {
    start_with_preview(data, relay, registration, None).await
}

async fn start_with_preview(
    data: &Path,
    relay: &RelayUrl,
    registration: Option<bool>,
    preview_socket: Option<&Path>,
) -> Result<(Process, SocketAddr)> {
    let mut command = Command::new(BIN);
    command.arg("serve").arg("--data").arg(data).args([
        "--relay",
        relay.as_str(),
        "--iroh-devices",
    ]);
    command.env_remove("PEPPER_REGISTRATION_PASSWORD");
    command.env_remove("PEPPER_PREVIEW_SOCKET");
    if let Some(socket) = preview_socket {
        command.env("PEPPER_PREVIEW_SOCKET", socket);
    }
    command.env("PEPPER_ANDROID_ORIGINS", test_android_origin());
    command.env(
        "PEPPER_ALLOW_REGISTRATION",
        registration.unwrap_or(true).to_string(),
    );
    if registration == Some(true) {
        command.env("PEPPER_REGISTRATION_PASSWORD", "node pass");
    }
    if registration.is_none() {
        return launch(&mut command, "--bind").await;
    }
    command.args([
        "--bind",
        "127.0.0.1:0",
        "--setup-root",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../setup"),
    ]);
    launch(&mut command, "--setup-ui").await
}

async fn setup(addr: SocketAddr, status: u16) -> Result<Value> {
    setup_request(TcpStream::connect(addr).await?, &addr.to_string(), status).await
}

// HTTP/1.0 uses EOF to delimit the response.
async fn setup_request(
    mut stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    host: &str,
    status: u16,
) -> Result<Value> {
    let request = format!(
        "POST /node HTTP/1.0\r\nHost: {host}\r\nOrigin: http://{host}\r\n\
         X-Pepper-Setup: 1\r\nContent-Length: 0\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await?;
    let mut reply = String::new();
    stream.read_to_string(&mut reply).await?;
    let (headers, body) = reply
        .split_once("\r\n\r\n")
        .context("missing HTTP headers")?;
    assert_eq!(
        headers.split_whitespace().nth(1),
        Some(status.to_string().as_str()),
        "POST /node"
    );
    if status == 200 {
        Ok(serde_json::from_str(body)?)
    } else {
        Ok(Value::Null)
    }
}

#[tokio::test]
async fn direct_setup_rejects_a_rebound_hostname() -> Result<()> {
    let tmp = tempfile::tempdir_in("/tmp")?;
    let data = tmp.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_server, setup_addr) = start(&data, &relay, Some(true)).await?;
    setup_request(
        TcpStream::connect(setup_addr).await?,
        "attacker.example",
        403,
    )
    .await?;
    let valid = setup(setup_addr, 200).await?;
    assert!(valid["code"].is_string());
    Ok(())
}

#[tokio::test]
async fn setup_socket_bootstraps_a_private_node_without_exposing_setup_on_device_http() -> Result<()>
{
    let tmp = tempfile::tempdir_in("/tmp")?;
    let data = tmp.path().join("node");
    let socket = data.join("run/setup.sock");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let mut command = Command::new(BIN);
    command
        .args(["serve", "--data"])
        .arg(data)
        .args([
            "--iroh-devices",
            "--relay",
            &format!("http://{addr}"),
            "--setup-root",
            concat!(env!("CARGO_MANIFEST_DIR"), "/../setup"),
            "--setup-socket",
        ])
        .arg(&socket);
    let (_server, device) = launch(&mut command, "--bind").await?;
    let stream = timeout(Duration::from_secs(5), async {
        loop {
            match tokio::net::UnixStream::connect(&socket).await {
                Err(err)
                    if matches!(
                        err.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
                    ) =>
                {
                    sleep(Duration::from_millis(20)).await;
                }
                result => return result,
            }
        }
    })
    .await??;
    let grant = setup_request(stream, "private.example", 200).await?;
    assert!(grant["qr"].as_str().context("QR")?.contains("<svg"));
    setup(device, 404).await?;
    Ok(())
}

struct Phone {
    _endpoint: Endpoint,
    link: Connection,
    token: String,
}

impl Phone {
    async fn connect_direct(id: &str, address: SocketAddr, token: &str) -> Result<Self> {
        let id = id.parse::<EndpointId>()?;
        // The Docker test has no relay fallback. A successful request proves
        // the published UDP path reached this authenticated account.
        let endpoint = pepper_relays::endpoint_builder()
            .relay_mode(RelayMode::Disabled)
            .bind()
            .await?;
        let remote = EndpointAddr::new(id).with_ip_addr(address);
        let link = timeout(
            Duration::from_secs(15),
            endpoint.connect(remote, b"pepper/device/1"),
        )
        .await
        .context("direct Iroh connection timed out")??;
        assert_eq!(link.remote_id(), id);
        Ok(Self {
            _endpoint: endpoint,
            link,
            token: token.to_owned(),
        })
    }

    async fn connect(relay: &RelayUrl, id: &str, token: &str) -> Result<Self> {
        let id = id.parse::<EndpointId>()?;
        let endpoint = Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .relay_mode(RelayMode::custom([relay.clone()]))
            .bind()
            .await?;
        timeout(Duration::from_secs(10), endpoint.online())
            .await
            .context("test endpoint could not reach its relay")?;
        let remote = EndpointAddr::new(id).with_relay_url(relay.clone());
        let link = endpoint.connect(remote, b"pepper/device/1").await?;
        assert_eq!(link.remote_id(), id);
        Ok(Self {
            _endpoint: endpoint,
            link,
            token: token.to_owned(),
        })
    }

    async fn call(&self, path: &str, body: Value, status: u16) -> Result<Value> {
        let mut frame = json!({"path": path});
        if !body.is_null() {
            frame["body"] = body;
        }
        if !self.token.is_empty() {
            frame["token"] = json!(self.token);
        }
        let (mut tx, mut rx) = self.link.open_bi().await?;
        tx.write_all(&serde_json::to_vec(&frame)?).await?;
        tx.finish()?;
        let bytes = rx.read_to_end(6 * 1024 * 1024).await?;
        let reply: Value = serde_json::from_slice(&bytes)?;
        assert_eq!(reply["status"], status, "{path}");
        if status == 200
            && (path == "/v1/image" || (path == "/v1/groups" && frame["body"]["action"] == "image"))
        {
            // The length must arrive before the media and cover exactly
            // the encoded JSON body, including its base64 expansion.
            let prefix = format!(
                r#"{{"bodyBytes":{},"status":200,"body":"#,
                reply["bodyBytes"]
            );
            assert!(bytes.starts_with(prefix.as_bytes()));
            assert_eq!(reply["bodyBytes"], bytes.len() - prefix.len() - 1);
        } else {
            assert!(reply.get("bodyBytes").is_none());
        }
        Ok(reply["body"].clone())
    }

    async fn enroll(
        &self,
        relay: &RelayUrl,
        grant: &Value,
        name: &str,
    ) -> Result<(Phone, Passkey)> {
        let body = json!({"name":name, "code":grant["code"], "password":"node pass"});
        let start = self.call(START, body, 200).await?;
        let passkey = Passkey::new(&start)?;
        let proof = passkey.registration(&start)?;
        let login = self.call(FINISH, proof.clone(), 200).await?;
        self.call(FINISH, proof, 401).await?;
        assert_eq!(login["account"]["name"], name);
        let id = login["account"]["id"].as_str().context("account ID")?;
        let token = login["token"].as_str().context("device token")?;
        // The handle is the only account locator available on a replacement phone.
        let mut handle = self.link.remote_id().as_bytes().to_vec();
        handle.extend(id.parse::<EndpointId>()?.as_bytes());
        assert_eq!(passkey.handle, B64.encode(handle));
        Ok((Phone::connect(relay, id, token).await?, passkey))
    }

    async fn recover(&self, relay: &RelayUrl, key: &Passkey, previous: &Phone) -> Result<Phone> {
        let challenge = self.call("/v1/recover/start", json!({}), 200).await?;
        let proof = key.assertion(&challenge, key);
        let login = self.call(RECOVER, proof.clone(), 200).await?;
        self.call(RECOVER, proof, 401).await?;
        let id = previous.link.remote_id().to_string();
        assert_eq!(login["account"]["id"], id);
        let token = login["token"].as_str().context("recovered token")?;
        assert_ne!(token, previous.token);
        Phone::connect(relay, &id, token).await
    }

    // Check the first sync, without polling or approving a contact request.
    async fn expect_contacts(&self, expected: &[(&str, &str)]) -> Result<()> {
        let page = self.call(SYNC, Value::Null, 200).await?;
        let contacts = page["contacts"].as_array().context("missing contacts")?;
        assert_eq!(contacts.len(), expected.len());
        for (id, name) in expected {
            assert!(
                contacts
                    .iter()
                    .any(|p| p["id"] == *id && p["name"] == *name && p["deleted"] != true)
            );
        }
        assert_eq!(page["incoming"], json!([]));
        assert_eq!(page["outgoing"], json!([]));
        Ok(())
    }

    async fn send(&self, peer: &str, body: &str, status: u16) -> Result<()> {
        let message = json!({"submissionId":Uuid::new_v4(),"peer":peer,"body":body});
        self.call("/v1/messages", message, status).await?;
        Ok(())
    }

    async fn expect_received(&self, sender: &str, body: &str) -> Result<()> {
        self.expect_received_within(sender, body, Duration::from_secs(15))
            .await
    }

    async fn expect_received_within(
        &self,
        sender: &str,
        body: &str,
        budget: Duration,
    ) -> Result<()> {
        timeout(budget, async {
            loop {
                let page = self.call(SYNC, Value::Null, 200).await?;
                let messages = page["messages"].as_array().context("missing messages")?;
                if messages.iter().any(|m| {
                    m["sender"] == sender && m["body"] == body && m["status"] == "received"
                }) {
                    return Ok(());
                }
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("message never arrived")?
    }
}

const DELETE: &str = "/v1/messages/delete";
const GROUP: &str = "/v1/groups";

async fn owner(
    data: &Path,
    relay: &RelayUrl,
    name: &str,
) -> Result<(Process, Phone, Phone, Passkey)> {
    let (node, ui) = start(data, relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(relay, grant["id"].as_str().context("node ID")?, "").await?;
    let (phone, key) = public.enroll(relay, &grant, name).await?;
    Ok((node, public, phone, key))
}

async fn member(public: &Phone, owner: &Phone, relay: &RelayUrl, name: &str) -> Result<Phone> {
    let grant = owner.call(INVITE, json!({}), 200).await?;
    Ok(public.enroll(relay, &grant, name).await?.0)
}

#[tokio::test]
async fn ringing_is_available_without_enrolling_any_device() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (server, public, owner, _) = owner(&data, &relay, "Alex").await?;
    let guest = member(&public, &owner, &relay, "Sam").await?;
    let sync = json!({"action":"sync"});
    public.call("/v1/calls", sync.clone(), 401).await?;
    for phone in [&owner, &guest] {
        let page = phone.call("/v1/calls", sync.clone(), 200).await?;
        assert_eq!(page["callsRing"], 1);
        assert_eq!(page["ringRegistered"], false);
    }
    drop(server);
    let (_restarted, _) = start(&data, &relay, Some(false)).await?;
    for phone in [&owner, &guest] {
        let id = phone.link.remote_id().to_string();
        let restored = Phone::connect(&relay, &id, &phone.token).await?;
        let page = restored.call("/v1/calls", sync.clone(), 200).await?;
        assert_eq!(page["callsRing"], 1);
        assert_eq!(page["ringRegistered"], false);
    }
    Ok(())
}

async fn page(phone: &Phone, groups: bool, after: i64) -> Result<Value> {
    if groups {
        phone
            .call(GROUP, json!({"action":"sync","after":after}), 200)
            .await
    } else {
        phone
            .call(&format!("/v1/sync?after={after}"), Value::Null, 200)
            .await
    }
}

async fn wait_for(
    phone: &Phone,
    groups: bool,
    after: i64,
    check: impl Fn(&Value) -> bool,
) -> Result<Value> {
    timeout(Duration::from_secs(15), async {
        loop {
            let p = page(phone, groups, after).await?;
            if check(&p) {
                return Ok(p);
            }
            sleep(Duration::from_millis(75)).await;
        }
    })
    .await
    .context("sync did not converge")?
}

fn cursor(page: &Value) -> i64 {
    page["cursor"].as_i64().unwrap()
}

fn has(page: &Value, key: &str, target: &Value) -> bool {
    page[key].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|m| m["sender"] == target["sender"] && m["id"] == target["id"])
    })
}

async fn expect_removed(phone: &Phone, groups: bool, after: i64, targets: &[&Value]) -> Result<()> {
    let delta = wait_for(phone, groups, after, |p| {
        targets.iter().all(|m| has(p, "deletions", m))
    })
    .await?;
    assert!(cursor(&delta) > after);
    let full = page(phone, groups, 0).await?;
    for m in targets {
        assert!(!has(&delta, "messages", m));
        assert!(!has(&full, "messages", m));
    }
    for deletion in delta["deletions"].as_array().unwrap() {
        assert!(deletion.get("body").is_none());
    }
    Ok(())
}

fn pair(a: &Path, alice: &Phone, b: &Path, bob: &Phone) -> Result<()> {
    let aid = alice.link.remote_id().to_string();
    let bid = bob.link.remote_id().to_string();
    for (dir, name, peer) in [(&a, "Bob", &bid), (&b, "Alice", &aid)] {
        ensure!(
            Command::new(BIN)
                .arg("peer")
                .arg("--data")
                .arg(dir)
                .args(["--name", name, "--id", peer])
                .status()?
                .success()
        );
    }
    Ok(())
}

// A local discoverable ES256 credential with "none" attestation. Exercise the
// public WebAuthn endpoints, including signature verification, without a browser.
struct Passkey {
    key: EcdsaKeyPair,
    id: Uuid,
    handle: String,
}

fn test_android_origin() -> String {
    format!("android:apk-key-hash:{}", B64.encode([0x42; 32]))
}

fn client_data(start: &Value, kind: &str) -> Vec<u8> {
    // Exercise iOS registration and recovery from a configured Android app.
    let origin = if kind == "webauthn.get" {
        test_android_origin()
    } else {
        format!("https://{RP}")
    };
    json!({
        "type":kind,"challenge":start["options"]["challenge"],
        "origin":origin,"crossOrigin":false
    })
    .to_string()
    .into_bytes()
}

fn authenticator_data(flags: u8) -> Vec<u8> {
    let mut data = Sha256::digest(RP.as_bytes()).to_vec();
    data.push(flags);
    // Synced passkeys can have zero counters. Replay protection must still work.
    data.extend(0_u32.to_be_bytes());
    data
}

impl Passkey {
    fn new(start: &Value) -> Result<Self> {
        let options = &start["options"];
        assert_eq!(options["rp"]["id"], RP);
        assert_eq!(
            options["authenticatorSelection"]["userVerification"],
            "required"
        );
        assert_eq!(options["authenticatorSelection"]["residentKey"], "required");
        let rng = SystemRandom::new();
        let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let bytes = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        Ok(Self {
            key: EcdsaKeyPair::from_pkcs8(alg, bytes.as_ref(), &rng).unwrap(),
            id: Uuid::new_v4(),
            handle: options["user"]["id"]
                .as_str()
                .context("user handle")?
                .to_owned(),
        })
    }

    fn finish(&self, start: &Value, response: Value) -> Value {
        let id = B64.encode(self.id.as_bytes());
        json!({"session":start["session"], "credential":{
            "type":"public-key", "id":id, "rawId":id, "response":response
        }})
    }

    fn registration(&self, start: &Value) -> Result<Value> {
        // User present, verified, attested credential data attached.
        let mut auth = authenticator_data(0x45);
        auth.extend([0; 16]); // zero AAGUID
        auth.extend(16_u16.to_be_bytes());
        auth.extend(self.id.as_bytes());
        let point = self.key.public_key().as_ref();
        // COSE EC2, ES256, P-256, followed by the uncompressed X and Y.
        let cose = cbor!({1 => 2, 3 => -7, -1 => 1,
            -2 => Bytes(point[1..33].to_vec()), -3 => Bytes(point[33..].to_vec())})?;
        ciborium::into_writer(&cose, &mut auth)?;
        let object = cbor!({"fmt" => "none", "attStmt" => {}, "authData" => Bytes(auth)})?;
        let mut attestation = Vec::new();
        ciborium::into_writer(&object, &mut attestation)?;
        Ok(self.finish(
            start,
            json!({
                "clientDataJSON": B64.encode(client_data(start,"webauthn.create")),
                "attestationObject": B64.encode(attestation),
            }),
        ))
    }

    fn assertion(&self, start: &Value, signer: &Passkey) -> Value {
        assert_eq!(start["options"]["rpId"], RP);
        assert_eq!(start["options"]["userVerification"], "required");
        let client = client_data(start, "webauthn.get");
        let auth = authenticator_data(0x05);
        let mut signed = auth.clone();
        signed.extend(Sha256::digest(&client));
        let signature = signer.key.sign(&SystemRandom::new(), &signed).unwrap();
        self.finish(
            start,
            json!({
                "clientDataJSON": B64.encode(client),
                "authenticatorData": B64.encode(auth),
                "signature": B64.encode(signature.as_ref()),
                "userHandle": self.handle
            }),
        )
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn passkeys_isolate_node_accounts_and_recover_their_archives() -> Result<()> {
    timeout(Duration::from_secs(60), shared_node()).await?
}

async fn shared_node() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("node");
    let init = Command::new(BIN)
        .args(["init", "--data"])
        .arg(&data)
        .output()?;
    ensure!(
        init.status.success(),
        "{}",
        String::from_utf8_lossy(&init.stderr)
    );
    let node_id = String::from_utf8(init.stdout)?.trim().to_owned();
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (server, ui) = start(&data, &relay, Some(true)).await?;
    let root = setup(ui, 200).await?;
    assert_eq!(root["id"], node_id);
    assert!(root["qr"].as_str().context("QR")?.contains("<svg"));
    assert_eq!(root["password"], true);
    let public = Phone::connect(&relay, &node_id, "").await?;
    public.call(INVITE, json!({}), 401).await?;
    public
        .call(START, json!({"name":"Alex","code":root["code"]}), 403)
        .await?;
    public
        .call(
            START,
            json!({"name":"Alex","code":root["code"],"password":"wrong"}),
            403,
        )
        .await?;
    public.call("/v1/activity", json!({}), 401).await?;
    public.call("/v1/photo", json!({"id":node_id}), 401).await?;
    let (mut owner, owner_key) = public.enroll(&relay, &root, "Alex").await?;
    assert_eq!(owner.link.remote_id().to_string(), node_id);
    assert!(setup(ui, 200).await?.get("code").is_none());
    // The owner may withdraw even after the recipient has opened a passkey prompt.
    let canceled = owner.call(INVITE, json!({}), 200).await?;
    let prompt = public
        .call(
            START,
            json!({"code":canceled["code"],"name":"Sam","password":"node pass"}),
            200,
        )
        .await?;
    let pending = Passkey::new(&prompt)?.registration(&prompt)?;
    owner
        .call("/v1/guests/cancel", json!({"code":canceled["code"]}), 200)
        .await?;
    public.call(FINISH, pending, 401).await?;
    owner.expect_contacts(&[]).await?;

    // Two challenges can be outstanding. Only one may redeem the grant.
    let grant = owner.call(INVITE, json!({}), 200).await?;
    assert_eq!(grant["id"], node_id);
    let other = json!({"code":grant["code"],"name":"Other","password":"node pass"});
    let prompt = public.call(START, other.clone(), 200).await?;
    let (mut sam, sam_key) = public.enroll(&relay, &grant, "Sam").await?;
    let sam_id = sam.link.remote_id().to_string();
    assert_ne!(sam_id, node_id);
    public
        .call(FINISH, Passkey::new(&prompt)?.registration(&prompt)?, 401)
        .await?;
    public.call(START, other, 401).await?;
    sam.call(INVITE, json!({}), 403).await?;
    std::mem::swap(&mut owner.token, &mut sam.token);
    owner.call(SYNC, Value::Null, 401).await?;
    sam.call(SYNC, Value::Null, 401).await?;
    std::mem::swap(&mut owner.token, &mut sam.token);

    owner.expect_contacts(&[(&sam_id, "Sam")]).await?;
    sam.expect_contacts(&[(&node_id, "Alex")]).await?;
    // The Mac's wait is independent of regular device RPC. A received
    // message must wake it before the idle timeout, without a focus event.
    let remote = EndpointAddr::new(sam.link.remote_id()).with_relay_url(relay.clone());
    let watch = sam._endpoint.connect(remote, b"pepper/wake/1").await?;
    let revision = sam.call(SYNC, Value::Null, 200).await?["wakeRevision"].clone();
    let wait = |token: String| {
        let request = json!({"token":token,"revision":revision});
        let watch = &watch;
        async move {
            let (mut tx, mut rx) = watch.open_bi().await?;
            tx.write_all(&serde_json::to_vec(&request)?).await?;
            tx.finish()?;
            Ok::<_, anyhow::Error>(rx.read_to_end(2).await?)
        }
    };
    let mut pending = Box::pin(wait(sam.token.clone()));
    assert!(
        timeout(Duration::from_millis(100), &mut pending)
            .await
            .is_err()
    );
    sam.call(SYNC, Value::Null, 200).await?;
    owner.send(&sam_id, "Hi Sam", 200).await?;
    assert_eq!(timeout(Duration::from_secs(4), pending).await??, b"ok");
    // A commit between sync and subscribing is also immediately observable.
    assert_eq!(
        timeout(Duration::from_secs(2), wait(sam.token.clone())).await??,
        b"ok"
    );
    // An invalid token must never get the wake acknowledgement. QUIC may
    // report either a stream reset or an empty EOF when the server rejects it.
    let rejected = timeout(Duration::from_secs(2), wait(owner.token.clone())).await?;
    assert!(rejected.map_or(true, |reply| reply.is_empty()));
    sam.send(&node_id, "Hi Alex", 200).await?;
    owner.expect_received(&sam_id, "Hi Alex").await?;
    sam.expect_received(&node_id, "Hi Sam").await?;

    let (kim, kim_key) = public.enroll(&relay, &root, "Kim").await?;
    kim.expect_contacts(&[(&node_id, "Alex")]).await?;
    assert_eq!(
        kim.call(SYNC, Value::Null, 200).await?["messages"],
        json!([])
    );
    kim.send(&sam_id, "Hi Sam", 403).await?;
    sam.expect_contacts(&[(&node_id, "Alex")]).await?;

    // Storage is sufficient for delivery. Only the recipient can mark it read.
    let outgoing = |page: &Value| {
        page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["recipient"] == sam_id)
            .unwrap()
            .clone()
    };
    let id = loop {
        let message = outgoing(&owner.call(SYNC, Value::Null, 200).await?);
        if message["status"] == "delivered" {
            assert!(message.get("readAt").is_none());
            break message["id"].clone();
        }
        sleep(Duration::from_millis(70)).await;
    };
    let receipt = |read| json!({"peer":node_id,"receipts":[{"id":id,"read":read}]});
    kim.call("/v1/activity", receipt(true), 400).await?;
    sam.call("/v1/activity", json!({"peer":node_id,"typing":true}), 200)
        .await?;
    sam.call("/v1/activity", receipt(false), 200).await?;
    loop {
        let page = owner.call(SYNC, Value::Null, 200).await?;
        if outgoing(&page)["status"] == "delivered" && page["typing"] == json!([sam_id]) {
            break;
        }
        sleep(Duration::from_millis(70)).await;
    }
    sam.call("/v1/activity", json!({"peer":node_id,"typing":false}), 200)
        .await?;
    let synced = sam.call(SYNC, Value::Null, 200).await?;
    assert_eq!(synced["canReadTime"], true);
    let read_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis() as i64;
    let mut timed = receipt(true);
    timed["receipts"][0]["readAt"] = json!(read_at);
    sam.call("/v1/activity", timed, 200).await?;
    sam.call("/v1/activity", receipt(true), 200).await?;
    sam.call("/v1/activity", receipt(false), 200).await?;
    loop {
        let page = owner.call(SYNC, Value::Null, 200).await?;
        if outgoing(&page)["status"] == "read" && page["typing"] == json!([]) {
            assert_eq!(outgoing(&page)["readAt"], read_at);
            break;
        }
        sleep(Duration::from_millis(70)).await;
    }
    // Knowing the original ID grants no authority in another conversation.
    let target = json!({"sender":node_id,"id":id});
    let reaction = json!({"peer":node_id,"reaction":{"sender":node_id,"id":id,"emoji":"👍🏽"}});
    let reply = json!({"peer":node_id,"submissionId":Uuid::new_v4(),"body":"Yes","replyTo":target});
    kim.call("/v1/activity", reaction.clone(), 400).await?;
    kim.call("/v1/messages", reply.clone(), 400).await?;
    sam.call("/v1/activity", reaction, 200).await?;
    let result = sam.call("/v1/messages", reply.clone(), 200).await?;
    assert_eq!(result["message"]["replyTo"], target);
    let mut conflict = reply;
    conflict["replyTo"] = Value::Null;
    sam.call("/v1/messages", conflict, 409).await?;
    owner.expect_received(&sam_id, "Yes").await?;
    loop {
        let page = owner.call(SYNC, Value::Null, 200).await?;
        if outgoing(&page)["reactions"] == json!({"theirs":"👍🏽"}) {
            assert_eq!(outgoing(&page)["status"], "read");
            assert!(
                page["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["body"] == "Yes" && m["replyTo"] == target)
            );
            break;
        }
        sleep(Duration::from_millis(70)).await;
    }
    // Photos follow accepted contacts and propagate removal as a new revision.
    let mut image = Vec::new();
    jpeg_encoder::Encoder::new(&mut image, 80).encode(
        &vec![120; 160 * 160 * 3],
        160,
        160,
        jpeg_encoder::ColorType::Rgb,
    )?;
    sam.call("/v1/profile", json!({"photo":"bad"}), 400).await?;
    for (version, photo) in [
        (
            1,
            json!(base64::engine::general_purpose::STANDARD.encode(&image)),
        ),
        (2, Value::Null),
    ] {
        sam.call("/v1/profile", json!({"photo":photo}), 200).await?;
        loop {
            let page = owner.call(SYNC, Value::Null, 200).await?;
            if page["photos"][&sam_id] == version {
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(
            owner.call("/v1/photo", json!({"id":sam_id}), 200).await?["photo"],
            photo
        );
        kim.call("/v1/photo", json!({"id":sam_id}), 403).await?;
    }
    // A third account on this node cannot read a private message photo, even
    // with the exact sender and UUID. Only dimensions go through normal sync.
    let jpeg = base64::engine::general_purpose::STANDARD.encode(&image);
    let upload = json!({"submissionId":Uuid::new_v4(), "peer":node_id, "body":"",
        "image":{"width":160,"height":160,"jpeg":jpeg}});
    for invalid in [
        json!({"width":160,"height":160,"jpeg":"not base64"}),
        json!({"width":160,"height":160,"jpeg":"/9j/2Q=="}),
        json!({"width":161,"height":160,"jpeg":jpeg}),
        json!({"width":1601,"height":160,"jpeg":jpeg}),
        json!({"width":160,"height":160,"jpeg":"A".repeat(512 * 1024 + 4)}),
        Value::Null,
    ] {
        let mut bad = upload.clone();
        bad["image"] = invalid;
        sam.call("/v1/messages/image", bad, 400).await?;
    }
    let result = sam.call("/v1/messages/image", upload.clone(), 200).await?;
    let photo = &result["message"];
    assert_eq!(photo["image"], json!({"width":160,"height":160}));
    assert_eq!(
        sam.call("/v1/messages/image", upload, 200).await?["message"]["id"],
        photo["id"]
    );
    let target = json!({"sender":sam_id,"id":photo["id"]});
    owner.expect_received(&sam_id, "").await?;
    let page = owner.call(SYNC, Value::Null, 200).await?;
    assert_eq!(page["canSendImages"], true);
    assert!(
        page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == photo["id"] && m["image"] == photo["image"] && m["body"] == "")
    );
    assert!(!page.to_string().contains(&jpeg));
    for phone in [&owner, &sam] {
        assert_eq!(
            phone.call("/v1/image", target.clone(), 200).await?["jpeg"],
            jpeg
        );
    }
    public.call("/v1/image", target.clone(), 401).await?;
    kim.call("/v1/image", target.clone(), 404).await?;
    const EDIT: &str = "/v1/messages/edit";
    assert_eq!(page["canEdit"], true);
    let caption = json!({"id":photo["id"],"body":"Morning light","expectedEditedAt":0});
    public.call(EDIT, caption.clone(), 401).await?;
    owner.call(EDIT, caption.clone(), 400).await?;
    kim.call(EDIT, caption.clone(), 400).await?;
    let changed = sam.call(EDIT, caption.clone(), 200).await?;
    assert_eq!(changed["message"]["image"], photo["image"]);
    let date = &changed["message"]["editedAt"];
    assert!(date.as_i64().unwrap() > photo["createdAt"].as_i64().unwrap());
    assert_eq!(
        sam.call(EDIT, caption, 200).await?["message"]["editedAt"],
        *date
    );
    owner.expect_received(&sam_id, "Morning light").await?;
    let mut clear = json!({"id":photo["id"],"body":"","expectedEditedAt":0});
    sam.call(EDIT, clear.clone(), 409).await?;
    clear["expectedEditedAt"] = date.clone();
    sam.call(EDIT, clear, 200).await?;
    owner.expect_received(&sam_id, "").await?;
    let spare = owner.call(INVITE, json!({}), 200).await?;
    // Restart in recovery-only mode. A replacement phone has no local token.
    drop(server);
    let (_restarted, closed_ui) = start(&data, &relay, Some(false)).await?;
    let replacement = Phone::connect(&relay, &node_id, "").await?;
    assert!(setup(closed_ui, 200).await?.get("code").is_none());
    for link in [&root, &spare] {
        replacement
            .call(
                START,
                json!({"name":"New","code":link["code"],"password":"node pass"}),
                410,
            )
            .await?;
    }
    let challenge = replacement
        .call("/v1/recover/start", json!({}), 200)
        .await?;
    // All identifiers are correct, but the owner signed for Sam.
    replacement
        .call(RECOVER, sam_key.assertion(&challenge, &owner_key), 401)
        .await?;
    replacement
        .call(RECOVER, sam_key.assertion(&challenge, &sam_key), 401)
        .await?;

    let restored = replacement.recover(&relay, &sam_key, &sam).await?;
    let history = restored.call(SYNC, Value::Null, 200).await?;
    assert_eq!(outgoing(&history)["reactions"], json!({"mine":"👍🏽"}));
    restored.expect_contacts(&[(&node_id, "Alex")]).await?;
    restored.expect_received(&node_id, "Hi Sam").await?;
    restored.call(INVITE, json!({}), 403).await?;
    let restored_owner = replacement.recover(&relay, &owner_key, &owner).await?;
    restored_owner.expect_received(&sam_id, "Hi Alex").await?;
    assert_eq!(
        restored_owner
            .call("/v1/image", target.clone(), 200)
            .await?["jpeg"],
        jpeg
    );
    let recovered = outgoing(&restored_owner.call(SYNC, Value::Null, 200).await?);
    assert_eq!(recovered["status"], "read");
    assert_eq!(recovered["readAt"], read_at);
    restored_owner.call(INVITE, json!({}), 410).await?;

    // Two accounts on the same node still publish via their own authenticated
    // endpoints. The recipient can neither remove the card nor impersonate Sam.
    let sent = restored
        .call(
            "/v1/messages",
            json!({
                "peer":node_id,"submissionId":Uuid::new_v4(),"body":"https://example.org/product?s=&igrules=true"
            }),
            200,
        )
        .await?;
    let link_id = &sent["message"]["id"];
    assert_eq!(history["canRichLinkPreview"], true);
    let card = json!({"href":"https://example.org/product?s=&igrules=true","title":"Example",
        "image":{"width":160,"height":160,"jpeg":jpeg}});
    for (field, bad) in [
        (
            "href",
            json!("https://example.org/product?s=&igrules=false"),
        ),
        ("href", json!("https://example.org/product")),
        ("image", json!({"width":161,"height":160,"jpeg":jpeg})),
        ("image", json!({"width":160,"height":160,"jpeg":"/9j/2Q=="})),
        (
            "image",
            json!({"width":160,"height":160,"jpeg":"A".repeat(16_388)}),
        ),
    ] {
        let mut invalid = card.clone();
        invalid[field] = bad;
        restored
            .call(
                "/v1/activity",
                json!({"peer":node_id,"linkPreview":{"id":link_id,"preview":invalid}}),
                400,
            )
            .await?;
    }
    restored
        .call(
            "/v1/activity",
            json!({"peer":node_id,"linkPreview":{"id":link_id,"preview":card}}),
            200,
        )
        .await?;
    loop {
        let page = restored_owner.call(SYNC, Value::Null, 200).await?;
        if page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == *link_id && m["linkPreview"] == card)
        {
            break;
        }
        sleep(Duration::from_millis(70)).await;
    }
    restored_owner
        .call(
            "/v1/activity",
            json!({"peer":sam_id,"linkPreview":{"id":link_id,"preview":null}}),
            400,
        )
        .await?;

    restored
        .call(
            "/v1/activity",
            json!({"peer":node_id,"linkPreview":{"id":link_id,"preview":null}}),
            200,
        )
        .await?;
    loop {
        let page = restored_owner.call(SYNC, Value::Null, 200).await?;
        if let Some(message) = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == *link_id && m["linkPreviewRemoved"] == true)
        {
            assert!(message.get("linkPreview").is_none());
            assert_eq!(message["body"], card["href"]);
            break;
        }
        sleep(Duration::from_millis(70)).await;
    }

    // Log out only this token. The passkey and other phone remain active.
    const LOGOUT: &str = "/v1/logout";
    const DELETE: &str = "/v1/account/delete/start";
    const ERASE: &str = "/v1/account/delete/finish";
    let other = replacement.recover(&relay, &sam_key, &sam).await?;
    restored.call(LOGOUT, json!({}), 200).await?;
    restored.call(SYNC, Value::Null, 401).await?;
    restored.call(DELETE, json!({}), 401).await?;
    other.expect_received(&node_id, "Hi Sam").await?;
    let sam_again = replacement.recover(&relay, &sam_key, &sam).await?;

    // Account deletion must also erase an upload which never got a message.
    let part = vec![0x55; 1 << 20];
    let chunk: String = Sha256::digest(&part)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let staged = data
        .join("people")
        .join(&sam_id)
        .join("node.sqlite.chunks")
        .join(&chunk[..2])
        .join(&chunk);
    let upload = json!({"largeFile":{"action":"put","id":Uuid::new_v4(),
        "size":5*part.len(),"offset":0,"data":base64::engine::general_purpose::STANDARD.encode(&part)}});
    other.call("/v1/messages/image", upload, 200).await?;
    assert_eq!(std::fs::read(&staged)?, part);

    // The correct credential on a different device, the wrong credential,
    // and a challenge for recovery all fail even with a valid bearer token.
    let prompt = other.call(DELETE, json!({}), 200).await?;
    assert_eq!(prompt["nodeId"], node_id);
    let proof = sam_key.assertion(&prompt, &sam_key);
    sam_again.call(ERASE, proof.clone(), 401).await?;
    other.call(ERASE, proof, 401).await?;
    let prompt = other.call(DELETE, json!({}), 200).await?;
    other
        .call(ERASE, owner_key.assertion(&prompt, &owner_key), 401)
        .await?;
    let prompt = replacement
        .call("/v1/recover/start", json!({}), 200)
        .await?;
    restored_owner
        .call(ERASE, owner_key.assertion(&prompt, &owner_key), 401)
        .await?;
    other.expect_received(&node_id, "Hi Sam").await?;

    let prompt = other.call(DELETE, json!({}), 200).await?;
    let proof = sam_key.assertion(&prompt, &sam_key);
    assert_eq!(
        other.call(ERASE, proof.clone(), 200).await?,
        json!({"deleted":true})
    );
    other.call(ERASE, proof, 401).await?;
    sam_again.call(SYNC, Value::Null, 401).await?;
    let prompt = replacement
        .call("/v1/recover/start", json!({}), 200)
        .await?;
    replacement
        .call(RECOVER, sam_key.assertion(&prompt, &sam_key), 401)
        .await?;
    let retired = data.join("people").join(&sam_id).join("node.sqlite");
    assert!(!staged.try_exists()?);
    let db = rusqlite::Connection::open(&retired)?;
    for table in [
        "messages",
        "message_media",
        "group_media",
        "media_blobs",
        "large_batches",
        "large_parts",
        "large_chunks",
        "peer_file_progress",
        "message_edits",
        "receipts",
        "reactions",
        "link_previews",
        "devices",
        "passkey",
        "portraits",
        "peers",
        "contact_invites",
    ] {
        let query = format!("SELECT COUNT(*) FROM {table}");
        assert_eq!(
            db.query_row(&query, [], |r| r.get::<_, i64>(0))?,
            0,
            "{table}"
        );
    }
    drop(db);
    loop {
        let page = restored_owner.call(SYNC, Value::Null, 200).await?;
        if page["contacts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == sam_id && p["deleted"] == true)
        {
            break;
        }
        sleep(Duration::from_millis(100)).await;
    }
    restored_owner.expect_received(&sam_id, "Hi Alex").await?;
    assert_eq!(
        restored_owner.call("/v1/image", target, 200).await?["jpeg"],
        jpeg
    );
    restored_owner
        .send(&sam_id, "No more messages", 403)
        .await?;

    // The node survives owner erasure. A new person using the same display
    // name must never inherit the owner ID or its automatic relationships.
    let prompt = restored_owner.call(DELETE, json!({}), 200).await?;
    restored_owner
        .call(ERASE, owner_key.assertion(&prompt, &owner_key), 200)
        .await?;
    restored_owner.call(SYNC, Value::Null, 401).await?;
    drop(_restarted);
    let (_after_delete, ui) = start(&data, &relay, Some(true)).await?;
    let setup = setup(ui, 200).await?;
    assert_eq!(setup["id"], node_id);
    let public = Phone::connect(&relay, &node_id, "").await?;
    let prompt = public.call("/v1/recover/start", json!({}), 200).await?;
    public
        .call(RECOVER, owner_key.assertion(&prompt, &owner_key), 401)
        .await?;
    assert!(setup.get("code").is_none());
    // A previously shared registration link can still enroll a member,
    // but the retired owner's console no longer publishes that link.
    let (new_owner_name, _) = public.enroll(&relay, &root, "Alex").await?;
    assert_eq!(
        new_owner_name.call(SYNC, Value::Null, 200).await?["nodeRole"],
        "member"
    );
    assert_ne!(new_owner_name.link.remote_id().to_string(), node_id);
    new_owner_name.expect_contacts(&[]).await?;
    let kim = public.recover(&relay, &kim_key, &kim).await?;
    kim.call(SYNC, Value::Null, 200).await?;
    Ok(())
}
