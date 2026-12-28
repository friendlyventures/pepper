use super::*;
use base64::engine::general_purpose::STANDARD;
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, UdpSocket};

struct DockerNode {
    name: String,
    volume: String,
}

impl Drop for DockerNode {
    fn drop(&mut self) {
        let _ = Command::new("docker")
            .args(["rm", "--force", &self.name])
            .output();
        let _ = Command::new("docker")
            .args(["volume", "rm", &self.volume])
            .output();
    }
}

fn docker(args: &[&str]) -> Result<String> {
    let output = Command::new("docker").args(args).output()?;
    ensure!(
        output.status.success(),
        "Docker command failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(String::from_utf8(output.stdout)?.trim().to_owned())
}

fn free_port_pair() -> Result<u16> {
    for _ in 0..32 {
        let first = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        let base = first.local_addr()?.port();
        if base <= u16::MAX - 64
            && let Ok(second) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, base + 1))
        {
            drop((first, second));
            return Ok(base);
        }
    }
    anyhow::bail!("no consecutive local UDP ports available")
}

async fn ready_setup(addr: SocketAddr) -> Result<Value> {
    timeout(Duration::from_secs(30), async {
        let mut last_error = String::new();
        loop {
            let host = format!("localhost:{}", addr.port());
            let request =
                async { setup_request(TcpStream::connect(addr).await?, &host, 200).await };
            let error = match timeout(Duration::from_secs(2), request).await {
                Ok(Ok(value)) => return Ok(value),
                Ok(Err(error)) => error.to_string(),
                Err(_) => "response timed out".to_owned(),
            };
            if error != last_error {
                eprintln!("Test node setup retry: {error}");
                last_error = error;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .context("Docker node setup did not become ready")?
}

async fn enroll_direct(
    public: &Phone,
    grant: &Value,
    name: &str,
    address: SocketAddr,
) -> Result<Phone> {
    let start = public
        .call(
            START,
            json!({"name":name,"code":grant["code"],"password":"node pass"}),
            200,
        )
        .await?;
    let proof = Passkey::new(&start)?.registration(&start)?;
    let login = public.call(FINISH, proof, 200).await?;
    let id = login["account"]["id"].as_str().context("new account ID")?;
    let token = login["token"].as_str().context("new device token")?;
    Phone::connect_direct(id, address, token).await
}

// Run after building the current source as PEPPER_TEST_IMAGE. The test node
// uses disposable storage and a temporary setup listener on the Docker host.
// PEPPER_TEST_LAN_IP must be a reachable IPv4 address on this Docker host,
// such as its bridge gateway when the test itself runs in a container.
// On Linux: docker build -t pepper-node:direct-test .
// Then set PEPPER_TEST_LAN_IP to the Docker bridge gateway and run this ignored
// test with cargo test --test node docker_mapped_member_port -- --ignored.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires Docker, a locally built test image and PEPPER_TEST_LAN_IP"]
async fn docker_mapped_member_port_syncs_media_and_survives_restart() -> Result<()> {
    let ip: Ipv4Addr = std::env::var("PEPPER_TEST_LAN_IP")?.parse()?;
    ensure!(
        !ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast(),
        "use a reachable host IPv4 address"
    );
    let image =
        std::env::var("PEPPER_TEST_IMAGE").unwrap_or_else(|_| "pepper-node:direct-test".into());
    let port = free_port_pair()?;
    let setup_port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port();
    let name = format!("pepper-direct-test-{}", Uuid::new_v4());
    let volume = format!("{name}-data");
    docker(&["volume", "create", &volume])?;
    let _node = DockerNode {
        name: name.clone(),
        volume: volume.clone(),
    };
    let owner_addr = SocketAddr::V4(SocketAddrV4::new(ip, port));
    let member_addr = SocketAddr::V4(SocketAddrV4::new(ip, port + 1));
    let owner_map = format!("{ip}:{port}:{port}/udp");
    let member_map = format!("{ip}:{}:{}/udp", port + 1, port + 1);
    let setup_map = format!("{ip}:{setup_port}:8782/tcp");
    let external = format!("PEPPER_IROH_ADDR={ip}:{port}");
    let origins = format!("PEPPER_ANDROID_ORIGINS={}", test_android_origin());
    let data_mount = format!("{volume}:/data");
    docker(&[
        "run",
        "--detach",
        "--name",
        &name,
        "--publish",
        &owner_map,
        "--publish",
        &member_map,
        "--publish",
        &setup_map,
        "--volume",
        &data_mount,
        "--env",
        &external,
        "--env",
        "PEPPER_ALLOW_REGISTRATION=true",
        "--env",
        "PEPPER_REGISTRATION_PASSWORD=node pass",
        "--env",
        &origins,
        "--entrypoint",
        "/usr/local/lib/pepper/pepper-node",
        &image,
        "serve",
        "--data",
        "/data",
        "--iroh-devices",
        "--setup-ui=0.0.0.0:8782",
    ])?;
    let setup_addr = SocketAddr::V4(SocketAddrV4::new(ip, setup_port));
    let grant = ready_setup(setup_addr).await?;
    let owner_id = grant["id"].as_str().context("owner node ID")?;
    let public = Phone::connect_direct(owner_id, owner_addr, "")
        .await
        .context("connecting to owner over mapped UDP")?;
    let owner = enroll_direct(&public, &grant, "Owner", owner_addr)
        .await
        .context("enrolling owner over mapped UDP")?;
    let invitation = owner.call(INVITE, json!({}), 200).await?;
    let member = enroll_direct(&public, &invitation, "Member", member_addr)
        .await
        .context("enrolling member over mapped UDP")?;
    let member_id = member.link.remote_id().to_string();
    owner.expect_contacts(&[(&member_id, "Member")]).await?;
    member.expect_contacts(&[(owner_id, "Owner")]).await?;
    member.send(owner_id, "direct member message", 200).await?;
    owner
        .expect_received(&member_id, "direct member message")
        .await?;

    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80).encode(
        &[128; 160 * 160],
        160,
        160,
        jpeg_encoder::ColorType::Luma,
    )?;
    let encoded = STANDARD.encode(jpeg);
    let sent = member
        .call(
            "/v1/messages/image",
            json!({
                "peer":owner_id,"submissionId":Uuid::new_v4(),"body":"",
                "image":{"width":160,"height":160,"jpeg":encoded}
            }),
            200,
        )
        .await?;
    let id = sent["message"]["id"].clone();
    wait_for(&owner, false, 0, |page| {
        page["messages"]
            .as_array()
            .is_some_and(|messages| messages.iter().any(|message| message["id"] == id))
    })
    .await?;
    let fetched = owner
        .call("/v1/image", json!({"sender":member_id,"id":id}), 200)
        .await?;
    assert_eq!(fetched["jpeg"], encoded);

    assert_eq!(
        docker(&[
            "exec",
            &name,
            "cat",
            &format!("/data/people/{member_id}/.iroh-port")
        ])?,
        (port + 1).to_string()
    );
    docker(&["restart", &name])?;
    ready_setup(setup_addr).await?;
    let again = Phone::connect_direct(&member_id, member_addr, &member.token).await?;
    assert_eq!(
        again.call(SYNC, Value::Null, 200).await?["nodeVersion"],
        env!("CARGO_PKG_VERSION")
    );
    assert_eq!(
        docker(&[
            "exec",
            &name,
            "cat",
            &format!("/data/people/{member_id}/.iroh-port")
        ])?,
        (port + 1).to_string()
    );
    Ok(())
}
