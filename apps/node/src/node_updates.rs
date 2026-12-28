//! Private launcher protocol for the two authenticated management entry points.
//! Keep the status snapshot separate from the launcher's recovery journal.
use crate::{
    bots::roles::{Role, Session},
    store::{Denied, Shared},
};
use anyhow::{Result, ensure};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{env, fs, io::Read, path::Path, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    time::{sleep, timeout},
};
use uuid::Uuid;

const LIMIT: u64 = 8192;

// Only admit new event headers readable by the last committed binary.
// The public snapshot can say "checking" with the candidate version for
// the entire probation. The launcher commits journal.status.current first,
// atomically, and never rolls back behind it within a running process.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum MediaWrites {
    Legacy,
    Extended,
    Paired,
    LargeVideo,
}

impl MediaWrites {
    fn committed() -> Self {
        let Some(status) = env::var_os("PEPPER_UPDATE_STATUS") else {
            return Self::LargeVideo;
        };
        let journal = Path::new(&status).with_file_name("journal.json");
        Self::from_journal(&journal).unwrap_or(Self::Legacy)
    }

    fn from_journal(path: &Path) -> Option<Self> {
        #[derive(Deserialize)]
        struct Journal {
            status: Committed,
        }
        #[derive(Deserialize)]
        struct Committed {
            current: String,
        }
        let journal: Journal = serde_json::from_slice(&snapshot(path)?).ok()?;
        let mut parts = journal.status.current.split('.');
        let mut version = [0u32; 3];
        for n in &mut version {
            let part = parts.next()?;
            *n = part.parse().ok()?;
            if n.to_string() != part {
                return None;
            }
        }
        if parts.next().is_some() {
            return None;
        }
        Some(if version >= [1, 1, 1] {
            Self::LargeVideo
        } else if version >= [0, 71, 0] {
            Self::Paired
        } else if version >= [0, 69, 0] {
            Self::Extended
        } else {
            Self::Legacy
        })
    }

    pub(crate) fn current() -> Self {
        *MEDIA.borrow()
    }

    pub(crate) fn subscribe() -> tokio::sync::watch::Receiver<Self> {
        MEDIA.subscribe()
    }
}

static MEDIA: std::sync::LazyLock<tokio::sync::watch::Sender<MediaWrites>> =
    std::sync::LazyLock::new(|| tokio::sync::watch::channel(MediaWrites::committed()).0);

fn refresh_media() -> bool {
    if MediaWrites::current() == MediaWrites::LargeVideo {
        return false;
    }
    let committed = MediaWrites::committed();
    MEDIA.send_if_modified(|current| {
        if *current >= committed {
            return false;
        }
        *current = committed;
        true
    })
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Status {},
    Check {},
    Configure {
        automatic: bool,
        hour: u8,
    },
    Install {
        version: String,
        #[serde(rename = "requestId")]
        request_id: Uuid,
    },
}

impl Command {
    fn valid(&self) -> bool {
        match self {
            Self::Configure { hour, .. } => *hour < 24,
            Self::Install {
                version,
                request_id,
            } => {
                !request_id.is_nil()
                    && version.split('.').count() == 3
                    && version
                        .split('.')
                        .all(|n| n.parse::<u32>().is_ok_and(|v| v.to_string() == n))
            }
            _ => true,
        }
    }
}

fn status(bytes: &[u8]) -> Option<Value> {
    let mut data: Value = serde_json::from_slice(bytes).ok()?;
    let obj = data.as_object_mut()?;
    obj.retain(|key, _| {
        matches!(
            key.as_str(),
            "current" | "automatic" | "hour" | "available" | "phase" | "detail" | "requestId"
        )
    });
    if !data["current"].is_string()
        || !data["automatic"].is_boolean()
        || data["hour"].as_u64()? >= 24
        || !data["phase"].is_string()
    {
        return None;
    }
    Some(data)
}

// Called on a blocking store worker. Sync must never have to reach the
// launcher over IPC or wait on internet access.
pub(crate) fn update_status() -> Option<Value> {
    let Some(path) = env::var_os("PEPPER_UPDATE_STATUS") else {
        return Some(
            json!({"current":env!("CARGO_PKG_VERSION"),"automatic":false,"hour":0,"phase":"unsupported"}),
        );
    };
    status(&snapshot(Path::new(&path))?)
}

