//! Stable container entrypoint. Only serve is supervised. CLI commands use
//! the active release. Child must allow .pepper-updates during first init,
//! close cleanly on SIGINT, and serve /healthz on its configured bind.
//! PEPPER_UPDATE_SOCKET: one command per Unix connection, newline JSON.
//! PEPPER_UPDATE_STATUS: public status snapshot, replaced atomically.
//! Child health response: {ok:true, version:"...", id:"...", busy?:bool}.
//! Set busy=true during active transfers to defer automatic updates.

#[path = "launcher/release.rs"]
mod release;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::{self, DirBuilder, File},
    io::Write,
    net::SocketAddr,
    os::unix::{
        fs::{DirBuilderExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixListener,
    process::Child,
    signal::unix::{SignalKind, signal},
    sync::{mpsc, oneshot},
    time::{Instant, timeout},
};
use uuid::Uuid;

const BUILTIN: &str = env!("CARGO_PKG_VERSION");
const BINARY: &str = "/usr/local/lib/pepper/pepper-node";

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Status {},
    Configure { automatic: bool, hour: u8 },
    Check {},
    Install { version: String, request_id: Uuid },
}

#[derive(Default, Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    Preparing,
    Restarting,
    Updated,
    RolledBack,
    Failed,
    Unsupported,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    current: String,
    available: Option<String>,
    automatic: bool,
    hour: u8,
    phase: Phase,
    detail: Option<String>,
    request_id: Option<Uuid>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Journal {
    status: Status,
    owner: Option<String>,
    // None uses the immutable image. Booleans name the two fixed paths.
    active: Option<bool>,
    trial: Option<String>,
    quarantine: Option<String>,
}

fn slot(root: &Path, index: bool) -> PathBuf {
    root.join(if index { "b" } else { "a" })
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = fs::remove_file(&tmp);
    let mut file = File::create_new(&tmp)?;
    file.write_all(&serde_json::to_vec(value)?)?;
    file.sync_all()?;
    fs::rename(tmp, path)?;
    File::open(path.parent().unwrap())?.sync_all()?;
    Ok(())
}

fn version(s: &str) -> Result<[u32; 3]> {
    let v = s
        .split('.')
        .map(str::parse)
        .collect::<Result<Vec<_>, _>>()?;
    let parts: [u32; 3] = v
        .try_into()
        .map_err(|_| anyhow::anyhow!("invalid version"))?;
    ensure!(
        s == format!("{}.{}.{}", parts[0], parts[1], parts[2]),
        "noncanonical version"
    );
    Ok(parts)
}

impl Journal {
    fn load(root: &Path) -> Result<Self> {
        let path = root.join("journal.json");
        if !path.try_exists()? {
            return Ok(Self {
                status: Status {
                    current: BUILTIN.into(),
                    hour: 3,
                    ..Default::default()
                },
                ..Default::default()
            });
        }
        let mut state: Self = serde_json::from_slice(&fs::read(path)?)?;
        ensure!(state.status.hour < 24, "invalid update window");
        // The operator can pin the expected identity independently of this
        // volume. A journal from a different volume cannot override that pin.
        if let (Some(pin), Some(owner)) = (env::var_os("PEPPER_EXPECTED_NODE_ID"), &state.owner) {
            ensure!(pin == owner.as_str(), "wrong archive identity");
        }
        // Changing to an older container must never cause an implicit downgrade.
        if version(BUILTIN)? >= version(&state.status.current)? {
            state.active = None;
            state.status.current = BUILTIN.into();
        } else {
            ensure!(
                state.active.is_some(),
                "this archive requires a newer container"
            );
        }
        Ok(state)
    }

