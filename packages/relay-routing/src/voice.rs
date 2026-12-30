//! Direct one-to-one voice, separate from Pepper's relay-capable chat sessions.
//!
//! Bind only after consent. Authenticated signaling must associate each fresh
//! endpoint ID with the accepted device and generation, independently of the
//! supplied candidates. Never log or persist addresses. Accepted 1:1 calls may
//! request TLS address discovery on the IP-only socket before signaling.

use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, TransportAddr,
    endpoint::{ConnectOptions, Connection, QuicTransportConfig, presets},
};
use std::{
    io::{ErrorKind, Result},
    net::SocketAddr,
    time::Duration,
};
use tokio::{
    sync::oneshot,
    time::{Instant, sleep_until, timeout_at},
};

mod call_dns;
#[cfg(feature = "approved-home")]
pub mod home;
pub mod observation;
mod punch;
mod qad;
pub mod video;

const ALPN: &[u8] = b"pepper/voice/1";
// Only direct visual calls negotiate independent camera and screen tracks.
// Use the existing authenticated handshake, with no extra probe or dial.
const DUAL_ALPN: &[u8] = b"pepper/voice/2";
const SETUP: Duration = Duration::from_secs(10);
const MAX_CANDIDATES: usize = 8;
/// Payload budget including any codec, sequence and playout headers.
pub const MAX_FRAME: usize = 1000;

#[derive(Clone, Copy)]
pub enum Role {
    Caller,
    Answerer,
}

pub struct VoiceEndpoint {
    endpoint: Endpoint,
    binding: [u8; 24],
    expires: Instant,
    loopback: bool,
    observation_started: bool,
    visual: bool,
    discovery: Option<qad::Discovery>,
    // Set only by local authenticated observation of this socket, never a peer.
    observed_socket: std::sync::OnceLock<()>,
    // Dropping the endpoint (including cancelling connect) triggers cleanup.
    _cancel: oneshot::Sender<()>,
}

pub struct VoiceSession {
    endpoint: VoiceEndpoint,
    connection: Connection,
    video_started: std::sync::atomic::AtomicBool,
}

fn binding(id: &str, generation: u64) -> Result<[u8; 24]> {
    let invalid = ErrorKind::InvalidInput;
    if !matches!(id.len(), 32 | 36) || generation == 0 {
        return Err(invalid.into());
    }
    for (i, byte) in id.bytes().enumerate() {
        if id.len() == 36 && matches!(i, 8 | 13 | 18 | 23) {
            if byte != b'-' {
                return Err(invalid.into());
            }
        } else if !byte.is_ascii_hexdigit() {
            return Err(invalid.into());
        }
    }
    let id = u128::from_str_radix(&id.replace('-', ""), 16).map_err(|_| invalid)?;
    let mut value = [0; 24];
    value[..16].copy_from_slice(&id.to_be_bytes());
    value[16..].copy_from_slice(&generation.to_be_bytes());
    Ok(value)
}

fn usable(addr: &SocketAddr, loopback: bool) -> bool {
    let ip = addr.ip();
    addr.port() != 0
        && ip.is_loopback() == loopback
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && match addr {
            SocketAddr::V4(a) => !a.ip().is_broadcast() && !a.ip().is_link_local(),
            SocketAddr::V6(a) => {
                a.ip().to_ipv4().is_none() && !a.ip().is_unicast_link_local() && a.scope_id() == 0
            }
        }
}

impl VoiceEndpoint {
    /// Use the remaining lifetime of the accepted generation, including setup.
    /// The call ID is a hyphenated UUID or 32 hex digits. Generation starts at 1.
    /// Dropping the handle cancels pending work. Await close before dropping
    /// if graceful shutdown matters.
    pub async fn bind(call_id: &str, generation: u64, lifetime: Duration) -> Result<Self> {
        Self::create(call_id, generation, lifetime, false, false).await
    }

    /// Local integration tests only. Both ends must use this mode.
    pub async fn bind_loopback(call_id: &str, generation: u64, lifetime: Duration) -> Result<Self> {
        Self::create(call_id, generation, lifetime, true, false).await
    }

    fn builder() -> iroh::endpoint::Builder {
        Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .dns_resolver(call_dns::resolver())
            .net_report_config(iroh::endpoint::NetReportConfig::minimal())
            .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
    }

