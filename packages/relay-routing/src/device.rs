//! Native clients keep independent request, upload, download and wake sessions.
use crate::Relays;
mod recovery;
use iroh::{
    Endpoint, EndpointId,
    endpoint::{Connection, QuicTransportConfig, SendStream},
};
use recovery::{Monitor, Network};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, MutexGuard},
    time::{Instant, timeout},
};

pub const DEVICE_PROTOCOL: &[u8] = b"pepper/device/1";

/// The current request route. A newly selected relay can precede the
/// monitor's first timestamp, so route and warning age are separate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodePath {
    Direct,
    Relay { age: Option<Duration> },
}

pub const MAX_DOWNLOADS: usize = 3;
// One 4 MiB clip expands to 5.6 MB on the wire (~350s at 128 kbit/s).
// Make the former total limit an inactivity bound, with a finite hard stop.
pub const MEDIA_LIMIT: Duration = Duration::from_secs(420);
pub const MEDIA_IDLE: Duration = Duration::from_secs(45);
const SESSION_IDLE: Duration = Duration::from_secs(4);
// A 4 MiB clip expands to 5,592,408 bytes of base64 inside the JSON reply.
const MAX_REPLY: usize = 6 * 1024 * 1024;
const CHUNK: usize = 64 * 1024;
const SEND_WINDOW: usize = 256 * 1024;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn transport(protocol: &[u8]) -> QuicTransportConfig {
    if protocol == DEVICE_PROTOCOL {
        // Smaller windows improve progress accuracy but cap throughput at
        // window / RTT. Short uploads can remain indeterminate until ACK.
        QuicTransportConfig::builder()
            .send_window(SEND_WINDOW as u64)
            .build()
    } else {
        QuicTransportConfig::default()
    }
}

/// Opt-in progress is specific to the current stream. Connection counters
/// also include retransmissions and traffic from unrelated streams.
#[derive(Clone, Copy)]
pub enum Transfer<'a> {
    Upload {
        report: &'a (dyn Fn(Option<f64>) + Sync),
        // The receiver dispatches a request only after FIN. Atomically win
        // the race with cancellation before allowing that final boundary.
        commit: &'a (dyn Fn() -> bool + Sync),
    },
    Download(&'a (dyn Fn(Option<f64>) + Sync)),
}

// Dropping an unfinished QUIC SendStream normally sends FIN. On a timeout,
// cancellation or failed write we must explicitly reset it instead.
struct PendingUpload {
    stream: SendStream,
    finished: bool,
}

impl Drop for PendingUpload {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.stream.reset(0u32.into());
        }
    }
}

pub struct Client {
    relays: Relays,
    protocol: &'static [u8],
    scanning: bool,
    endpoint: Arc<Mutex<Option<Endpoint>>>,
    network: Arc<Network>,
    media: bool,
    // A deadline drops the exchange future without returning an error here.
    // Keep the attempted endpoint until a response confirms its route.
    unconfirmed: Option<EndpointId>,
    // Pin the endpoint for the lifetime of this lane's connection. A sync
    // retry can rotate the shared endpoint during an active download.
    connection: Option<(Endpoint, Connection, Option<Monitor>)>,
}

/// Existing nodes finish one response before accepting the next stream on a
/// connection. Share the relay endpoint, but keep media off the
/// connection used for sync, sends and receipts.
pub struct DeviceSessions {
    pub requests: Mutex<Client>,
    endpoint: Arc<Mutex<Option<Endpoint>>>,
    network: Arc<Network>,
    wake_endpoint: Arc<Mutex<Option<Endpoint>>>,
    wake_network: Arc<Network>,
    relays: Relays,
    uploads: Arc<Mutex<MediaSlot>>,
    downloads: [Arc<Mutex<MediaSlot>>; MAX_DOWNLOADS],
}

struct MediaSlot {
    client: Client,
    idle_until: Option<Instant>,
}

// Start the idle clock on release, not acquisition. A slow transfer can
// outlive the idle window and the next chunk should reuse its connection.
pub struct UploadLane<'a> {
    lane: &'a Arc<Mutex<MediaSlot>>,
    slot: MutexGuard<'a, MediaSlot>,
}

impl UploadLane<'_> {
    pub fn client(&mut self) -> &mut Client {
        &mut self.slot.client
    }
}

impl Drop for UploadLane<'_> {
    fn drop(&mut self) {
        DeviceSessions::yield_idle(self.lane, &mut self.slot);
    }
}