    fn recover(&mut self) {
        self.status.available = None;
        if let Some(failed) = self.trial.take() {
            // Activation may have served traffic. Only compatible upgrades
            // reach this point, and the live archive is never rewound.
            self.quarantine = Some(failed);
            self.phase(
                Phase::RolledBack,
                Some("The update was interrupted. The previous version is running."),
            );
        } else if self.status.phase == Phase::Preparing {
            self.phase(
                Phase::Failed,
                Some("Preparation was interrupted. Check for updates to try again."),
            );
        } else if self.status.phase == Phase::Checking {
            self.phase(Phase::Idle, None);
        }
    }

    fn phase(&mut self, phase: Phase, detail: Option<&str>) {
        self.status.phase = phase;
        self.status.detail = detail.map(str::to_owned);
    }

    // Keep the last known good slot in the journal until probation completes.
    // Once the trial is responding, clients should report the running version.
    fn public_status(&self) -> Status {
        if !release::configured() {
            return Status {
                current: self.status.current.clone(),
                hour: self.status.hour,
                phase: Phase::Unsupported,
                detail: Some("Node updates require a Pepper image with a release key.".into()),
                ..Default::default()
            };
        }
        let mut status = self.status.clone();
        if status.phase == Phase::Restarting
            && status.detail.is_some()
            && let Some(target) = &self.trial
        {
            status.current = target.clone();
            status.phase = Phase::Checking;
            status.available = None;
        }
        status
    }

    fn store(&self, root: &Path) -> Result<()> {
        write_json(&root.join("journal.json"), self)?;
        write_json(&root.join("status.json"), &self.public_status())
    }

    fn command(&self, config: &Config, args: &[String]) -> Result<Command> {
        let mut cmd = if let Some(index) = self.active {
            let dir = slot(&config.root, index);
            release::verify(&dir, &self.status.current)?;
            let mut cmd = Command::new(dir.join("pepper-node"));
            if args.first().is_some_and(|a| a == "serve") && option(args, "--setup-root").is_none()
            {
                cmd.arg("serve")
                    .arg("--setup-root")
                    .arg(dir.join("setup"))
                    .args(&args[1..]);
            } else {
                cmd.args(args);
            }
            cmd
        } else {
            let mut cmd = Command::new(BINARY);
            cmd.args(args);
            cmd
        };
        if let Some(owner) = &self.owner {
            cmd.env("PEPPER_EXPECTED_NODE_ID", owner);
        }
        cmd.env("PEPPER_UPDATE_STATUS", config.root.join("status.json"))
            .env("PEPPER_UPDATE_SOCKET", config.root.join("control.sock"));
        Ok(cmd)
    }
}

fn option<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().enumerate().find_map(|(i, a)| {
        if a == name {
            args.get(i + 1).map(String::as_str)
        } else {
            a.strip_prefix(name)?.strip_prefix('=')
        }
    })
}

struct Config {
    args: Vec<String>,
    root: PathBuf,
    url: String,
    client: reqwest::Client,
}

#[derive(Deserialize)]
struct Health {
    ok: bool,
    version: String,
    id: String,
    #[serde(default)]
    busy: bool,
}

