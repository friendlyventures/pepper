use bot_acceptance::{disposable_admin, purge_all, run_paired, sync};
use pepper_relays::Relays;
use std::{fs, os::unix::fs::PermissionsExt};

fn require_isolation() -> Result<()> {
    let mounts = fs::read_to_string("/proc/self/mountinfo")?;
    for (path, option, tmpfs) in [("/snapshot", "ro", false), ("/data", "rw", true)] {
        let mut entries = mounts
            .lines()
            .filter(|line| line.split_whitespace().nth(4) == Some(path));
        let entry = entries.next().context("missing operator mount")?;
        ensure!(
            entries.next().is_none()
                && entry
                    .split_whitespace()
                    .nth(5)
                    .is_some_and(|v| v.split(',').any(|s| s == option))
                && (!tmpfs || entry.contains(" - tmpfs ")),
            "unsafe operator mount"
        );
    }
    let devices = fs::read_to_string("/proc/net/dev")?;
    ensure!(
        devices
            .lines()
            .skip(2)
            .map(|s| s.trim().split(':').next())
            .eq([Some("lo")]),
        "operator requires an isolated loopback network"
    );
    ensure!(fs::symlink_metadata("/data")?.permissions().mode() & 0o077 == 0);
    Ok(())
}

fn copy_snapshot(source_dir: &Path, data: &Path) -> Result<()> {
    for db in ["node.sqlite", "bots.sqlite"] {
        for suffix in ["", "-wal"] {
            let name = format!("{db}{suffix}");
            let source = source_dir.join(&name);
            if suffix == "-wal" && !source.try_exists()? {
                continue;
            }
            let metadata = fs::symlink_metadata(&source)?;
            ensure!(metadata.is_file() && metadata.permissions().mode() & 0o077 == 0);
            fs::copy(source, data.join(name))?;
        }
    }
    Ok(())
}

// Compare the complete visible history, memberships and unread state, without
// logging any content, user IDs or hashes. Ignore transient presence and clocks.
async fn state_digest(phone: &Phone) -> Result<Vec<u8>> {
    let mut digest = Sha256::new();
    for group in [false, true] {
        let mut cursor = 0;
        loop {
            let page = sync(phone, group, cursor).await?;
            if cursor == 0 {
                for key in ["groups", "invitations", "contacts", "unreadByPeer"] {
                    digest.update(serde_json::to_vec(&page[key])?);
                }
            }
            for message in page["messages"].as_array().context("missing messages")? {
                digest.update(serde_json::to_vec(message)?);
            }
            if page["more"] != true {
                break;
            }
            let next = page["cursor"].as_i64().context("missing cursor")?;
            ensure!(next > cursor, "stalled sync");
            cursor = next;
        }
    }
    Ok(digest.finalize().to_vec())
}

async fn verify_snapshot(data: &Path, owner: EndpointId) -> Result<()> {
    let (devices, actor, observer) = {
        let account = crate::Store::open(data, None)?;
        ensure!(
            account.account.id == owner && account.has_passkey()? && !account.is_deleted()?,
            "snapshot does not match active owner"
        );
        (
            account.devices()?,
            account.test_device()?,
            account.test_device()?,
        )
    };
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (node, ui) = start(data, &relay, Some(true)).await?;
    let admin = disposable_admin(ui, data, owner).await?;
    let owner_id = owner.to_string();
    let before = admin.call("list", json!({})).await?;
    ensure!(
        before["bots"].as_array().is_some_and(Vec::is_empty),
        "expected a fresh bot registry"
    );
    let sender = Phone::connect(&relay, &owner_id, &actor).await?;
    let reader = Phone::connect(&relay, &owner_id, &observer).await?;
    let original = state_digest(&reader).await?;
    let pilots = run_paired(&admin, &relays, &sender, Some(&reader)).await?;
    ensure!(pilots.len() == 2);
    admin.post("logout", json!({})).await?;
    drop(node);
    purge_all(data, &pilots)?;

    let (restarted, ui) = start(data, &relay, Some(true)).await?;
    let admin = disposable_admin(ui, data, owner).await?;
    ensure!(admin.call("list", json!({})).await?["bots"] == before["bots"]);
    admin.post("logout", json!({})).await?;
    let reader = Phone::connect(&relay, &owner_id, &observer).await?;
    ensure!(
        state_digest(&reader).await? == original,
        "unexpected change after purge"
    );
    reader.call("/v1/logout", json!({}), 200).await?;
    reader.call(SYNC, Value::Null, 401).await?;
    let sender = Phone::connect(&relay, &owner_id, &actor).await?;
    sender.call(SYNC, Value::Null, 401).await?;
    drop(restarted);
    ensure!(crate::Store::open(data, None)?.devices()? == devices);
    ensure!(data.join("bot-keys").read_dir()?.next().is_none());
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a read-only owner snapshot and isolated operator container"]
async fn owner_snapshot() -> Result<()> {
    require_isolation()?;
    let owner = std::env::var("PEPPER_PILOT_OWNER")?.parse()?;
    let work = tempfile::tempdir_in("/data")?;
    fs::set_permissions(work.path(), fs::Permissions::from_mode(0o700))?;
    copy_snapshot(Path::new("/snapshot"), work.path())?;
    timeout(
        Duration::from_secs(240),
        verify_snapshot(work.path(), owner),
    )
    .await??;
    work.close()?;
    Ok(())
}