impl DeviceSessions {
    pub fn new(relays: Relays) -> Self {
        let requests = Client::new(DEVICE_PROTOCOL, relays);
        let slot = || {
            Arc::new(Mutex::new(MediaSlot {
                client: Client {
                    protocol: DEVICE_PROTOCOL,
                    relays: requests.relays.clone(),
                    scanning: false,
                    endpoint: requests.endpoint.clone(),
                    network: requests.network.clone(),
                    media: true,
                    unconfirmed: None,
                    connection: None,
                },
                idle_until: None,
            }))
        };
        Self {
            uploads: slot(),
            downloads: std::array::from_fn(|_| slot()),
            endpoint: requests.endpoint.clone(),
            network: requests.network.clone(),
            relays: requests.relays.clone(),
            wake_endpoint: Arc::default(),
            wake_network: Arc::default(),
            requests: Mutex::new(requests),
        }
    }

    /// Only the selected request path counts. A standby relay, an independent
    /// transfer or a session for another account must never trigger the warning.
    pub fn node_path(&self, peer: EndpointId) -> Option<NodePath> {
        self.network.node_path(peer)
    }

    pub fn relay_age(&self, peer: EndpointId) -> Option<Duration> {
        match self.node_path(peer)? {
            NodePath::Direct => None,
            NodePath::Relay { age } => age,
        }
    }

    pub fn wake_client(&self, protocol: &'static [u8]) -> Client {
        Client {
            network: self.wake_network.clone(),
            endpoint: self.wake_endpoint.clone(),
            ..Client::new(protocol, self.relays.clone())
        }
    }

    /// Refresh both endpoints without queueing behind an in-flight request.
    pub async fn network_change(&self) {
        tokio::join!(
            self.network.refresh(&self.endpoint),
            self.wake_network.refresh(&self.wake_endpoint)
        );
    }

    // A single FIFO upload connection carries both the deduplication probe
    // and any subsequent bytes. Control requests never wait for its lock.
    pub async fn upload_lane(&self) -> UploadLane<'_> {
        UploadLane {
            lane: &self.uploads,
            slot: self.uploads.lock().await,
        }
    }

    fn yield_idle(lane: &Arc<Mutex<MediaSlot>>, slot: &mut MediaSlot) {
        // One timer per used slot. The node has a finite device budget, so
        // give back capacity promptly after a burst without closing busy transfers.
        let mut deadline = Instant::now() + SESSION_IDLE;
        if slot.idle_until.replace(deadline).is_none() {
            let lane = lane.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep_until(deadline).await;
                    let mut slot = lane.lock().await;
                    if let Some(next) = slot.idle_until.filter(|&next| next > deadline) {
                        deadline = next;
                        continue;
                    }
                    slot.idle_until = None;
                    if let Some((_, conn, _)) = slot.client.connection.take() {
                        conn.close(0u32.into(), b"idle");
                    }
                    break;
                }
            });
        }
    }

    pub async fn download(
        &self,
        endpoint: EndpointId,
        json: &[u8],
        report: &(dyn Fn(Option<f64>) + Sync),
        connected: &(dyn Fn(&Connection) + Sync),
    ) -> Result<Vec<u8>> {
        // Prefer the first free slot so sequential reads use one connection.
        let [a, b, c] = &self.downloads;
        let (lane, mut slot) = tokio::select! {
            biased;
            slot = a.lock() => (a, slot),
            slot = b.lock() => (b, slot),
            slot = c.lock() => (c, slot),
        };
        report(Some(0.0));
        let reply = slot
            .client
            .exchange_with_progress(endpoint, json, Some(Transfer::Download(report)), connected)
            .await?;

        Self::yield_idle(lane, &mut slot);
        Ok(reply)
    }
}

impl Client {
    pub fn new(protocol: &'static [u8], relays: Relays) -> Self {
        Self {
            relays,
            protocol,
            scanning: false,
            endpoint: Arc::new(Mutex::new(None)),
            network: Arc::default(),
            media: false,
            unconfirmed: None,
            connection: None,
        }
    }

    /// A QR code points to an untrusted desktop, not the user's node.
    /// Never advertise the scanner's direct addresses to that peer.
    pub fn desktop_link(relays: Relays) -> Self {
        Self {
            scanning: true,
            ..Self::new(DEVICE_PROTOCOL, relays)
        }
    }

