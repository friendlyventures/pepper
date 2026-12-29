//! Opt-in single-home route. The home forwards only opaque inner QUIC packets.
//!
//! The controller must verify consent, operator approval, the paired home key
//! and its address, and each accepted device's fresh IDs independently of the
//! forwarding home. Never take a home address or key from the other caller.
//! Bind every grant to a single call and generation. Convert the authenticated
//! grant's remaining lifetime to a local monotonic deadline on all three hosts.
//! Cancel on revocation, network change or suspend. Replace with new IDs on retry.
//! This layer does not issue grants, discover WAN addresses or authorize accounts.
//!
//! 1. Bind one dedicated UDP listener. Advertise its pinned ID and directly
//!    reachable mapped or LAN addresses through trusted provisioning. A chat
//!    endpoint or the mapping of its socket cannot stand in for this socket.
//! 2. After acceptance, exchange fresh Device::ids through the device-authenticated
//!    call negotiation. Send the same pair to the operator for admission.
//! 3. Register the grant, start Slot::run and only then tell both clients to
//!    connect. Each side has ten seconds at most for the complete setup.
//! 4. Stop the slot by sending or dropping its cancellation handle. Close
//!    sessions on both devices and discard expired grants and addresses.
//!
//! Keep the hard expiry fixed. For shorter consent leases use a watchdog
//! per slot. Drop its cancellation sender if either authenticated heartbeat
//! expires. Never admit the same IDs again, even after a slot is gone.
//!
//! For a home behind NAT, each device may have a different valid path to
//! the same listener ID. Advertise a LAN IP with the listener port to a
//! local participant and a verified external IP and mapped UDP port to a
//! remote one. Trust only addresses provisioned by the approved operator.
//! A wildcard bind address is never an advertised candidate. Use a known
//! mapping or a mapping observed on this same socket. This module does not
//! obtain mappings, punch holes, or make an unreachable home reachable.
//! On a mapping change, withdraw stale candidates and negotiate again.
//! If either leg cannot connect directly or fit a 1200-byte datagram,
//! abandon this route. Do not enable Iroh relays to restore it.

use super::{ALPN, MAX_CANDIDATES, MAX_FRAME, Role, SETUP, binding, usable};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, SecretKey, TransportAddr,
    endpoint::{Connection, QuicTransportConfig, presets},
};
use std::{
    io::{ErrorKind, Result},
    net::SocketAddr,
    time::Duration,
};
use tokio::{
    sync::oneshot,
    time::{Instant, sleep, sleep_until, timeout_at},
};

mod listener;
#[cfg(test)]
mod tests;
mod tunnel;
pub use listener::{Grant, HomeListener, Slot, Stop};

const OUTER: &[u8] = b"pepper/voice-home/1";
const INNER_MTU: usize = 1200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceIds {
    /// The identity allowed on one direct leg to the home.
    pub leg: EndpointId,
    /// The identity authenticated end-to-end by the other device.
    pub media: EndpointId,
}

fn validate_ids(home: EndpointId, [a, b]: [DeviceIds; 2]) -> Result<()> {
    let ids = [home, a.leg, a.media, b.leg, b.media];
    if ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id)) {
        return Err(ErrorKind::InvalidInput.into());
    }
    Ok(())
}

fn live(expires: Instant) -> Result<()> {
    if Instant::now() >= expires {
        return Err(ErrorKind::TimedOut.into());
    }
    Ok(())
}

fn config() -> iroh::endpoint::QuicTransportConfigBuilder {
    QuicTransportConfig::builder()
        .max_concurrent_bidi_streams(1u32.into())
        .max_concurrent_uni_streams(0u32.into())
        .stream_receive_window(1024u32.into())
        .datagram_receive_buffer_size(Some(8 * INNER_MTU))
        .datagram_send_buffer_size(8 * INNER_MTU)
}