impl Config {
    async fn health(&self, state: &Journal) -> Result<Health> {
        let h: Health = self
            .client
            .get(&self.url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        ensure!(
            h.ok && h.version == state.status.current && !h.id.is_empty(),
            "wrong node version or unavailable"
        );
        ensure!(
            state.owner.as_ref().is_none_or(|id| id == &h.id),
            "wrong archive identity"
        );
        Ok(h)
    }
    fn spawn(&self, state: &Journal) -> Result<Child> {
        let cmd = state.command(self, &self.args)?;
        Ok(tokio::process::Command::from(cmd)
            .kill_on_drop(true)
            .spawn()?)
    }
    async fn ready(&self, state: &mut Journal, child: &mut Child) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(300);
        loop {
            ensure!(child.try_wait()?.is_none(), "node exited before readiness");
            ensure!(Instant::now() < deadline, "node readiness timed out");
            if let Ok(h) = self.health(state).await {
                state.owner = Some(h.id);
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_activation_keeps_current_data_and_quarantines_target() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join(".pepper-updates");
        fs::create_dir(&root)?;
        let mut state = Journal::load(&root)?;
        state.status.current = "100.0.1".into();
        state.active = Some(true);
        state.status.automatic = true;
        state.status.hour = 23;
        state.trial = Some("100.0.2".into());
        state.owner = Some("previous-identity".into());
        state.phase(Phase::Restarting, None);
        state.store(&root)?;
        let db = tmp.path().join("node.sqlite");
        fs::write(&db, "message accepted during trial")?;
        let mut boot = Journal::load(&root)?;
        boot.recover();
        boot.store(&root)?;
        let next = Journal::load(&root)?;
        assert_eq!(next.status.current, "100.0.1");
        assert_eq!(next.active, Some(true));
        assert_eq!(next.quarantine.as_deref(), Some("100.0.2"));
        assert_eq!(next.status.phase, Phase::RolledBack);
        assert!(next.status.automatic);
        assert_eq!(next.owner.as_deref(), Some("previous-identity"));
        let public = fs::read_to_string(root.join("status.json"))?;
        assert!(!public.contains("previous-identity"));
        assert_eq!(fs::read_to_string(db)?, "message accepted during trial");
        Ok(())
    }

    #[test]
    fn committed_generation_survives_container_restart() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let mut state = Journal::load(root)?;
        assert!(!state.status.automatic);
        for (v, index) in [("100.0.1", true), ("100.0.2", false)] {
            state.trial = Some(v.into());
            state = state.candidate();
            state.phase(Phase::Updated, None);
            state.store(root)?;
            state = Journal::load(root)?;
            state.recover();
            assert_eq!(state.status.current, v);
            assert_eq!(state.active, Some(index));
            assert_eq!(state.quarantine, None);
        }
        fs::write(root.join("journal.json"), "{")?;
        assert!(Journal::load(root).is_err());
        Ok(())
    }

    #[test]
    fn quiet_window_wraps_midnight() {
        assert!(!in_window(23, 23 * 3600 - 1));
        assert!(in_window(23, 23 * 3600));
        assert!(in_window(23, 24 * 3600 + 3599));
        assert!(!in_window(23, 25 * 3600));
    }

    #[test]
    fn discovery_checks_early_without_moving_the_install_window() -> Result<()> {
        let mut d = Discovery::new("0.73.0")?;
        let t = Instant::now();
        let midnight = 2 * 86400;
        let mut status = Status::default();
        assert!(d.due(&status, t, midnight - 3600));
        d.checked(&release::Offer::Current, t, midnight - 3600)?;
        assert!(!d.due(&status, t, midnight - 300));
        status.automatic = true;
        assert!(!d.due(&status, t, midnight - 301));
        assert!(d.due(&status, t, midnight - 300));
        assert!(!in_window(status.hour, midnight - 300));
        assert!(d.due(&status, t, midnight + 60));
        d.checked(&release::Offer::Install("0.74.0".into()), t, midnight - 300)?;
        assert!(!d.due(&status, t, midnight + 60));
        assert!(!d.prompted([0, 74, 0]));
        assert!(d.prompted([0, 75, 0]));
        assert!(d.due(
            &status,
            t + Duration::from_secs(7 * 3600),
            midnight + 7 * 3600
        ));
        Ok(())
    }

    #[test]
    fn failed_staging_or_check_retries_soon_then_backs_off() -> Result<()> {
        let mut d = Discovery::new("0.73.0")?;
        let mut t = Instant::now();
        let status = Status {
            automatic: true,
            ..Default::default()
        };
        let utc = 86400;
        let offer = release::Offer::Install("0.74.0".into());
        d.checked(&offer, t, utc)?;
        for seconds in [60, 120, 240, 480, 900, 900] {
            d.failed(t);
            assert!(!d.prompted([0, 75, 0]));
            t += Duration::from_secs(seconds);
            assert!(!d.due(&status, t - Duration::from_secs(1), utc));
            assert!(d.due(&status, t, utc));
        }
        d.checked(&offer, t, utc)?;
        assert!(d.prompted([0, 75, 0]));
        assert!(!d.due(&status, t, utc));
        Ok(())
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    let _ = iroh_relay::tls::default_provider()
        .as_ref()
        .clone()
        .install_default();
    let args: Vec<String> = env::args().skip(1).collect();
    let data = Path::new(option(&args, "--data").unwrap_or("/data"));
    let root = data.join(".pepper-updates");
    let bind: SocketAddr = option(&args, "--bind")
        .unwrap_or("127.0.0.1:8781")
        .parse()?;
    let config = Config {
        root,
        url: format!("http://{bind}/healthz"),
        client: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(1))
            .build()?,
        args,
    };
    if config.args.first().is_none_or(|a| a != "serve")
        || config.args.iter().any(|a| a == "--help" || a == "-h")
    {
        let mut state = Journal::load(&config.root)?;
        if state.trial.is_some() {
            state = state.candidate();
        }
        return Err(state.command(&config, &config.args)?.exec().into());
    }
    ensure!(bind.ip().is_loopback(), "device API must bind to loopback");
    let root = &config.root;
    if !root.try_exists()? {
        DirBuilder::new().mode(0o700).recursive(true).create(root)?;
    }
    ensure!(
        root.symlink_metadata()?.is_dir()
            && root.symlink_metadata()?.permissions().mode() & 0o077 == 0,
        "invalid update directory"
    );
    let lock = File::options()
        .create(true)
        .append(true)
        .open(root.join("launcher.lock"))?;
    lock.try_lock().context("another launcher is active")?;
    let mut state = Journal::load(root)?;
    state.recover();
    state.store(root)?;
    let path = root.join("control.sock");
    let _ = fs::remove_file(&path);
    let socket = UnixListener::bind(&path)?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut terminate = signal(SignalKind::terminate())?;
    let mut child = config.spawn(&state)?;
    let result = tokio::select! {
        _=interrupt.recv()=>Ok(()),
        _=terminate.recv()=>Ok(()),
        result=supervise(&config,&mut state,&mut child,socket)=>result,
    };
    stop(&mut child).await?;
    let _ = fs::remove_file(path);
    result
}

// Never start a second writer before collecting the first child's exit.
async fn stop(child: &mut Child) -> Result<()> {
    if let Some(pid) = child.id() {
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        // SAFETY: owned unreaped child, positive PID and Unix SIGINT.
        unsafe {
            kill(i32::try_from(pid)?, 2);
        }
        if timeout(Duration::from_secs(8), child.wait()).await.is_err() {
            child.kill().await?;
        }
    }
    child.wait().await?;
    Ok(())
}

type Call = (Request, oneshot::Sender<Status>);

async fn listen(socket: UnixListener, tx: mpsc::Sender<Call>) -> Result<()> {
    loop {
        let (mut conn, _) = socket.accept().await?;
        let tx = tx.clone();
        tokio::spawn(async move {
            let _ = timeout(Duration::from_secs(5), async {
                let mut line = Vec::new();
                BufReader::new((&mut conn).take(8192))
                    .read_until(b'\n', &mut line)
                    .await?;
                ensure!(line.last() == Some(&b'\n'), "invalid command");
                let req = serde_json::from_slice(&line)?;
                let (reply, rx) = oneshot::channel();
                tx.send((req, reply))
                    .await
                    .map_err(|_| anyhow::anyhow!("stopped"))?;
                let mut result = serde_json::to_vec(&rx.await?)?;
                result.push(b'\n');
                conn.write_all(&result).await?;
                Ok::<_, anyhow::Error>(())
            })
            .await;
        });
    }
}

enum Completion {
    Checked(Result<release::Offer>),
    Staged(Result<()>, bool),
}

fn in_window(hour: u8, now: u64) -> bool {
    let utc = ((now / 3600) % 24) as u8;
    utc == hour || utc == (hour + 1) % 24
}

fn utc_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn automatic_due(state: &Journal) -> bool {
    state.status.automatic && in_window(state.status.hour, utc_seconds())
}

struct Discovery {
    next_check: Instant,
    last_check: u64,
    failures: u32,
    verified: [u32; 3],
}

impl Discovery {
    fn new(current: &str) -> Result<Self> {
        Ok(Self {
            next_check: Instant::now(),
            last_check: 0,
            failures: 0,
            verified: version(current)?,
        })
    }