    async fn connect(
        &mut self,
        endpoint: EndpointId,
        track: bool,
    ) -> Result<(Endpoint, Connection)> {
        let local = {
            let mut shared = self.endpoint.lock().await;
            // Iroh remembers direct paths across connections. After a lost
            // response, bootstrap through the configured relays again. Only
            // retire our own failed endpoint; downloads retain their clones.
            if let Some(id) = self.unconfirmed.take() {
                shared.take_if(|local| local.id() == id);
            }
            if shared.as_ref().is_none_or(Endpoint::is_closed) {
                let builder = if self.scanning {
                    Endpoint::builder(iroh::endpoint::presets::Minimal).clear_ip_transports()
                } else {
                    crate::endpoint_builder()
                };
                *shared = Some(
                    builder
                        .relay_mode(iroh::RelayMode::custom(self.relays.urls().iter().cloned()))
                        .transport_config(transport(self.protocol))
                        .bind()
                        .await?,
                );
            }
            shared.clone().ok_or("client endpoint unavailable")?
        };
        if track {
            self.unconfirmed = Some(local.id());
        }
        let address = self.relays.address(endpoint);
        let connection = local.connect(address, self.protocol).await?;
        if connection.remote_id() != endpoint {
            return Err("Unexpected node identity.".into());
        }
        Ok((local, connection))
    }

    async fn transfer(
        connection: &Connection,
        json: &[u8],
        progress: Option<Transfer<'_>>,
    ) -> Result<Vec<u8>> {
        let (mut send, mut recv) = timeout(MEDIA_IDLE, connection.open_bi()).await??;
        if let Some(Transfer::Upload { report, commit }) = progress {
            let mut upload = PendingUpload {
                stream: send,
                finished: false,
            };
            report(None);
            // At most SEND_WINDOW bytes may still be buffered or in flight.
            // The excess is a lower bound on bytes acknowledged by our node.
            let mut written = 0;
            while written < json.len() {
                let end = (written + CHUNK).min(json.len());
                timeout(MEDIA_IDLE, upload.stream.write_all(&json[written..end])).await??;
                written = end;
                if written > SEND_WINDOW {
                    report(Some((written - SEND_WINDOW) as f64 / json.len() as f64));
                }
            }
            if !commit() {
                return Err("upload cancelled".into());
            }
            upload.stream.finish()?;
            upload.finished = true;
            // A full transport ACK can precede storage. Never delay an
            // actual response waiting for an ACK or treat a reset as one.
            let mut reply = std::pin::pin!(timeout(MEDIA_IDLE, recv.read_to_end(MAX_REPLY)));
            tokio::select! {
                result = &mut reply => return Ok(result??),
                ack = upload.stream.stopped() => {
                    if matches!(ack, Ok(None)) {
                        report(Some(1.0));
                    }
                }
            }
            return Ok(reply.await??);
        }
        timeout(MEDIA_IDLE, send.write_all(json)).await??;
        send.finish()?;
        if let Some(Transfer::Download(report)) = progress {
            report(None);
            let mut reply = Vec::new();
            let mut next_sample = 0;
            while let Some(bytes) = timeout(MEDIA_IDLE, recv.read_chunk(CHUNK)).await?? {
                if reply.len() + bytes.len() > MAX_REPLY {
                    return Err("oversized media reply".into());
                }
                reply.extend_from_slice(&bytes);
                // A QUIC chunk can be as small as a single packet.
                if reply.len() >= next_sample {
                    report(download_fraction(&reply));
                    next_sample = reply.len() + 8192;
                }
            }
            report(download_fraction(&reply));
            return Ok(reply);
        }
        Ok(recv.read_to_end(MAX_REPLY).await?)
    }

    pub async fn exchange(&mut self, endpoint: EndpointId, json: &[u8]) -> Result<Vec<u8>> {
        self.exchange_with_progress(endpoint, json, None, &|_| {})
            .await
    }

    async fn cached_sync(
        network: &Network,
        conn: &Connection,
        json: &[u8],
        kind: SyncKind,
    ) -> Result<Vec<u8>> {
        // Only this stream's first bytes prove the sync is making progress.
        // Retransmits for an earlier request also count toward connection stats.
        let start = timeout(Duration::from_secs(3), async {
            let (mut send, mut recv) = conn.open_bi().await?;
            send.write_all(json).await?;
            send.finish()?;
            let first = recv.read_chunk(CHUNK).await?.ok_or("empty sync reply")?;
            Result::Ok((recv, first))
        });
        let (mut recv, first) = tokio::select! {
            biased;
            reply = start => reply??,
            _ = network.handoff_grace(conn), if matches!(kind, SyncKind::Mailbox) => {
                return Err("stalled sync after network change".into());
            }
        };
        let mut reply = first.to_vec();
        while let Some(chunk) = recv.read_chunk(CHUNK).await? {
            if reply.len() + chunk.len() > MAX_REPLY {
                return Err("oversized sync reply".into());
            }
            reply.extend_from_slice(&chunk);
        }
        Ok(reply)
    }

