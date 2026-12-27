//! Process-wide admission for a node, including its member endpoints.
use anyhow::{Context, Result, ensure};
use axum::{extract::Request, http::StatusCode, middleware::Next, response::Response};
use std::{
    fs::{self, DirBuilder, File},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};

pub fn acquire(data: &Path, setup: bool) -> Result<(File, bool)> {
    let known = std::env::var_os("PEPPER_EXPECTED_NODE_ID").is_some();
    if setup && !known && !data.try_exists()? {
        DirBuilder::new().recursive(true).mode(0o700).create(data)?;
    }
    let meta = fs::symlink_metadata(data)?;
    ensure!(
        meta.is_dir() && meta.permissions().mode() & 0o077 == 0,
        "need private node directory"
    );
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("serve.lock"))?;
    lock.try_lock()
        .context("another writer holds the node lock")?;
    let initialize = !data.join("node.sqlite").try_exists()?;
    if initialize {
        ensure!(setup && !known, "missing node archive");
        for entry in data.read_dir()? {
            let entry = entry?;
            ensure!(
                entry.file_name() == "serve.lock"
                    || (entry.file_name() == ".pepper-updates"
                        && entry.file_type()?.is_dir()
                        && std::env::var_os("PEPPER_UPDATE_SOCKET").is_some()),
                "expected an empty data directory"
            );
        }
    }
    Ok((lock, initialize))
}

// A single word avoids racing a new request against the last drain poll.
const CLOSED: usize = 1 << (usize::BITS - 1);
static WORK: AtomicUsize = AtomicUsize::new(0);
pub struct InFlight;
impl Drop for InFlight {
    fn drop(&mut self) {
        WORK.fetch_sub(1, Ordering::AcqRel);
    }
}

pub fn busy() -> bool {
    WORK.load(Ordering::Acquire) != 0
}

pub fn admit() -> Result<InFlight> {
    WORK.try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
        (n < CLOSED).then_some(n + 1)
    })
    .map_err(|_| anyhow::anyhow!("node draining"))?;
    Ok(InFlight)
}

pub async fn admit_http(req: Request, next: Next) -> Result<Response, StatusCode> {
    let _work = admit().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(next.run(req).await)
}

pub async fn shutdown() -> Result<()> {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::select! {
        result = tokio::signal::ctrl_c() => result?,
        _ = term.recv() => (),
    }
    WORK.fetch_or(CLOSED, Ordering::AcqRel);
    // Leave time for closing QUIC before Docker's stop deadline. Incomplete
    // transfers resume using their existing submission ID on reconnect.
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        while WORK.load(Ordering::Acquire) != CLOSED {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    Ok(())
}