    fn due(&self, status: &Status, now: Instant, utc: u64) -> bool {
        if now >= self.next_check {
            return true;
        }
        // Check directly five minutes before the window, or catch up once
        // inside it after sleep or a schedule change. Never install early.
        const LEAD: u64 = 5 * 60;
        let elapsed = (utc + 86400 + LEAD - u64::from(status.hour) * 3600) % 86400;
        status.automatic
            && self.failures == 0
            && elapsed < 2 * 3600 + LEAD
            && self.last_check < utc.saturating_sub(elapsed)
    }

    fn prompted(&self, hint: [u32; 3]) -> bool {
        self.failures == 0 && hint > self.verified
    }

    fn checked(&mut self, offer: &release::Offer, now: Instant, utc: u64) -> Result<()> {
        if let release::Offer::Install(target) | release::Offer::ImageRequired(target) = offer {
            // Includes quarantined and unsupported targets. The same hint
            // must not repeatedly wake clients or overwrite rollback status.
            self.verified = version(target)?;
        }
        self.failures = 0;
        self.last_check = utc;
        let jitter = u64::from(Uuid::new_v4().as_bytes()[0]);
        self.next_check = now + Duration::from_secs(6 * 3600 + jitter);
        Ok(())
    }

    fn failed(&mut self, now: Instant) {
        let delay = (60 << self.failures).min(900);
        self.failures = (self.failures + 1).min(4);
        self.next_check = now + Duration::from_secs(delay);
    }
}

async fn next_hint() -> Result<[u32; 3]> {
    let jitter = u64::from(Uuid::new_v4().as_bytes()[0]) % 60;
    tokio::time::sleep(Duration::from_secs(120 + jitter)).await;
    release::hint().await
}

impl Journal {
    fn candidate(&self) -> Self {
        let mut next = self.clone();
        next.active = Some(self.active != Some(true));
        next.status.current = next.trial.take().unwrap();
        next.status.available = None;
        next
    }
    fn request(
        &mut self,
        config: &Config,
        request: Request,
        done: &mpsc::Sender<Completion>,
        automatic: bool,
    ) -> Result<Option<Status>> {
        if !release::configured() {
            return Ok(Some(self.public_status()));
        }
        let busy = matches!(
            self.status.phase,
            Phase::Checking | Phase::Preparing | Phase::Restarting
        );
        let current = self.status.current.clone();
        let root = config.root.clone();
        let tx = done.clone();
        match request {
            Request::Status {} => {}
            Request::Configure { automatic, hour }
                if hour < 24
                    && !matches!(self.status.phase, Phase::Preparing | Phase::Restarting) =>
            {
                self.status.automatic = automatic;
                self.status.hour = hour;
                self.store(&root)?;
            }
            Request::Check {} if !busy => {
                self.phase(Phase::Checking, None);
                self.store(&root)?;
                tokio::spawn(async move {
                    let result = release::check(&root, &current).await;
                    let _ = tx.send(Completion::Checked(result)).await;
                });
            }
            Request::Check {} => {}
            Request::Install { request_id, .. } if self.status.request_id == Some(request_id) => {}
            Request::Install {
                version: target,
                request_id,
            } if !busy
                && self.status.available.as_deref() == Some(target.as_str())
                && self.quarantine.as_ref() != Some(&target)
                && version(&target)? > version(&current)? =>
            {
                self.phase(Phase::Preparing, None);
                self.status.request_id = Some(request_id);
                self.store(&root)?;
                let dest = slot(&root, self.active != Some(true));
                tokio::spawn(async move {
                    let result = stage(&root, &current, &target, &dest).await;
                    let _ = tx.send(Completion::Staged(result, automatic)).await;
                });
            }
            Request::Install { version, .. }
                if busy && self.status.available.as_ref() == Some(&version) => {}
            _ => return Ok(None),
        }
        Ok(Some(self.public_status()))
    }
}

async fn stage(root: &Path, current: &str, target: &str, dest: &Path) -> Result<()> {
    if dest.try_exists()? {
        fs::remove_dir_all(dest)?;
    }
    // Allow the maximum signed bundle plus a margin for live SQLite writes.
    // Debian's coreutils is part of the image. Never depend on host tools.
    let disk = tokio::process::Command::new("df")
        .env("LC_ALL", "C")
        .arg("-Pk")
        .arg(root)
        .output()
        .await?;
    let available = std::str::from_utf8(&disk.stdout)?
        .lines()
        .nth(1)
        .and_then(|line| line.split_whitespace().nth(3))
        .context("cannot read free space")?
        .parse::<u64>()?;
    ensure!(
        disk.status.success() && available >= 256 * 1024,
        "update requires 256 MiB of free space"
    );
    release::download(root, current, target, dest).await?;
    release::verify(dest, target)?;
    // Probe the actual runtime (ABI, permissions, noexec) before downtime.
    let probe = tokio::process::Command::new(dest.join("pepper-node"))
        .arg("--version")
        .kill_on_drop(true)
        .output();
    let output = timeout(Duration::from_secs(10), probe).await??;
    ensure!(
        output.status.success()
            && String::from_utf8(output.stdout)?.trim() == format!("pepper-node {target}"),
        "bundle runtime mismatch"
    );
    File::open(dest)?.sync_all()?;
    File::open(root)?.sync_all()?;
    Ok(())
}

async fn rollback(config: &Config, state: &mut Journal, child: &mut Child) -> Result<()> {
    stop(child).await?;
    // Keep the pending journal until the previous build has proved healthy.
    // After a power loss startup will still prefer this old, compatible image.
    state.recover();
    *child = config.spawn(state)?;
    config.ready(state, child).await?;
    state.store(&config.root)
}

async fn supervise(
    config: &Config,
    state: &mut Journal,
    child: &mut Child,
    socket: UnixListener,
) -> Result<()> {
    config.ready(state, child).await?;
    state.store(&config.root)?;
    let (tx, mut commands) = mpsc::channel(16);
    let mut server = tokio::spawn(listen(socket, tx));
    let (done, mut completions) = mpsc::channel(1);
    let mut schedule = tokio::time::interval(Duration::from_secs(60));
    schedule.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut discovery = Discovery::new(&state.status.current)?;
    let hint = next_hint();
    tokio::pin!(hint);
    let mut next_auto = Instant::now();
    let mut probe = tokio::time::interval(Duration::from_secs(2));
    let mut started = Instant::now();
    let mut healthy_since = None;
    let mut failed = 0;
    loop {
        let can_check = release::configured()
            && !matches!(
                state.status.phase,
                Phase::Checking | Phase::Preparing | Phase::Restarting
            );
        tokio::select! {
            result=&mut server=>return result?,
            result=child.wait()=>{
                let exit=result?;
                if state.trial.is_some(){
                    eprintln!("Updated node exited during validation ({exit}), reverting");
                    rollback(config,state,child).await?;
                }else{
                    bail!("node exited unexpectedly: {exit}");
                }
            }
            Some((request,reply))=commands.recv()=>{
                if let Some(status)=state.request(config,request,&done,false)?{
                    let _=reply.send(status);
                }
            }
            result=&mut hint, if can_check=>{
                hint.set(next_hint());
                if result.is_ok_and(|v| discovery.prompted(v)) {
                    state.request(config,Request::Check{},&done,false)?;
                }
            }
            _=schedule.tick(), if can_check=>{
                if discovery.due(&state.status,Instant::now(),utc_seconds()) {
                    state.request(config,Request::Check{},&done,false)?;
                }else if let Some(version)=state.status.available.clone()
                    && automatic_due(state) && Instant::now()>=next_auto
                    && config.health(state).await.is_ok_and(|h|!h.busy) {
                    next_auto=Instant::now()+Duration::from_secs(600);
                    state.request(config,Request::Install{version,request_id:Uuid::new_v4()},&done,true)?;
                }
            }
            Some(event)=completions.recv()=>match event {
                Completion::Checked(result)=>{
                    match &result {
                        Ok(offer)=>discovery.checked(offer, Instant::now(), utc_seconds())?,
                        Err(_)=>discovery.failed(Instant::now()),
                    }
                    state.status.available=None;
                    match result {
                        Ok(release::Offer::Install(target)) if state.quarantine.as_ref()==Some(&target)=>{
                            state.phase(Phase::RolledBack,Some("This release failed validation. Waiting for a newer update."));
                        }
                        Ok(release::Offer::ImageRequired(_))=>{
                            state.phase(Phase::Unsupported,Some("Update the container image to continue. Keep your existing data volume."));
                        }
                        Ok(release::Offer::Current)=>state.phase(Phase::Idle,None),
                        Ok(release::Offer::Install(available))=>{
                            state.status.available=Some(available);
                            state.phase(Phase::Idle,None);
                        }
                        Err(e)=>{
                            eprintln!("Checking for updates failed: {e}");
                            state.phase(Phase::Failed,Some("Couldn’t check for updates. Try again later."));
                        }
                    }
                    state.store(&config.root)?;
                },
                Completion::Staged(result,automatic)=>{
                    if let Err(e)=result{
                        eprintln!("Preparing update failed: {e}");
                        discovery.failed(Instant::now());
                        state.phase(Phase::Failed,Some("Couldn’t prepare the update. Your version hasn’t changed."));
                        state.status.available=None;
                        state.store(&config.root)?;
                        continue;
                    }
                    if automatic && (!automatic_due(state)||!config.health(state).await.is_ok_and(|h| !h.busy)){
                        state.phase(Phase::Idle,None);
                        state.store(&config.root)?;
                        continue;
                    }
                    // Record intent before any child switch. Every approved target
                    // must be rollback-compatible even after serving new writes.
                    state.phase(Phase::Restarting,None);
                    state.trial=state.status.available.clone();
                    state.store(&config.root)?;
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    stop(child).await?;
                    match config.spawn(&state.candidate()){
                        Ok(candidate)=>{
                            *child=candidate;
                            started=Instant::now();
                            healthy_since=None;
                            failed=0;
                            probe.reset();
                        }
                        Err(e)=>{
                            eprintln!("Updated node could not start: {e}");
                            rollback(config,state,child).await?;
                        }
                    }
                },
            },
            _=probe.tick(),if state.trial.is_some()=>{
                let candidate=state.candidate();
                if config.health(&candidate).await.is_ok(){
                    failed=0;
                    if healthy_since.is_none(){
                        state.status.detail=Some("Connected. Checking the new version…".into());
                        state.store(&config.root)?;
                    }
                    if healthy_since.get_or_insert_with(Instant::now).elapsed()>=Duration::from_secs(60){
                        *state=candidate;
                        state.phase(Phase::Updated,None);
                        state.store(&config.root)?;
                        continue;
                    }
                }else{
                    if healthy_since.is_some(){failed+=1;}
                    if failed>=3{rollback(config,state,child).await?;continue}
                }
                if started.elapsed()>=Duration::from_secs(180){
                    eprintln!("Updated node readiness timeout, reverting");
                    rollback(config,state,child).await?;
                }
            }
        }
    }
}
