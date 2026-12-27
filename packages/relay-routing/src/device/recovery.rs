//! Iroh 1.7 retries hole-punching on its own. network_change() asks its
//! network monitor to rescan, but unchanged interfaces need not trigger a
//! new traversal round. A fresh UDP binding also clears stale NAT state.
use super::*;
use iroh::endpoint::WeakConnectionHandle;
use std::sync::{Mutex as Lock, Weak};
use tokio::{
    sync::{Notify, watch},
    task::JoinHandle,
    time::sleep,
};

const FIRST: Duration = Duration::from_secs(40);
const MAX_RETRY: Duration = Duration::from_secs(300);
const PROBE_LIMIT: Duration = Duration::from_secs(12);
// The server gives a new connection 30s to open its first stream.
const READY_LIMIT: Duration = Duration::from_secs(12);
const IDLE: Duration = Duration::from_secs(30);

pub(super) struct Network {
    // Control and media share a budget. The long poll has its own endpoint.
    last_probe: Lock<Option<Instant>>,
    changed: watch::Sender<Option<Instant>>,
    primary: Lock<Weak<Lock<State>>>,
}

impl Default for Network {
    fn default() -> Self {
        Self {
            last_probe: Lock::default(),
            changed: watch::channel(None).0,
            primary: Lock::default(),
        }
    }
}

fn claim(last: &mut Option<Instant>, now: Instant, gap: Duration) -> bool {
    if last.is_some_and(|then| now.duration_since(then) < gap) {
        return false;
    }
    *last = Some(now);
    true
}

impl Network {
    pub(super) async fn refresh(&self, endpoint: &Mutex<Option<Endpoint>>) {
        if self
            .changed
            .send_if_modified(|last| claim(last, Instant::now(), Duration::from_secs(2)))
        {
            let local = endpoint.lock().await.clone();
            if let Some(local) = local {
                local.network_change().await;
            }
        }
    }
}

struct State {
    conn: WeakConnectionHandle,
    local: EndpointId,
    since: Option<Instant>,
    last_request: Instant,
    demand: Arc<Notify>,
    ready: Option<(Instant, Endpoint, Connection)>,
}

// A bridge query must not wait for a request lock or keep a retired session alive.
impl Network {
    pub(super) fn upgraded(&self, local: EndpointId, peer: EndpointId) -> bool {
        self.primary.lock().unwrap().upgrade().is_some_and(|state| {
            let state = state.lock().unwrap();
            state.local == local
                && state
                    .conn
                    .upgrade()
                    .is_some_and(|conn| conn.remote_id() == peer && direct(&conn))
        })
    }

    pub(super) fn age(&self, peer: EndpointId) -> Option<Duration> {
        let state = self.primary.lock().unwrap().upgrade()?;
        let state = state.lock().unwrap();
        let since = state.since?;
        let conn = state.conn.upgrade()?;
        (conn.remote_id() == peer && relayed(&conn)).then(|| since.elapsed())
    }
}

fn relayed(conn: &Connection) -> bool {
    conn.close_reason().is_none() && conn.paths().iter().any(|p| p.is_selected() && p.is_relay())
}

fn direct(conn: &Connection) -> bool {
    conn.close_reason().is_none() && conn.paths().iter().any(|p| p.is_selected() && p.is_ip())
}