    async fn create(
        id: &str,
        generation: u64,
        lifetime: Duration,
        loopback: bool,
        visual: bool,
    ) -> Result<Self> {
        let binding = binding(id, generation)?;
        let expires = Instant::now()
            .checked_add(lifetime)
            .ok_or(ErrorKind::InvalidInput)?;
        if lifetime.is_zero() {
            return Err(ErrorKind::TimedOut.into());
        }
        // Enforce policy on the socket, never by sampling a mutable path.
        let config = QuicTransportConfig::builder()
            .max_concurrent_bidi_streams(1u32.into())
            .max_concurrent_uni_streams(0u32.into())
            .stream_receive_window(1024u32.into())
            .datagram_receive_buffer_size(Some(4 * MAX_FRAME))
            .datagram_send_buffer_size(4 * MAX_FRAME);
        let config = if visual {
            video::configure(config)
        } else {
            config
        };
        let mut builder = Self::builder()
            .alpns(if visual {
                vec![DUAL_ALPN.to_vec(), ALPN.to_vec()]
            } else {
                vec![ALPN.to_vec()]
            })
            .transport_config(config.build());
        if loopback {
            builder = builder
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .map_err(|_| ErrorKind::InvalidInput)?;
        }
        let endpoint = timeout_at(expires, builder.bind())
            .await
            .map_err(|_| ErrorKind::TimedOut)?
            .map_err(|_| ErrorKind::AddrNotAvailable)?;
        let (cancel, dropped) = oneshot::channel();
        let guard = endpoint.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = guard.closed() => return,
                _ = sleep_until(expires) => {},
                _ = dropped => {},
            }
            guard.close().await;
        });
        Ok(Self {
            endpoint,
            binding,
            expires,
            loopback,
            observation_started: false,
            discovery: None,
            visual,
            observed_socket: Default::default(),
            _cancel: cancel,
        })
    }

    /// Signal only to the accepted peer. An empty IP set means no candidate yet.
    pub fn addr(&self) -> EndpointAddr {
        let mut addr = EndpointAddr::new(self.endpoint.id());
        if self.check_live().is_ok() {
            if let Some(discovery) = &self.discovery {
                return discovery.offer.clone();
            }
            for ip in self
                .endpoint
                .addr()
                .ip_addrs()
                .filter(|a| usable(a, self.loopback))
                .take(MAX_CANDIDATES)
            {
                addr = addr.with_ip_addr(*ip);
            }
        }
        addr
    }

    fn check_live(&self) -> Result<()> {
        if Instant::now() >= self.expires {
            return Err(ErrorKind::TimedOut.into());
        }
        if self.endpoint.is_closed() {
            return Err(ErrorKind::NotConnected.into());
        }
        Ok(())
    }

    fn validate(&self, approved_peer: EndpointId, candidates: &EndpointAddr) -> Result<()> {
        self.check_live()?;
        if candidates.id != approved_peer
            || approved_peer == self.endpoint.id()
            || !(1..=MAX_CANDIDATES).contains(&candidates.addrs.len())
            || !candidates
                .addrs
                .iter()
                .all(|a| matches!(a, TransportAddr::Ip(ip) if usable(ip, self.loopback)))
        {
            return Err(ErrorKind::InvalidInput.into());
        }
        Ok(())
    }

    /// Consume one endpoint per attempt. The caller dials the answerer.
    /// Reject the entire set on a mixed relay/IP candidate or identity mismatch.
    pub async fn connect(
        self,
        role: Role,
        approved_peer: EndpointId,
        candidates: EndpointAddr,
    ) -> Result<VoiceSession> {
        self.setup(role, approved_peer, candidates, false).await
    }

    async fn setup(
        self,
        role: Role,
        approved_peer: EndpointId,
        candidates: EndpointAddr,
        simultaneous: bool,
    ) -> Result<VoiceSession> {
        self.validate(approved_peer, &candidates)?;
        let deadline = self.expires.min(Instant::now() + SETUP);
        let connection = timeout_at(deadline, self.establish(role, candidates, simultaneous))
            .await
            .map_err(|_| ErrorKind::TimedOut)??;
        self.check_live()?;
        Ok(VoiceSession {
            endpoint: self,
            connection,
            video_started: Default::default(),
        })
    }

    async fn handshake(&self, id: EndpointId, dial: Option<EndpointAddr>) -> Result<Connection> {
        let failed = ErrorKind::ConnectionAborted;
        let conn = match dial {
            Some(peer) if self.visual => self
                .endpoint
                .connect_with_opts(
                    peer,
                    DUAL_ALPN,
                    ConnectOptions::new().with_additional_alpns(vec![ALPN.to_vec()]),
                )
                .await
                .map_err(|_| failed)?
                .await
                .map_err(|_| failed)?,
            Some(peer) => self
                .endpoint
                .connect(peer, ALPN)
                .await
                .map_err(|_| failed)?,
            None => self
                .endpoint
                .accept()
                .await
                .ok_or(failed)?
                .await
                .map_err(|_| failed)?,
        };
        if conn.remote_id() != id
            || !(conn.alpn() == ALPN || self.visual && conn.alpn() == DUAL_ALPN)
        {
            conn.close(1u32.into(), b"");
            return Err(ErrorKind::PermissionDenied.into());
        }
        if conn.max_datagram_size().unwrap_or(0) < MAX_FRAME {
            return Err(ErrorKind::Unsupported.into());
        }
        Ok(conn)
    }

    async fn bind_connection(&self, role: Role, conn: Connection) -> Result<Connection> {
        let failed = ErrorKind::ConnectionAborted;
        // One authenticated stream binds this single-use connection to the
        // accepted call before either side can access unordered audio frames.
        let (mut tx, mut rx) = match role {
            Role::Caller => conn.open_bi().await,
            Role::Answerer => conn.accept_bi().await,
        }
        .map_err(|_| failed)?;
        if matches!(role, Role::Answerer) {
            self.verify(&mut rx).await?;
        }
        tx.write_all(&self.binding).await.map_err(|_| failed)?;
        tx.finish().map_err(|_| failed)?;
        if matches!(role, Role::Caller) {
            self.verify(&mut rx).await?;
        }
        Ok(conn)
    }

    async fn verify(&self, rx: &mut iroh::endpoint::RecvStream) -> Result<()> {
        let data = rx
            .read_to_end(self.binding.len())
            .await
            .map_err(|_| ErrorKind::InvalidData)?;
        if data != self.binding {
            return Err(ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }

    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

impl VoiceSession {
    /// Conservative ceiling for advisory video rate selection, in bits per
    /// second. A congestion window is an upper bound, not proof of capacity.
    pub fn video_budget(&self) -> u64 {
        let paths = self.connection.paths();
        let Some(path) = paths.iter().find(|p| p.is_selected() && p.is_ip()) else {
            return 0;
        };
        let stats = path.stats();
        let micros = stats.rtt.as_micros().clamp(1_000, u64::MAX as u128) as u64;
        let window = stats.cwnd.saturating_mul(8_000_000) / micros;
        stats.bandwidth_estimate.unwrap_or(window).min(window)
    }

    /// Only the audio worker sends datagrams on a voice connection. Leave
    /// space for the next voice packet and never evict one for feedback.
    pub fn send_advice(&self, feedback: &[u8]) {
        if feedback.len() <= MAX_FRAME
            && self.connection.datagram_send_buffer_space() >= MAX_FRAME + feedback.len()
        {
            let _ = self.send(feedback);
        }
    }

    /// Queue one frame without waiting for congestion. Iroh drops older queued
    /// datagrams first. Success does not indicate delivery.
    pub fn send(&self, frame: &[u8]) -> Result<()> {
        self.endpoint.check_live()?;
        if !(1..=MAX_FRAME).contains(&frame.len()) {
            return Err(ErrorKind::InvalidInput.into());
        }
        self.connection
            .send_datagram(frame.to_vec().into())
            .map_err(|_| ErrorKind::NotConnected.into())
    }

    /// Snapshot only the selected direct path. Congestion counters include
    /// every stream on this connection, not just the Opus datagrams.
    pub fn direct_stats(&self) -> Option<(iroh::endpoint::PathId, iroh::endpoint::PathStats)> {
        let paths = self.connection.paths();
        let path = paths.iter().find(|p| p.is_selected() && p.is_ip())?;
        Some((path.id(), path.stats()))
    }

    /// Receive one unordered frame. Apply a shorter playout deadline as needed.
    pub async fn recv(&self) -> Result<Vec<u8>> {
        self.endpoint.check_live()?;
        let data = timeout_at(self.endpoint.expires, self.connection.read_datagram())
            .await
            .map_err(|_| ErrorKind::TimedOut)?;
        self.endpoint.check_live()?;
        // QUIC can still yield queued packets after the peer hung up.
        if self.connection.close_reason().is_some() {
            return Err(ErrorKind::NotConnected.into());
        }
        let data = data.map_err(|_| ErrorKind::NotConnected)?;
        if !(1..=MAX_FRAME).contains(&data.len()) {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok(data.to_vec())
    }

    pub async fn close(&self) {
        self.connection.close(0u32.into(), b"");
        self.endpoint.close().await;
    }
}

#[cfg(test)]
mod tests;