async fn endpoint(key: SecretKey, socket: Option<SocketAddr>) -> Result<Endpoint> {
    // One fixed home listener. A device can try either IP family independently.
    let builder = match socket {
        Some(addr) => Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr(addr)
            .map_err(|_| ErrorKind::InvalidInput)?,
        None => Endpoint::builder(presets::Minimal),
    };
    let ep = builder
        .secret_key(key)
        .relay_mode(RelayMode::Disabled)
        .alpns(vec![OUTER.to_vec()])
        .transport_config(config().build())
        .bind()
        .await
        .map_err(|_| ErrorKind::AddrNotAvailable)?;
    if let Some(addr) = socket
        && addr.port() != 0
        && !ep.bound_sockets().contains(&addr)
    {
        ep.close().await;
        return Err(ErrorKind::AddrInUse.into());
    }
    Ok(ep)
}

// Close even while a queued or partly authenticated leg is cancelled.
struct Leg(Connection);
impl std::ops::Deref for Leg {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.0
    }
}
impl Drop for Leg {
    fn drop(&mut self) {
        self.0.close(0u32.into(), b"");
    }
}

fn direct(leg: &Connection) -> bool {
    let paths = leg.paths();
    leg.alpn() == OUTER
        && leg.close_reason().is_none()
        && paths.iter().any(|p| p.is_selected())
        && paths.iter().all(|p| p.is_ip())
}

// QUIC Initial must fit in a single outer datagram. Let Iroh probe the
// real MTU rather than assuming that the path can carry larger packets.
async fn ready(leg: &Connection) -> Result<()> {
    while leg.max_datagram_size().unwrap_or(0) < INNER_MTU {
        if leg.close_reason().is_some() || leg.max_datagram_size().is_none() {
            return Err(ErrorKind::Unsupported.into());
        }
        sleep(Duration::from_millis(20)).await;
    }
    if !direct(leg) {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// Both handshake transcripts are scoped to the same call and generation.
// No address, destination or key selector is read from the forwarding payload.
async fn bind_call(conn: &Connection, caller: bool, expected: &[u8; 24]) -> Result<()> {
    let failed = ErrorKind::ConnectionAborted;
    let (mut tx, mut rx) = if caller {
        conn.open_bi().await
    } else {
        conn.accept_bi().await
    }
    .map_err(|_| failed)?;
    if caller {
        tx.write_all(expected).await.map_err(|_| failed)?;
        tx.finish().map_err(|_| failed)?;
    }
    let data = rx.read_to_end(expected.len()).await.map_err(|_| failed)?;
    if data != expected[..] {
        return Err(ErrorKind::PermissionDenied.into());
    }
    if !caller {
        tx.write_all(expected).await.map_err(|_| failed)?;
        tx.finish().map_err(|_| failed)?;
    }
    Ok(())
}

/// Single-use keys for one device on one authorized route.
pub struct Device {
    leg: SecretKey,
    media: SecretKey,
    role: Role,
    binding: [u8; 24],
    expires: Instant,
}

impl Device {
    pub fn new(call_id: &str, generation: u64, role: Role, expires: Instant) -> Result<Self> {
        live(expires)?;
        Ok(Self {
            leg: SecretKey::generate(),
            media: SecretKey::generate(),
            role,
            binding: binding(call_id, generation)?,
            expires,
        })
    }

    pub fn ids(&self) -> DeviceIds {
        DeviceIds {
            leg: self.leg.public(),
            media: self.media.public(),
        }
    }

    /// Both devices dial the same authorized listener, independently. Only
    /// exchange IDs and candidates through authenticated private signaling.
    pub async fn connect(
        self,
        pinned_home: EndpointId,
        home: EndpointAddr,
        other: DeviceIds,
    ) -> Result<HomeSession> {
        self.connect_on(pinned_home, home, other, false).await
    }

    /// Synthetic integration tests only. Requires loopback-only candidates.
    #[cfg(any(test, feature = "approved-home-loopback"))]
    pub async fn connect_loopback(
        self,
        pinned_home: EndpointId,
        home: EndpointAddr,
        other: DeviceIds,
    ) -> Result<HomeSession> {
        self.connect_on(pinned_home, home, other, true).await
    }

    async fn connect_on(
        self,
        pinned_home: EndpointId,
        home: EndpointAddr,
        other: DeviceIds,
        loopback: bool,
    ) -> Result<HomeSession> {
        live(self.expires)?;
        validate_ids(pinned_home, [self.ids(), other])?;
        if home.id != pinned_home
            || !(1..=MAX_CANDIDATES).contains(&home.addrs.len())
            || !home
                .addrs
                .iter()
                .all(|a| matches!(a, TransportAddr::Ip(ip) if usable(ip, loopback)))
        {
            return Err(ErrorKind::InvalidInput.into());
        }
        let deadline = self.expires.min(Instant::now() + SETUP);
        timeout_at(deadline, self.dial(home, other, loopback))
            .await
            .map_err(|_| ErrorKind::TimedOut)?
    }

    async fn dial(
        self,
        home: EndpointAddr,
        other: DeviceIds,
        loopback: bool,
    ) -> Result<HomeSession> {
        let failed = ErrorKind::ConnectionAborted;
        let home_id = home.id;
        let bind = loopback.then(|| SocketAddr::from(([127, 0, 0, 1], 0)));
        let outer = endpoint(self.leg, bind).await?;
        let leg = Leg(outer.connect(home, OUTER).await.map_err(|_| failed)?);
        // Retain the UDP socket long enough to send CONNECTION_CLOSE even if
        // the application cancels during the subsequent inner handshake.
        let guard = leg.clone();
        let expires = self.expires;
        tokio::spawn(async move {
            tokio::select! {
                _ = sleep_until(expires) => guard.close(0u32.into(), b""),
                _ = guard.closed() => {},
            }
            outer.close().await;
        });
        if leg.remote_id() != home_id || !direct(&leg) {
            return Err(ErrorKind::PermissionDenied.into());
        }
        bind_call(&leg, true, &self.binding).await?;
        ready(&leg).await?;
        let inner = tunnel::bind(self.media, other.media, leg.clone()).await?;
        let caller = matches!(self.role, Role::Caller);
        let handshake = async {
            let conn = if caller {
                inner
                    .connect(tunnel::destination(other.media), ALPN)
                    .await
                    .map_err(|_| failed)?
            } else {
                inner
                    .accept()
                    .await
                    .ok_or(failed)?
                    .await
                    .map_err(|_| failed)?
            };
            if conn.remote_id() != other.media
                || conn.alpn() != ALPN
                || conn.max_datagram_size().unwrap_or_default() < MAX_FRAME
            {
                return Err(ErrorKind::PermissionDenied.into());
            }
            bind_call(&conn, caller, &self.binding).await?;
            live(self.expires)?;
            Ok::<_, std::io::Error>(conn)
        };
        let conn = tokio::select! {
            _ = leg.closed() => return Err(failed.into()),
            result = handshake => result?,
        };
        let guard = conn.clone();
        let closed = leg.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = closed.closed() => guard.close(0u32.into(), b""),
                _ = guard.closed() => closed.close(0u32.into(), b""),
            }
            inner.close().await;
        });
        Ok(HomeSession {
            inner: conn,
            leg,
            expires,
        })
    }
}

