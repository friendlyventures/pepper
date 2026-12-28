//! Only application bundles signed for this launcher and archive compatibility
//! window are installable. Expiry and the highest seen release gate downloads.
//! Local startup and emergency binary rollback work without a clock or network.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

// The image works without an update channel. Never check for or install
// updates until the Pepper release public key has been provisioned.
const TRUST: &str = include_str!("public.key");

pub(super) fn configured() -> bool {
    B64.decode(TRUST.trim()).is_ok_and(|key| key.len() == 32)
}

// Test images build against a disposable repository and a separate test key.
const TEST_BASE: Option<&str> = option_env!("PEPPER_TEST_UPDATE_BASE");
const REPO: &str = "https://github.com/friendlyventures/pepper-node";
const MANIFEST: &str = "node-update.json";
const MAX_METADATA: usize = 16 * 1024;
const FILES: [&str; 9] = [
    "pepper-node",
    "setup/index.html",
    "setup/app.js",
    "setup/style.css",
    "setup/mark.svg",
    "setup/wordmark.svg",
    "setup/admin.html",
    "setup/admin.js",
    "setup/admin.css",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    bytes: usize,
    sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    format: String,
    version: String,
    minimum: String,
    issued: u64,
    expires: u64,
    amd64: [Entry; FILES.len()],
    arm64: [Entry; FILES.len()],
}

#[derive(Deserialize, Serialize)]
struct Seen {
    version: String,
    issued: u64,
    minimum: String,
    digest: String,
}

impl Release {
    fn decode(metadata: &[u8], key: &str) -> Result<Self> {
        ensure!(metadata.len() <= MAX_METADATA, "oversized release manifest");
        let envelope: Envelope = serde_json::from_slice(metadata)?;
        let payload = B64.decode(envelope.payload)?;
        UnparsedPublicKey::new(&ED25519, B64.decode(key.trim())?)
            .verify(&payload, &B64.decode(envelope.signature)?)
            .map_err(|_| anyhow::anyhow!("invalid node release signature"))?;
        let release: Self = serde_json::from_slice(&payload)?;
        ensure!(
            release.format == "pepper-node-v1",
            "unsupported release format"
        );
        ensure!(
            super::version(&release.minimum)? <= super::version(&release.version)?,
            "invalid version range"
        );
        let [major, minor, patch] = super::version(&release.version)?;
        ensure!(
            release.version == format!("{major}.{minor}.{patch}"),
            "invalid version"
        );
        for (index, entry) in release.files().1.iter().enumerate() {
            let max = if index == 0 { 128 } else { 2 } * 1024 * 1024;
            ensure!(
                (1..=max).contains(&entry.bytes) && B64.decode(&entry.sha256)?.len() == 32,
                "invalid bundle entry"
            );
        }
        Ok(release)
    }

    fn files(&self) -> (&'static str, &[Entry; FILES.len()]) {
        #[cfg(target_arch = "aarch64")]
        return ("arm64", &self.arm64);
        #[cfg(target_arch = "x86_64")]
        return ("amd64", &self.amd64);
    }

    fn fresh(&self, now: u64) -> Result<()> {
        ensure!(
            self.issued <= now + 300
                && self.expires > now
                && self.expires > self.issued
                && self.expires - self.issued <= 90 * 86400,
            "stale release or incorrect system clock"
        );
        Ok(())
    }

    fn observe(&self, root: &Path) -> Result<()> {
        let path = root.join("release-history.json");
        let mut digest = Sha256::new();
        for entry in self.amd64.iter().chain(&self.arm64) {
            digest.update((entry.bytes as u64).to_be_bytes());
            digest.update(&entry.sha256);
        }
        let digest = B64.encode(digest.finalize());
        if path.try_exists()? {
            let seen: Seen = serde_json::from_slice(&fs::read(&path)?)?;
            ensure!(
                super::version(&self.version)? >= super::version(&seen.version)?,
                "release rollback"
            );
            if self.version == seen.version {
                ensure!(
                    self.issued >= seen.issued
                        && self.minimum == seen.minimum
                        && seen.digest == digest,
                    "release metadata changed unexpectedly"
                );
                if seen.issued == self.issued {
                    return Ok(());
                }
            }
        }
        super::write_json(
            &path,
            &Seen {
                version: self.version.clone(),
                issued: self.issued,
                minimum: self.minimum.clone(),
                digest,
            },
        )
    }

    fn eligible(&self, current: &str) -> Result<bool> {
        let from = super::version(current)?;
        Ok(from < super::version(&self.version)? && from >= super::version(&self.minimum)?)
    }
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

fn client() -> Result<reqwest::Client> {
    let _ = iroh_relay::tls::default_provider()
        .as_ref()
        .clone()
        .install_default();
    Ok(reqwest::Client::builder()
        .user_agent("Pepper-Launcher/1")
        .https_only(TEST_BASE.is_none())
        .redirect(reqwest::redirect::Policy::limited(5))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(600))
        .build()?)
}