    pub async fn exchange_with_progress(
        &mut self,
        endpoint: EndpointId,
        json: &[u8],
        progress: Option<Transfer<'_>>,
        connected: &(dyn Fn(&Connection) + Sync),
    ) -> Result<Vec<u8>> {
        if progress.is_some() && self.protocol != DEVICE_PROTOCOL {
            return Err("transfer progress requires a device session".into());
        }
        // A cancelled transfer is not evidence of a stale route. Keep the
        // QR scanner identity and the independent wake lane unchanged.
        let track = self.protocol == DEVICE_PROTOCOL && !self.scanning && progress.is_none();
        let mut cached = self
            .connection
            .take()
            .filter(|(_, conn, _)| conn.remote_id() == endpoint && conn.close_reason().is_none());
        // Pick a proven path only between streams. Never delay the first
        // bytes for a probe, interrupt an upload, or undo a route rotation.
        if !self.scanning
            && self.unconfirmed.is_none()
            && cached
                .as_ref()
                .is_none_or(|(_, conn, _)| recovery::relayed(conn))
            && let Ok(mut shared) = self.endpoint.try_lock()
            && let Some(current) = shared.as_ref()
        {
            if let Some((local, conn)) =
                self.network
                    .take_direct(current.id(), endpoint, self.protocol)
            {
                *shared = Some(local.clone());
                let monitor = Monitor::start(self, &local, &conn);
                cached = Some((local, conn, monitor));
            } else if cached
                .as_ref()
                .is_some_and(|(local, _, _)| local.id() != current.id())
                && self.network.upgraded(current.id(), endpoint)
            {
                cached = None;
            }
        }
        if let Some((local, conn, monitor)) = cached {
            if let Some(m) = &monitor {
                m.requested();
            }
            connected(&conn);
            if track {
                self.unconfirmed = Some(local.id());
            }
            let sync = if track { sync_kind(json) } else { None };
            let result = if let Some(kind) = sync {
                Self::cached_sync(&self.network, &conn, json, kind).await
            } else {
                Self::transfer(&conn, json, progress).await
            };
            match result {
                Ok(reply) => {
                    self.unconfirmed = None;
                    if let Some(m) = &monitor {
                        m.completed();
                    }
                    self.connection = Some((local, conn, monitor));
                    return Ok(reply);
                }
                Err(error) if sync.is_none() => return Err(error),
                Err(_) => {
                    conn.close(0u32.into(), b"reconnect");
                }
            }
        }
        let (local, connection) = timeout(MEDIA_IDLE, self.connect(endpoint, track)).await??;
        let monitor = Monitor::start(self, &local, &connection);
        connected(&connection);
        let reply = Self::transfer(&connection, json, progress).await?;
        if let Some(m) = &monitor {
            m.completed();
        }
        self.unconfirmed = None;
        self.connection = Some((local, connection, monitor));
        Ok(reply)
    }
}

// The optional prefix can straddle any number of QUIC chunks. It is only a
// UI hint: never use it to allocate, truncate, or decide when a reply ends.
fn download_fraction(reply: &[u8]) -> Option<f64> {
    const START: &[u8] = br#"{"bodyBytes":"#;
    const END: &[u8] = br#","status":200,"body":"#;
    let prefix = reply[..reply.len().min(64)].strip_prefix(START)?;
    let digits = prefix.iter().position(|&b| b == b',')?;
    let (size, rest) = prefix.split_at(digits);
    if !rest.starts_with(END) || size.starts_with(b"0") || !size.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let total: usize = std::str::from_utf8(size).ok()?.parse().ok()?;
    let header = START.len() + digits + END.len();
    let received = reply.len() - header;
    if total >= MAX_REPLY - header || received > total + 1 {
        return None;
    }
    Some(received.min(total) as f64 / total as f64)
}