/// Encrypted media between devices. No access to either underlying socket.
pub struct HomeSession {
    inner: Connection,
    leg: Leg,
    expires: Instant,
}

impl HomeSession {
    fn check(&self) -> Result<()> {
        live(self.expires)?;
        if self.leg.close_reason().is_some()
            || self.inner.close_reason().is_some()
            || self.leg.max_datagram_size().unwrap_or(0) < INNER_MTU
        {
            return Err(ErrorKind::NotConnected.into());
        }
        Ok(())
    }

    pub fn send(&self, data: &[u8]) -> Result<()> {
        self.check()?;
        if !(1..=MAX_FRAME).contains(&data.len()) {
            return Err(ErrorKind::InvalidInput.into());
        }
        self.inner
            .send_datagram(data.to_vec().into())
            .map_err(|_| ErrorKind::NotConnected.into())
    }

    pub async fn recv(&self) -> Result<Vec<u8>> {
        self.check()?;
        let packet = tokio::select! {
            _ = sleep_until(self.expires) => return Err(ErrorKind::TimedOut.into()),
            _ = self.leg.closed() => return Err(ErrorKind::NotConnected.into()),
            data = self.inner.read_datagram() => data.map_err(|_| ErrorKind::NotConnected)?,
        };
        self.check()?;
        if !(1..=MAX_FRAME).contains(&packet.len()) {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok(packet.to_vec())
    }

    pub async fn close(&self) {
        self.inner.close(0u32.into(), b"");
        self.leg.close(0u32.into(), b"");
        self.leg.closed().await;
    }
}
