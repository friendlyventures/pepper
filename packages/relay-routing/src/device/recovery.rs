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
    // A weak entry per lane. Never keep an idle slot or a probe alive.
    lanes: Lock<Vec<Weak<Lock<State>>>>,
}

impl Default for Network {
    fn default() -> Self {
        Self {
            last_probe: Lock::default(),
            changed: watch::channel(None).0,
            primary: Lock::default(),
            lanes: Lock::default(),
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
    #[cfg(test)]
    pub(super) fn has_candidate(&self) -> bool {
        self.lanes
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
            .any(|lane| lane.lock().unwrap().ready.is_some())
    }

    pub(super) fn endpoints(&self, current: Option<Endpoint>) -> Vec<Endpoint> {
        let mut active: Vec<_> = current.into_iter().collect();
        for lane in self.lanes.lock().unwrap().iter().filter_map(Weak::upgrade) {
            let state = lane.lock().unwrap();
            if !active.iter().any(|e| e.id() == state.local.id()) {
                active.push(state.local.clone());
            }
        }
        active
    }

    // Subscribe before opening the stream. A hint that predates this read
    // must not shorten its deadline. Allow two RTTs for a healthy migration.
    pub(super) fn handoff_grace(&self, conn: &Connection) -> impl Future<Output = ()> {
        let mut changes = self.changed.subscribe();
        async move {
            let _ = changes.changed().await;
            let rtt = conn
                .paths()
                .iter()
                .find(|p| p.is_selected())
                .map(|p| p.rtt())
                .unwrap_or_default();
            sleep((rtt * 2).max(Duration::from_millis(800))).await;
        }
    }

    pub(super) async fn refresh(&self, endpoint: &Mutex<Option<Endpoint>>) {
        if self
            .changed
            .send_if_modified(|last| claim(last, Instant::now(), Duration::from_secs(2)))
        {
            // Requests can rotate the shared endpoint while a transfer is
            // still pinned to its old socket. Refresh both, once per socket.
            let current = endpoint.lock().await.clone();
            for local in self.endpoints(current) {
                local.network_change().await;
            }
        }
    }
}

struct State {
    conn: WeakConnectionHandle,
    local: Endpoint,
    protocol: &'static [u8],
    since: Option<Instant>,
    idle_since: Option<Instant>,
    demand: Arc<Notify>,
    ready: Option<(Instant, Endpoint, Connection)>,
}

// A bridge query must not wait for a request lock or keep a retired session alive.
impl Network {
    pub(super) fn upgraded(&self, local: EndpointId, peer: EndpointId) -> bool {
        self.lanes
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
            .any(|state| {
                let state = state.lock().unwrap();
                state.local.id() == local
                    && state
                        .conn
                        .upgrade()
                        .is_some_and(|conn| conn.remote_id() == peer && direct(&conn))
            })
    }

    // A verified probe is an unused connection. The next stream to this
    // peer can take it, even if it belongs to another lane. Never share
    // a connection that already has a request in flight.
    pub(super) fn take_direct(
        &self,
        current: EndpointId,
        peer: EndpointId,
        protocol: &[u8],
    ) -> Option<(Endpoint, Connection)> {
        for lane in self.lanes.lock().unwrap().iter().filter_map(Weak::upgrade) {
            let mut state = lane.lock().unwrap();
            if state.local.id() != current
                || state.protocol != protocol
                || !state
                    .ready
                    .as_ref()
                    .is_some_and(|(_, _, conn)| conn.remote_id() == peer)
            {
                continue;
            }
            let (at, local, conn) = state.ready.take()?;
            if at.elapsed() < READY_LIMIT
                && direct(&conn)
                && state.conn.upgrade().is_some_and(|old| relayed(&old))
            {
                return Some((local, conn));
            }
        }
        None
    }

    fn control_recovering(&self, peer: EndpointId) -> bool {
        self.primary.lock().unwrap().upgrade().is_some_and(|state| {
            let state = state.lock().unwrap();
            state.idle_since.is_none_or(|at| at.elapsed() < IDLE)
                && state
                    .conn
                    .upgrade()
                    .is_some_and(|c| c.remote_id() == peer && relayed(&c))
        })
    }

    pub(super) fn node_path(&self, peer: EndpointId) -> Option<NodePath> {
        let state = self.primary.lock().unwrap().upgrade()?;
        let state = state.lock().unwrap();
        let conn = state.conn.upgrade()?;
        if conn.remote_id() != peer || conn.close_reason().is_some() {
            return None;
        }
        let paths = conn.paths();
        let selected = paths.iter().find(|p| p.is_selected())?;
        if selected.is_ip() {
            Some(NodePath::Direct)
        } else if selected.is_relay() {
            Some(NodePath::Relay {
                age: state.since.map(|since| since.elapsed()),
            })
        } else {
            None
        }
    }
}

pub(super) fn relayed(conn: &Connection) -> bool {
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
            local: local.clone(),
            protocol: client.protocol,
            since: None,
            idle_since: None,
            demand: Arc::default(),
            ready: None,
        }));
        {
            let mut lanes = client.network.lanes.lock().unwrap();
            lanes.retain(|lane| lane.strong_count() != 0);
            lanes.push(Arc::downgrade(&state));
        }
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

    pub(super) fn requested(&self) {
        let mut state = self.state.lock().unwrap();
        if state
            .idle_since
            .take()
            .is_some_and(|at| at.elapsed() >= IDLE)
        {
            state.demand.notify_one();
        }
    }

    pub(super) fn completed(&self) {
        self.state.lock().unwrap().idle_since = Some(Instant::now());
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
            let changed = tokio::select! {
                _ = sleep(delay) => false,
                _ = changes.changed() => { delay = FIRST; true },
            };
            // An unfinished stream is active even if its first byte was
            // sent before the idle timeout. Sleep until the next request
            // only when a lane has actually been unused.
            let idle = {
                let state = self.state.lock().unwrap();
                state
                    .idle_since
                    .is_some_and(|at| at.elapsed() >= IDLE)
                    .then(|| state.demand.clone())
            };
            if let Some(demand) = idle {
                demand.notified().await;
                continue;
            }
            if (self.media && self.network.control_recovering(self.conn.remote_id()))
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
            if let Ok(Some((local, conn))) = timeout(PROBE_LIMIT, self.candidate(changed)).await {
                self.state.lock().unwrap().ready = Some((Instant::now(), local, conn));
                sleep(READY_LIMIT).await;
                self.state.lock().unwrap().ready = None;
            }
        }
    }

    async fn candidate(&self, changed: bool) -> Option<(Endpoint, Connection)> {
        if !changed {
            self.local.network_change().await;
        }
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