fn snapshot(path: &Path) -> Option<Vec<u8>> {
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    Read::take(file, LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    Some(bytes)
}

#[derive(Clone)]
pub(crate) enum Caller {
    Web(Session),
    Device(String),
}

impl Caller {
    async fn authorize(&self, db: &Shared, action: &'static str, dispatch: bool) -> Result<()> {
        let caller = self.clone();
        db.with_store(move |s| {
            let (actor, session) = match &caller {
                Caller::Device(token) => {
                    s.authorize(token)?;
                    ensure!(s.node_role()? != Role::Member, Denied::NodeOwner);
                    (s.account.id, None)
                }
                Caller::Web(session) => (session.actor, Some(session)),
            };
            let hub = s.bots.as_ref().ok_or(Denied::NodeOwner)?;
            if dispatch {
                hub.authorize_update(actor, session, action)
            } else {
                ensure!(hub.role(actor)?.can_update(action), Denied::NodeOwner);
                Ok(())
            }
        })
        .await
    }
}

async fn exchange(
    path: &Path,
    command: Command,
    db: &Shared,
    caller: Caller,
    action: &'static str,
) -> Result<Value> {
    let mut socket = UnixStream::connect(path).await?;
    // An actor may have lost access while waiting for the launcher.
    caller.authorize(db, action, true).await?;
    let mut bytes = serde_json::to_vec(&command)?;
    bytes.push(b'\n');
    socket.write_all(&bytes).await?;
    let mut reply = Vec::new();
    BufReader::new(socket.take(LIMIT))
        .read_until(b'\n', &mut reply)
        .await?;
    ensure!(reply.last() == Some(&b'\n'), "missing response");
    status(&reply).ok_or_else(|| anyhow::anyhow!("invalid status"))
}

pub(crate) async fn request(
    db: &Shared,
    body: Value,
    caller: Caller,
) -> Result<Value, (StatusCode, &'static str)> {
    let invalid = (StatusCode::BAD_REQUEST, "Invalid update request");
    let unavailable = (StatusCode::SERVICE_UNAVAILABLE, "Node updater unavailable");
    let command: Command = serde_json::from_value(body).map_err(|_| invalid)?;
    if !command.valid() {
        return Err(invalid);
    }
    let action = match command {
        Command::Status {} => "status",
        Command::Check {} => "check",
        Command::Install { .. } => "install",
        Command::Configure { .. } => "configure",
    };
    let denied = |e: anyhow::Error| match e.downcast_ref::<Denied>() {
        Some(Denied::Auth) => (StatusCode::UNAUTHORIZED, "Device revoked"),
        Some(_) => (StatusCode::FORBIDDEN, "Insufficient permission"),
        None => unavailable,
    };
    caller.authorize(db, action, false).await.map_err(denied)?;
    let read = matches!(command, Command::Status {});
    let Some(path) = env::var_os("PEPPER_UPDATE_SOCKET") else {
        if read {
            return update_status().ok_or(unavailable);
        }
        return Err(unavailable);
    };
    let reply = timeout(
        Duration::from_secs(6),
        exchange(Path::new(&path), command, db, caller, action),
    )
    .await
    .map_err(|_| unavailable)?
    .map_err(denied)?;
    if !read {
        wake(db).await;
    }
    Ok(reply)
}

async fn wake(db: &Shared) {
    if let Ok(Some(hub)) = db.with_store(|s| Ok(s.bots.clone())).await {
        for account in hub.stores() {
            let _ = account
                .with_store(|s| {
                    if s.node_role()? != Role::Member {
                        s.notify_devices();
                    }
                    Ok(())
                })
                .await;
        }
    }
}

// Periodic checks and automatic installs can also change the atomically
// replaced status file when no device is interacting with the node.
pub(crate) fn watch(db: &Shared) {
    use std::os::unix::fs::MetadataExt;
    let Some(path) = env::var_os("PEPPER_UPDATE_STATUS") else {
        return;
    };
    let weak = db.downgrade();
    tokio::spawn(async move {
        let revision = || {
            fs::metadata(&path)
                .ok()
                .map(|m| (m.ino(), m.mtime(), m.mtime_nsec()))
        };
        let mut previous = revision();
        loop {
            sleep(Duration::from_secs(2)).await;
            let Some(db) = weak.upgrade() else {
                break;
            };
            let current = revision();
            // Also recover if the journal was momentarily unreadable or
            // promotion happened between endpoint bind and watcher startup.
            if refresh_media() || current != previous {
                previous = current;
                wake(&db).await;
            }
        }
    });
}

#[cfg(test)]
#[test]
fn large_video_waits_for_the_committed_launcher_version() -> Result<()> {
    let root = tempfile::tempdir()?;
    let journal = root.path().join("journal.json");
    for (current, allowed) in [
        ("1.1.0", false),
        ("1.1.1-rc", false),
        ("1.1.1", true),
        ("1.1.2", true),
    ] {
        fs::write(
            &journal,
            json!({ "status": { "current": current } }).to_string(),
        )?;
        assert_eq!(
            MediaWrites::from_journal(&journal) == Some(MediaWrites::LargeVideo),
            allowed
        );
    }
    Ok(())
}