async fn metadata(request: reqwest::RequestBuilder) -> Result<Vec<u8>> {
    let mut response = request.send().await?.error_for_status()?;
    let mut metadata = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            metadata.len() + chunk.len() <= MAX_METADATA,
            "oversized release metadata"
        );
        metadata.extend_from_slice(&chunk);
    }
    Ok(metadata)
}

// This public feed can only prompt an earlier signed check. Never send the
// installed version, node identity or credentials, or accept a URL from it.
pub(super) async fn hint() -> Result<[u32; 3]> {
    #[derive(Deserialize)]
    struct Index {
        node: String,
    }
    let base = TEST_BASE.unwrap_or("https://updates.peppermessenger.com");
    let bytes = metadata(
        client()?
            .get(format!("{base}/releases"))
            .timeout(Duration::from_secs(10)),
    )
    .await?;
    super::version(&serde_json::from_slice::<Index>(&bytes)?.node)
}

// Retry transient metadata reads and bundle connection failures only. Never
// retry verification failures or append to a partially written bundle.
async fn retry<T, F: Future<Output = Result<T>> + Send>(mut fetch: impl FnMut() -> F) -> Result<T> {
    for delay in [1, 3] {
        match fetch().await {
            Err(e)
                if e.downcast_ref::<reqwest::Error>().is_some_and(|err| {
                    err.is_timeout()
                        || err.is_connect()
                        || err.is_body()
                        || err.is_request()
                        || err
                            .status()
                            .is_some_and(|s| s.is_server_error() || s == 408)
                }) =>
            {
                tokio::time::sleep(Duration::from_secs(delay)).await
            }
            result => return result,
        }
    }
    fetch().await
}

async fn latest(client: &reqwest::Client, root: &Path) -> Result<(Release, Vec<u8>)> {
    let base = TEST_BASE.unwrap_or(REPO);
    let url = format!("{base}/releases/latest/download/{MANIFEST}");
    let metadata = retry(|| metadata(client.get(&url).timeout(Duration::from_secs(20)))).await?;
    let release = Release::decode(&metadata, TRUST)?;
    release.fresh(now()?)?;
    release.observe(root)?;
    Ok((release, metadata))
}

pub(super) enum Offer {
    Current,
    Install(String),
    ImageRequired(String),
}

pub(super) async fn check(root: &Path, current: &str) -> Result<Offer> {
    let (release, _) = latest(&client()?, root).await?;
    Ok(if release.eligible(current)? {
        Offer::Install(release.version)
    } else if super::version(current)? < super::version(&release.minimum)? {
        Offer::ImageRequired(release.version)
    } else {
        Offer::Current
    })
}

fn finish_file(file: File, mode: u32) -> Result<()> {
    file.set_permissions(fs::Permissions::from_mode(mode))?;
    file.sync_all()?;
    Ok(())
}

pub(super) async fn download(root: &Path, current: &str, version: &str, dest: &Path) -> Result<()> {
    let client = client()?;
    let (release, metadata) = latest(&client, root).await?;
    ensure!(
        release.version == version && release.eligible(current)?,
        "release changed, check again"
    );
    let (arch, entries) = release.files();
    let base = TEST_BASE.unwrap_or(REPO);
    let url = format!("{base}/releases/download/v{version}/node-{arch}.bin");
    let mut response =
        retry(|| async { Ok(client.get(&url).send().await?.error_for_status()?) }).await?;
    if !dest.try_exists()? {
        fs::create_dir(dest)?;
    }
    ensure!(
        dest.symlink_metadata()?.is_dir(),
        "invalid staging directory"
    );
    fs::create_dir(dest.join("setup"))?;
    let mut chunk = axum::body::Bytes::new();
    for (index, (entry, path)) in entries.iter().zip(FILES).enumerate() {
        let mut file = File::create_new(dest.join(path))?;
        let mut hash = Sha256::new();
        let mut remaining = entry.bytes;
        while remaining > 0 {
            if chunk.is_empty() {
                chunk = response.chunk().await?.context("truncated node release")?;
            }
            let part = chunk.split_to(chunk.len().min(remaining));
            file.write_all(&part)?;
            hash.update(&part);
            remaining -= part.len();
        }
        ensure!(
            B64.encode(hash.finalize()) == entry.sha256,
            "corrupt release file"
        );
        finish_file(file, if index == 0 { 0o700 } else { 0o600 })?;
    }
    ensure!(
        chunk.is_empty() && response.chunk().await?.is_none(),
        "unexpected trailing data"
    );
    release.fresh(now()?)?;
    let mut file = File::create_new(dest.join(MANIFEST))?;
    file.write_all(&metadata)?;
    finish_file(file, 0o600)?;
    File::open(dest.join("setup"))?.sync_all()?;
    File::open(dest)?.sync_all()?;
    File::open(root)?.sync_all()?;
    Ok(())
}