#[test]
fn progress_uses_only_a_complete_bounded_media_length_hint() {
    let reply = br#"{"bodyBytes":8,"status":200,"body":{"id":1}}"#;
    let start = reply.len() - 9;
    for len in 0..start {
        assert_eq!(download_fraction(&reply[..len]), None);
    }
    assert_eq!(download_fraction(&reply[..start + 4]), Some(0.5));
    assert_eq!(download_fraction(reply), Some(1.0));
    for invalid in ["0", "08", "-1", "1", "6291456", "18446744073709551616"] {
        let frame = std::str::from_utf8(reply)
            .unwrap()
            .replace(":8,", &format!(":{invalid},"));
        assert_eq!(download_fraction(frame.as_bytes()), None);
    }
    assert_eq!(download_fraction(br#"{"status":200,"body":{}}"#), None);
}

#[cfg(test)]
mod loopback {
    mod relay_recovery;

    use super::*;
    use std::{sync::Mutex, time::Duration};
    use tokio::{
        sync::Notify,
        time::{sleep, timeout},
    };

    async fn endpoints() -> Result<(Endpoint, Endpoint)> {
        let endpoint = || {
            Endpoint::builder(iroh::endpoint::presets::Minimal)
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .unwrap()
                .relay_mode(iroh::RelayMode::Disabled)
        };
        let node = endpoint()
            .alpns(vec![DEVICE_PROTOCOL.to_vec()])
            .transport_config(
                QuicTransportConfig::builder()
                    .stream_receive_window((CHUNK as u32).into())
                    .build(),
            )
            .bind()
            .await?;
        let lookup = iroh::address_lookup::memory::MemoryLookup::new();
        lookup.add_endpoint_info(node.addr());
        let phone = endpoint()
            .address_lookup(lookup)
            .transport_config(transport(DEVICE_PROTOCOL))
            .bind()
            .await?;
        Ok((node, phone))
    }

    async fn pair() -> Result<(Endpoint, Endpoint, Connection, Connection)> {
        let (node, phone) = endpoints().await?;
        let (server, client) = tokio::join!(
            async { node.accept().await.unwrap().await },
            phone.connect(node.addr(), DEVICE_PROTOCOL)
        );
        Ok((node, phone, server?, client?))
    }

    async fn local_relay() -> Result<(iroh_relay::server::Server, Relays)> {
        use iroh_relay::server::{RelayConfig, Server, ServerConfig};
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new((std::net::Ipv4Addr::LOCALHOST, 0)));
        let relay = Server::spawn(config).await?;
        let url = format!("http://{}", relay.http_addr().unwrap()).parse()?;
        Ok((relay, Relays::configured(vec![url])?))
    }

    #[tokio::test]
    async fn relay_bootstrap_upgrades_to_direct_and_serves_relay_only_peers() -> Result<()> {
        let (relay, relays) = local_relay().await?;
        for (modern_node, scanning) in [(true, false), (false, false), (true, true)] {
            let node = if modern_node {
                crate::endpoint_builder()
            } else {
                Endpoint::builder(iroh::endpoint::presets::Minimal).clear_ip_transports()
            }
            .relay_mode(iroh::RelayMode::custom(relays.urls().iter().cloned()))
            .alpns(vec![DEVICE_PROTOCOL.to_vec()])
            .bind()
            .await?;
            timeout(Duration::from_secs(5), node.online()).await?;
            let mut device = if scanning {
                Client::desktop_link(relays.clone())
            } else {
                Client::new(DEVICE_PROTOCOL, relays.clone())
            };
            let respond = async {
                let conn = node.accept().await.unwrap().await?;
                let (mut tx, mut rx) = conn.accept_bi().await?;
                assert_eq!(rx.read_to_end(32).await?, b"request");
                tx.write_all(b"reply").await?;
                tx.finish()?;
                Result::Ok(conn)
            };
            // Only the relay URL and endpoint ID are known at dial time.
            let (conn, reply) = timeout(Duration::from_secs(10), async {
                tokio::try_join!(respond, device.exchange(node.id(), b"request"))
            })
            .await??;
            assert_eq!(reply, b"reply");
            let mut paths = device.connection.as_ref().unwrap().1.paths_stream();
            let direct = modern_node && !scanning;
            timeout(
                Duration::from_secs(10),
                paths
                    .wait_any(|p| p.is_selected() && if direct { p.is_ip() } else { p.is_relay() }),
            )
            .await?
            .expect("connection closed before selecting the expected path");
            if scanning {
                let local = device.endpoint.lock().await;
                assert!(local.as_ref().unwrap().bound_sockets().is_empty());
            }
            drop(conn);
        }
        relay.shutdown().await?;
        Ok(())
    }

    async fn request(conn: &Connection, expected: &[u8]) -> Result<SendStream> {
        let (send, mut recv) = conn.accept_bi().await?;
        assert_eq!(recv.read_to_end(64).await?, expected);
        Ok(send)
    }

    async fn respond(mut send: SendStream) -> Result<()> {
        send.write_all(b"ok").await?;
        send.finish()?;
        Ok(())
    }

    #[tokio::test]
    async fn cached_sync_keeps_reading_a_started_response() -> Result<()> {
        let (_node, _phone, server, client) = pair().await?;
        let sessions = DeviceSessions::new(Relays(Arc::from([])));
        let serve = async {
            let mut send = request(&server, b"sync").await?;
            send.write_all(b"first").await?;
            sessions.network_change().await;
            sleep(Duration::from_millis(3200)).await;
            send.write_all(b"last").await?;
            send.finish()?;
            Result::Ok(())
        };
        let (reply, ()) = tokio::try_join!(
            Client::cached_sync(&sessions.network, &client, b"sync", SyncKind::Mailbox),
            serve
        )?;
        assert_eq!(reply, b"firstlast");
        Ok(())
    }

    #[tokio::test]
    async fn handoff_shortens_only_an_outstanding_sync_waiting_for_first_bytes() -> Result<()> {
        let (_node, _phone, server, client) = pair().await?;
        let sessions = DeviceSessions::new(Relays(Arc::from([])));
        let serve = async {
            let send = request(&server, b"sync").await?;
            sessions.network_change().await;
            // Keep the stream open so only the client can give up.
            Result::Ok(send)
        };
        let read = async {
            let result =
                Client::cached_sync(&sessions.network, &client, b"sync", SyncKind::Mailbox).await;
            assert_eq!(
                result.unwrap_err().to_string(),
                "stalled sync after network change"
            );
            Result::Ok(())
        };
        timeout(Duration::from_secs(2), async {
            tokio::try_join!(serve, read)
        })
        .await??;
        Ok(())
    }

    #[tokio::test]
    async fn stalled_sync_reconnects_without_interrupting_a_download() -> Result<()> {
        recover_after_stall(false).await
    }

    #[tokio::test]
    async fn timed_out_write_refreshes_the_route_without_replaying_or_interrupting_media()
    -> Result<()> {
        recover_after_stall(true).await
    }

    async fn recover_after_stall(write: bool) -> Result<()> {
        const SYNC: &[u8] = br#"{"path":"/v1/sync?after=0"}"#;
        const SEND: &[u8] = br#"{"path":"/v1/messages"}"#;
        let (relay, relays) = local_relay().await?;
        let node = crate::endpoint_builder()
            .relay_mode(iroh::RelayMode::custom(relays.urls().iter().cloned()))
            .alpns(vec![DEVICE_PROTOCOL.to_vec()])
            .bind()
            .await?;
        timeout(Duration::from_secs(5), node.online()).await?;
        let sessions = DeviceSessions::new(relays);
        let mut device = sessions.requests.lock().await;
        let downloading = Notify::new();
        let received = Notify::new();
        let serve = async {
            let primary = node.accept().await.unwrap().await?;
            let mut first = request(&primary, SYNC).await?;
            first.write_all(b"ok").await?;
            first.finish()?;
            first.stopped().await?;
            let media = node.accept().await.unwrap().await?;
            assert_eq!(media.remote_id(), primary.remote_id());
            let download = request(&media, b"get").await?;
            downloading.notify_one();
            // The request reaches the node, but its response never arrives.
            let _held = request(&primary, if write { SEND } else { SYNC }).await?;
            received.notify_one();
            let retry = node.accept().await.unwrap().await?;
            assert_ne!(retry.remote_id(), primary.remote_id());
            respond(request(&retry, SYNC).await?).await?;
            respond(request(&retry, SYNC).await?).await?;
            respond(download).await?;
            Result::Ok((retry, media))
        };
        let use_device = async {
            assert_eq!(device.exchange(node.id(), SYNC).await?, b"ok");
            let (reply, media) = tokio::try_join!(
                async {
                    downloading.notified().await;
                    if write {
                        // The native deadline drops the in-flight future after
                        // the write may already have reached the node.
                        tokio::select! {
                            _ = received.notified() => {},
                            result = device.exchange(node.id(), SEND) => panic!("unexpected write result: {result:?}"),
                        }
                    }
                    assert_eq!(device.exchange(node.id(), SYNC).await?, b"ok");
                    device.exchange(node.id(), SYNC).await
                },
                sessions.download(node.id(), b"get", &|_| {}, &|_| {}),
            )?;
            assert_eq!(reply, b"ok");
            assert_eq!(media, b"ok");
            Result::Ok(())
        };
        timeout(Duration::from_secs(12), async {
            tokio::try_join!(serve, use_device)
        })
        .await??;
        relay.shutdown().await?;
        Ok(())
    }

    #[tokio::test]
    async fn downloads_overlap_reuse_and_yield_capacity_without_blocking_sends() -> Result<()> {
        let (node, phone) = endpoints().await?;
        let sessions = DeviceSessions::new(Relays(Arc::from([])));
        *sessions.requests.lock().await.endpoint.lock().await = Some(phone.clone());
        let full = Notify::new();
        let sent = Notify::new();
        let serve = async {
            // Mirror a node that handles only one stream per connection.
            let mut held = Vec::new();
            for _ in 0..3 {
                let conn = node.accept().await.unwrap().await?;
                assert_eq!(conn.remote_id(), phone.id());
                let send = request(&conn, b"get").await?;
                held.push((conn, send));
            }
            full.notify_one();
            let primary = node.accept().await.unwrap().await?;
            respond(request(&primary, b"send").await?).await?;
            sent.notified().await;

            // Only one slot is available. The queued read must reuse it.
            let (first, reply) = held.pop().unwrap();
            respond(reply).await?;
            respond(request(&first, b"get").await?).await?;
            let mut media = vec![first];
            for (conn, reply) in held {
                respond(reply).await?;
                media.push(conn);
            }
            for conn in media {
                conn.closed().await;
            }
            assert!(primary.close_reason().is_none());
            Result::Ok(())
        };
        let send = async {
            full.notified().await;
            let reply = sessions
                .requests
                .lock()
                .await
                .exchange(node.id(), b"send")
                .await?;
            assert_eq!(reply, b"ok");
            sent.notify_one();
            Result::Ok(())
        };
        let get = || async {
            assert_eq!(
                sessions
                    .download(node.id(), b"get", &|_| {}, &|_| {})
                    .await?,
                b"ok"
            );
            Result::Ok(())
        };
        timeout(SESSION_IDLE + Duration::from_secs(5), async {
            tokio::try_join!(serve, send, get(), get(), get(), get())
        })
        .await??;
        Ok(())
    }

    #[tokio::test]
    async fn a_stalled_upload_leaves_the_control_connection_available() -> Result<()> {
        let (node, phone) = endpoints().await?;
        let sessions = DeviceSessions::new(Relays(Arc::from([])));
        *sessions.requests.lock().await.endpoint.lock().await = Some(phone.clone());
        let held = Notify::new();
        let payload = vec![42; SEND_WINDOW * 4];
        let serve = async {
            let upload = node.accept().await.unwrap().await?;
            let (response, mut bytes) = upload.accept_bi().await?;
            // Stop reading until a control request has completed. Our small
            // receive window prevents the client from finishing this write.
            held.notify_one();
            let control = node.accept().await.unwrap().await?;
            assert_eq!(upload.remote_id(), control.remote_id());
            respond(request(&control, b"sync").await?).await?;
            assert_eq!(bytes.read_to_end(MAX_REPLY).await?, payload);
            respond(response).await?;
            Result::Ok((upload, control))
        };
        let upload = async {
            let mut lane = sessions.upload_lane().await;
            let reply = lane
                .client()
                .exchange_with_progress(
                    node.id(),
                    &payload,
                    Some(Transfer::Upload {
                        report: &|_| {},
                        commit: &|| true,
                    }),
                    &|_| {},
                )
                .await?;
            assert_eq!(reply, b"ok");
            Result::Ok(())
        };
        let sync = async {
            held.notified().await;
            let reply = sessions
                .requests
                .lock()
                .await
                .exchange(node.id(), b"sync")
                .await?;
            assert_eq!(reply, b"ok");
            Result::Ok(())
        };
        timeout(Duration::from_secs(5), async {
            tokio::try_join!(serve, upload, sync)
        })
        .await??;
        Ok(())
    }

    #[tokio::test]
    async fn slow_peer_acknowledges_upload_before_confirming_storage() -> Result<()> {
        let (_node, _phone, server, client) = pair().await?;
        let payload = vec![42; SEND_WINDOW * 4];
        let samples = Mutex::new(Vec::new());
        let confirmed = Notify::new();
        let report = |fraction| {
            samples.lock().unwrap().push(fraction);
            if fraction == Some(1.0) {
                confirmed.notify_one();
            }
        };
        let receive = async {
            let (mut send, mut recv) = server.accept_bi().await?;
            // Hold reads after one small receive window. A local queue cannot
            // count as progress, even if it accepts everything immediately.
            sleep(Duration::from_millis(100)).await;
            assert_eq!(samples.lock().unwrap().as_slice(), &[None]);
            assert_eq!(recv.read_to_end(MAX_REPLY).await?, payload);
            confirmed.notified().await;
            send.write_all(b"saved").await?;
            send.finish()?;
            Result::Ok(())
        };
        let transfer = Client::transfer(
            &client,
            &payload,
            Some(Transfer::Upload {
                report: &report,
                commit: &|| true,
            }),
        );
        let (reply, ()) = timeout(Duration::from_secs(5), async {
            tokio::try_join!(transfer, receive)
        })
        .await??;
        assert_eq!(reply, b"saved");
        let samples = samples.into_inner().unwrap();
        assert!(samples.is_sorted());
        assert!(samples.iter().flatten().any(|&x| x > 0.0 && x < 1.0));
        Ok(())
    }

    #[tokio::test]
    async fn aborting_a_blocked_upload_resets_without_dispatching() -> Result<()> {
        let (_node, _phone, server, client) = pair().await?;
        let payload = vec![42; SEND_WINDOW * 4];
        let transfer = Client::transfer(
            &client,
            &payload,
            Some(Transfer::Upload {
                report: &|_| {},
                commit: &|| panic!("receiver paused"),
            }),
        );
        let (mut recv, _) = timeout(Duration::from_secs(5), async {
            tokio::select! {
                result = transfer => panic!("unexpected completion: {result:?}"),
                request = server.accept_bi() => {
                    let (send, recv) = request?;
                    Result::Ok((recv, send))
                }
            }
        })
        .await??;
        let result = timeout(Duration::from_secs(5), recv.read_to_end(MAX_REPLY)).await?;
        assert!(
            result.is_err(),
            "a FIN would release a partial request to the node"
        );
        Ok(())
    }

    #[tokio::test]
    async fn paused_media_download_only_reports_fractions_with_a_size_hint() -> Result<()> {
        let (_node, _phone, server, client) = pair().await?;
        let body = format!(r#"{{"jpeg":"{}"}}"#, "a".repeat(CHUNK));
        for hinted in [true, false] {
            let hint = if hinted {
                format!(r#""bodyBytes":{},"#, body.len())
            } else {
                String::new()
            };
            let frame = format!(r#"{{{hint}"status":200,"body":{body}}}"#);
            let samples = Mutex::new(Vec::new());
            let measured = Notify::new();
            let report = |fraction: Option<f64>| {
                samples.lock().unwrap().push(fraction);
                if fraction.is_some_and(|n| n > 0.0 && n < 1.0) {
                    measured.notify_one();
                }
            };
            let respond = async {
                let (mut send, mut recv) = server.accept_bi().await?;
                assert_eq!(recv.read_to_end(32).await?, b"get");
                let (start, end) = frame.as_bytes().split_at(frame.len() / 2);
                send.write_all(start).await?;
                if hinted {
                    // The rest is unavailable until an intermediate sample arrives.
                    measured.notified().await;
                }
                send.write_all(end).await?;
                send.finish()?;
                Result::Ok(())
            };
            let transfer = Client::transfer(&client, b"get", Some(Transfer::Download(&report)));
            let (reply, ()) = timeout(Duration::from_secs(5), async {
                tokio::try_join!(transfer, respond)
            })
            .await??;
            assert_eq!(reply, frame.as_bytes());
            let samples = samples.into_inner().unwrap();
            assert!(samples.is_sorted());
            assert_eq!(samples.last(), Some(&hinted.then_some(1.0)));
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum SyncKind {
    Mailbox,
    Groups,
}

fn sync_kind(json: &[u8]) -> Option<SyncKind> {
    // Larger requests can only be media uploads. Avoid decoding those twice.
    if json.len() > 32 * 1024 {
        return None;
    }
    let frame = serde_json::from_slice::<serde_json::Value>(json).ok()?;
    match frame["path"].as_str()? {
        path if frame["body"].is_null() && path.starts_with("/v1/sync?after=") => {
            Some(SyncKind::Mailbox)
        }
        "/v1/groups" if frame["body"]["action"] == "sync" => Some(SyncKind::Groups),
        _ => None,
    }
}

#[test]
fn only_group_sync_can_be_retried_on_another_connection() {
    assert!(matches!(
        sync_kind(br#"{"path":"/v1/groups","body":{"action":"sync","after":3}}"#),
        Some(SyncKind::Groups)
    ));
    assert!(
        sync_kind(br#"{"path":"/v1/groups","body":{"action":"send","body":"sync"}}"#).is_none()
    );
    assert!(sync_kind(br#"{"path":"/v1/groups","body":{"action":"create"}}"#).is_none());
}
