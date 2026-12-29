//! Consent-bound one-shot observation. Only the paired device channel
//! can arm or read a slot. The media socket sends no application bytes.
use super::*;
use iroh::endpoint::Connection;
use pepper_relays::voice::observation::{PROTOCOL, Permit};
use std::net::SocketAddr;
use tokio::{
    sync::{Semaphore, SemaphorePermit},
    time::{Instant, timeout_at},
};

const WINDOW: Duration = Duration::from_secs(5);
static PERMITS: Semaphore = Semaphore::const_new(64);
static HANDSHAKES: Semaphore = Semaphore::const_new(128);

#[derive(Default)]
pub(super) struct Slot {
    // Retain the high-water mark after consuming a report, never its IP.
    last: Option<(i64, EndpointId, Instant)>,
    grant: Option<Grant>,
}

struct Grant {
    issued: Instant,
    deadline: Instant,
    permit: Permit,
    connection: Option<Connection>,
    _slot: SemaphorePermit<'static>,
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.disarm();
    }
}

impl Slot {
    fn disarm(&mut self) {
        if let Some(conn) = self.grant.take().and_then(|g| g.connection) {
            conn.close(0u32.into(), b"");
        }
    }

    pub(super) fn published(&mut self, generation: i64) {
        if self.last.is_some_and(|(g, _, _)| generation >= g) {
            self.disarm();
        }
    }

    pub(super) fn expire(&mut self) {
        if self
            .grant
            .as_ref()
            .is_some_and(|g| Instant::now() >= g.deadline)
        {
            self.disarm();
        }
    }

    fn matches(&self, endpoint: EndpointId) -> bool {
        self.last.is_some_and(|(_, key, _)| key == endpoint)
    }

    fn report(&mut self, generation: i64, endpoint: EndpointId) -> Result<Option<SocketAddr>> {
        ensure!(
            self.last
                .is_some_and(|(g, key, _)| g == generation && key == endpoint),
            Denied::CallUnavailable
        );
        let grant = self.grant.as_ref().ok_or(Denied::CallUnavailable)?;
        ensure!(Instant::now() < grant.deadline, Denied::CallUnavailable);
        if grant.connection.is_none() {
            return Ok(None);
        }
        let grant = self.grant.take().ok_or(Denied::CallUnavailable)?;
        let conn = grant.connection.ok_or(Denied::CallUnavailable)?;
        let report = grant
            .permit
            .observe(&conn)
            .map_err(|_| Denied::CallUnavailable)?;
        let addr = report
            .ip_addrs()
            .next()
            .copied()
            .ok_or(Denied::CallUnavailable)?;
        Ok(Some(addr))
    }
}

// Mirrors the bounded candidate list accepted by VoiceEndpoint. Loopback
// exists solely in tests with explicitly loopback-bound owner endpoints.
fn usable(a: &SocketAddr) -> bool {
    let ip = a.ip();
    a.port() != 0
        && (cfg!(test) || !ip.is_loopback())
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && match a {
            SocketAddr::V4(v) => !v.ip().is_broadcast() && !v.ip().is_link_local(),
            SocketAddr::V6(v) => {
                v.ip().to_ipv4().is_none() && !v.ip().is_unicast_link_local() && v.scope_id() == 0
            }
        }
}