pub(super) fn verify(dest: &Path, version: &str) -> Result<()> {
    verify_with_key(dest, version, TRUST)
}

fn verify_with_key(dest: &Path, version: &str, key: &str) -> Result<()> {
    ensure!(
        dest.symlink_metadata()?.is_dir() && dest.join("setup").symlink_metadata()?.is_dir(),
        "invalid release directory"
    );
    let manifest = dest.join(MANIFEST);
    let stat = manifest.symlink_metadata()?;
    ensure!(
        stat.is_file() && stat.len() <= MAX_METADATA as u64,
        "invalid release manifest"
    );
    let release = Release::decode(&fs::read(manifest)?, key)?;
    ensure!(release.version == version, "unexpected release version");
    for (entry, path) in release.files().1.iter().zip(FILES) {
        let path = dest.join(path);
        let stat = path.symlink_metadata()?;
        ensure!(
            stat.is_file() && stat.len() == entry.bytes as u64,
            "invalid release file"
        );
        let mut hash = Sha256::new();
        let mut file = File::open(path)?;
        let mut buffer = [0; 64 * 1024];
        loop {
            let bytes = file.read(&mut buffer)?;
            if bytes == 0 {
                break;
            }
            hash.update(&buffer[..bytes]);
        }
        ensure!(
            B64.encode(hash.finalize()) == entry.sha256,
            "corrupt release file"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    use serde_json::json;

    #[tokio::test]
    async fn metadata_retries_transient_http_failures_only() -> Result<()> {
        use axum::{Router, http::StatusCode, routing::get};
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering::SeqCst},
        };

        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let app = Router::new().route(
            "/",
            get(move || {
                let n = count.fetch_add(1, SeqCst);
                async move {
                    match n {
                        0 => (StatusCode::SERVICE_UNAVAILABLE, ""),
                        1 => (StatusCode::OK, "manifest"),
                        _ => (StatusCode::NOT_FOUND, ""),
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/", listener.local_addr()?);
        let server = tokio::spawn(async move { axum::serve(listener, app).await });
        let _ = iroh_relay::tls::default_provider()
            .as_ref()
            .clone()
            .install_default();
        let client = reqwest::Client::builder().no_proxy().build()?;
        assert_eq!(retry(|| metadata(client.get(&url))).await?, b"manifest");
        assert!(retry(|| metadata(client.get(&url))).await.is_err());
        assert_eq!(calls.load(SeqCst), 3);
        server.abort();
        Ok(())
    }

    #[test]
    fn signed_slot_survives_expiry_but_tampering_and_replayed_offers_fail() -> Result<()> {
        let bytes = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(bytes.as_ref()).unwrap();
        let trust = B64.encode(key.public_key());
        let files: Vec<_> = FILES
            .iter()
            .map(|name| {
                json!({
                    "bytes": name.len(), "sha256": B64.encode(Sha256::digest(name.as_bytes()))
                })
            })
            .collect();
        let signed = |version: &str| {
            let payload = serde_json::to_vec(&json!({
                "format":"pepper-node-v1","version":version,"minimum":"0.66.0",
                "issued":100,"expires":200,"arm64":files,"amd64":files
            }))
            .unwrap();
            serde_json::to_vec(&json!({
                "payload":B64.encode(&payload),"signature":B64.encode(key.sign(&payload))
            }))
            .unwrap()
        };
        let archive = tempfile::tempdir()?;
        let dir = archive.path();
        let metadata = signed("1.1.0");
        let release = Release::decode(&metadata, &trust)?;
        assert!(release.eligible("0.66.0")?);
        assert!(!release.eligible("0.65.9")?);
        assert!(!release.eligible("1.1.0")?);
        assert!(release.eligible("0.76.6")?);
        assert!(!release.eligible("1.2.0")?);
        assert!(release.fresh(150).is_ok());
        assert!(release.fresh(200).is_err());
        assert!(Release::decode(&metadata, TRUST).is_err());
        release.observe(dir)?;
        assert!(
            Release::decode(&signed("0.76.6"), &trust)?
                .observe(dir)
                .is_err()
        );

        fs::create_dir(dir.join("setup"))?;
        fs::write(dir.join(MANIFEST), metadata)?;
        for name in FILES {
            fs::write(dir.join(name), name)?;
        }
        verify_with_key(dir, "1.1.0", &trust)?;
        fs::write(dir.join("setup/admin.js"), "setup/admin.jS")?;
        assert!(verify_with_key(dir, "1.1.0", &trust).is_err());
        fs::write(dir.join("setup/admin.js"), "setup/admin.js")?;
        fs::write(dir.join("pepper-node"), "pepper-NODE")?;
        assert!(verify_with_key(dir, "1.1.0", &trust).is_err());
        Ok(())
    }
}