pub(super) struct Monitor {
    state: Arc<Lock<State>>,
    task: JoinHandle<()>,
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Monitor {
    pub(super) fn start(client: &Client, local: &Endpoint, conn: &Connection) -> Option<Self> {
        if client.scanning {
            return None;
        }
        let state = Arc::new(Lock::new(State {
            conn: conn.weak_handle(),
            local: local.id(),
            since: None,
            last_request: Instant::now(),
            demand: Arc::default(),
            ready: None,
        }));
        if !client.media {
            *client.network.primary.lock().unwrap() = Arc::downgrade(&state);
        }
        let probe = Probe {
            state: state.clone(),
            local: local.clone(),
            conn: conn.clone(),
            network: client.network.clone(),
            relays: client.relays.clone(),
            protocol: client.protocol,
            media: client.media,
        };
        let changes = client.network.changed.subscribe();
        Some(Self {
            state,
            task: tokio::spawn(probe.run(changes)),
        })
    }

    // Called only between streams. Never replay a request, even if a
    // candidate became ready halfway through a write.
    pub(super) fn take_direct(&self, old: &Connection) -> Option<(Endpoint, Connection)> {
        let mut state = self.state.lock().unwrap();
        if state.last_request.elapsed() >= IDLE {
            state.demand.notify_one();
        }
        state.last_request = Instant::now();
        let (at, local, conn) = state.ready.take()?;
        (at.elapsed() < READY_LIMIT && relayed(old) && direct(&conn)).then_some((local, conn))
    }
}

struct Probe {
    state: Arc<Lock<State>>,
    local: Endpoint,
    conn: Connection,
    network: Arc<Network>,
    relays: Relays,
    protocol: &'static [u8],
    media: bool,
}

fn next_delay(delay: Duration) -> Duration {
    (delay * 2).min(MAX_RETRY)
}

#[test]
fn repeated_network_hints_share_a_budget_and_relay_retries_back_off() {
    let now = Instant::now();
    let mut last = None;
    assert!(claim(&mut last, now, FIRST));
    for s in 0..40 {
        assert!(!claim(&mut last, now + Duration::from_secs(s), FIRST));
    }
    // A burst cannot postpone the next eligible attempt indefinitely.
    assert!(claim(&mut last, now + Duration::from_secs(40), FIRST));
    let mut delay = FIRST;
    for expected in [40, 80, 160, 300, 300] {
        assert_eq!(delay.as_secs(), expected);
        delay = next_delay(delay);
    }
}

impl Probe {
    async fn run(self, mut changes: watch::Receiver<Option<Instant>>) {
        let mut paths = self.conn.paths_stream();
        while paths
            .wait_any(|p| p.is_selected() && p.is_relay())
            .await
            .is_some()
        {
            self.state.lock().unwrap().since = Some(Instant::now());
            tokio::select! {
                biased;
                _ = paths.wait_none(|p| p.is_selected() && p.is_relay()) => {},
                _ = self.retry(&mut changes) => break,
            }
            changes.mark_unchanged();
            let mut state = self.state.lock().unwrap();
            state.since = None;
            state.ready = None;
        }
    }

    async fn retry(&self, changes: &mut watch::Receiver<Option<Instant>>) {
        let mut delay = FIRST;
        loop {
            // No timer at all on a direct connection. A wake or network
            // change shortens a long backoff without creating a dial storm.
            tokio::select! {
                _ = sleep(delay) => {},
                _ = changes.changed() => delay = FIRST,
            }
            // The server closes idle sessions after 30 seconds. Also suppress
            // speculative work if a sleeping or signed-out client hasn't seen
            // the close, and let the control lane own shared recovery.
            let idle = {
                let state = self.state.lock().unwrap();
                (state.last_request.elapsed() >= IDLE).then(|| state.demand.clone())
            };
            if let Some(demand) = idle {
                demand.notified().await;
                continue;
            }
            if (self.media && self.network.age(self.conn.remote_id()).is_some())
                || !claim(
                    &mut self.network.last_probe.lock().unwrap(),
                    Instant::now(),
                    FIRST,
                )
            {
                delay = FIRST;
                continue;
            }
            delay = next_delay(delay);
            if let Ok(Some((local, conn))) = timeout(PROBE_LIMIT, self.candidate()).await {
                self.state.lock().unwrap().ready = Some((Instant::now(), local, conn));
                sleep(READY_LIMIT).await;
                self.state.lock().unwrap().ready = None;
            }
        }
    }

    async fn candidate(&self) -> Option<(Endpoint, Connection)> {
        self.local.network_change().await;
        let peer = self.conn.remote_id();
        let local = crate::endpoint_builder()
            .relay_mode(iroh::RelayMode::custom(self.relays.urls().iter().cloned()))
            .transport_config(transport(self.protocol))
            .bind()
            .await
            .ok()?;
        let conn = local
            .connect(self.relays.address(peer), self.protocol)
            .await
            .ok()?;
        if conn.remote_id() != peer {
            return None;
        }
        conn.paths_stream()
            .wait_any(|p| p.is_selected() && p.is_ip())
            .await?;
        Some((local, conn))
    }
}