impl Hub {
    pub(super) fn observation(
        &mut self,
        home: &Shared,
        me: EndpointId,
        device: Device,
        request: Request,
        time: i64,
    ) -> Result<Value> {
        let owner = home.observer.as_ref().ok_or(Denied::CallUnavailable)?;
        ensure!(
            owner.id() == me && !owner.is_closed(),
            Denied::CallUnavailable
        );
        let (id, generation, endpoint) = match request {
            Request::Observe {
                id,
                generation,
                endpoint,
            }
            | Request::Observation {
                id,
                generation,
                endpoint,
            } => (id, generation, endpoint),
            _ => unreachable!(),
        };
        ensure!((1..=MAX_SEQ).contains(&generation), Denied::Invalid);
        let i = self.position(me).ok_or(Denied::CallUnavailable)?;
        let call = &self.live[i];
        let side = call.side(me);
        ensure!(
            call.id == id && call.answered.is_some() && call.devices[side] == Some(device),
            Denied::CallUnavailable
        );
        if matches!(request, Request::Observation { .. }) {
            // Serialize one-shot consumption with owner token revocation.
            let address = self.members[&me].with(|s| {
                ensure!(Store::authorized_digest(&s.db, &device)?, Denied::Auth);
                self.live[i].observations[side].report(generation, endpoint)
            })?;
            return Ok(json!({"version":1,"owner":me,"endpoint":endpoint,"address":address}));
        }
        let issued = Instant::now();
        ensure!(
            !call.parties.contains(&endpoint)
                && call.signals[side]
                    .as_ref()
                    .is_none_or(|(g, _)| generation > *g)
                && call.observations[side].last.is_none_or(
                    |(g, _, when)| generation > g && issued.duration_since(when) >= WINDOW
                )
                && !self
                    .live
                    .iter()
                    .any(|c| c.observations.iter().any(|s| s.matches(endpoint))),
            Denied::CallUnavailable
        );
        let until = self.members[&me]
            .leases
            .get(&device)
            .map(|lease| lease.until)
            .ok_or(Denied::CallUnavailable)?;
        ensure!(until > time, Denied::CallUnavailable);
        let ttl = WINDOW.min(Duration::from_millis((until - time) as u64));
        let deadline = issued + ttl;
        let addresses: Vec<_> = owner
            .addr()
            .ip_addrs()
            .filter(|a| usable(a))
            .take(8)
            .copied()
            .collect();
        ensure!(!addresses.is_empty(), Denied::CallUnavailable);
        let permit = PERMITS.try_acquire().map_err(|_| Denied::Capacity)?;
        self.live[i].observations[side] = Slot {
            last: Some((generation, endpoint, issued)),
            grant: Some(Grant {
                issued,
                deadline,
                permit: Permit::new(endpoint, deadline),
                connection: None,
                _slot: permit,
            }),
        };
        Ok(json!({"version":1,"owner":me,"addresses":addresses,"ttlMs":ttl.as_millis() as u64}))
    }
}

pub(crate) async fn accept(
    home: Shared,
    me: EndpointId,
    conn: Connection,
    received: Instant,
) -> Result<()> {
    let _slot = HANDSHAKES.try_acquire().map_err(|_| Denied::Capacity)?;
    let key = conn.remote_id();
    ensure!(
        conn.alpn() == PROTOCOL && conn.paths().iter().all(|p| p.is_ip()),
        Denied::CallUnavailable
    );
    let hold = conn.clone();
    let deadline = home
        .with_calls(move |hub| {
            // Discard unrequested handshakes before accessing a database.
            let i = hub.position(me).ok_or(Denied::CallUnavailable)?;
            let call = &hub.live[i];
            let side = call.side(me);
            ensure!(
                call.observations[side].matches(key)
                    && call.observations[side]
                        .grant
                        .as_ref()
                        .is_some_and(|g| received >= g.issued
                            && Instant::now() < g.deadline
                            && g.connection.is_none()),
                Denied::CallUnavailable
            );
            hub.expire_at(i, now())?;
            let i = hub.position(me).ok_or(Denied::CallUnavailable)?;
            let grant = hub.live[i].observations[side]
                .grant
                .as_mut()
                .ok_or(Denied::CallUnavailable)?;
            ensure!(Instant::now() < grant.deadline, Denied::CallUnavailable);
            grant.connection = Some(conn);
            Ok(grant.deadline)
        })
        .await?;
    // A report travels back over the authenticated owner channel. Its client
    // must still be able to validate the live handshake at that point.
    if timeout_at(deadline, hold.closed()).await.is_err() {
        hold.close(0u32.into(), b"");
    }
    Ok(())
}

#[cfg(test)]
#[path = "call_observer_tests.rs"]
mod tests;
