use crate::{
    bots::{profiles, protocol as bot},
    contact, device,
    device::updates::MediaWrites,
    protocol::PEER_NAMESPACE_V1,
    store::{
        LegacyPreview, MAX_HEADER, Shared, calls::home as call_home, digest, images, repair,
        split_event,
    },
    store::{group_activity, groups, repair::files::Transfer},
};
use anyhow::{Context, Result, ensure};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, SecretKey, Watcher,
    endpoint::{BindOpts, ConnectOptions, Connection, presets},
};
use iroh_relay::server::{Access, AccessControl, ClientRequest, RelayConfig, Server, ServerConfig};
use pepper_relays::{Relays, endpoint_builder, voice::observation};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    path::PathBuf,
    sync::{Arc, LazyLock},
    time::Duration,
};
use tokio::{
    sync::Semaphore,
    task::JoinSet,
    time::{Instant, interval, sleep, timeout},
};
use uuid::Uuid;

mod contact_limits;
#[cfg(any(target_os = "linux", all(test, unix)))]
mod lan_lease;
pub(crate) mod path_summary;

// A successful authenticated handshake on this ALPN is a declaration
// that this account's node can consume file and voice history.
// A large-file implementation also accepts attachment and forward history.
const LARGE_FILES: &[u8] = b"pepper/large-files/1";
// Negotiate optional annotations during the normal handshake, never a
// separate preflight. The underlying event bytes (and repair digest) stay
// identical on either side of an upgrade.
const MENTION_DIRECT: &[u8] = b"pepper/federation/3";
// Negotiate expanded URL validation for both live cards and history.
const PUBLIC_REPAIR: &[u8] = b"pepper/repair/8";
const PUBLIC_ACTIVITY: &[u8] = b"pepper/activity/10";
const MAP_REPAIR: &[u8] = b"pepper/repair/7";
const MAP_ACTIVITY: &[u8] = b"pepper/activity/8";
const SOCIAL_REPAIR: &[u8] = b"pepper/repair/6";
const SOCIAL_ACTIVITY: &[u8] = b"pepper/activity/7";
// Version 5 adds a bounded media advertisement to the response only.
// Older readers strictly reject unknown fields, even on an empty page.
const MEDIA_REPAIR: &[u8] = b"pepper/repair/5";
const MENTION_REPAIR: &[u8] = b"pepper/repair/4";
const MENTION_EDIT: &[u8] = b"pepper/activity/5";
const MAX_MENTIONS: usize = 4096;
const LARGE_REPAIR: &[u8] = b"pepper/repair/3";
const LARGE_DIRECT: &[u8] = b"pepper/federation/2";
const LARGE_GROUP: &[u8] = b"pepper/group/3";
// A group-bot aware node supports all earlier group capabilities and
// keeps software participants out of normal membership and history sync.
const GROUP_BOTS: &[u8] = b"pepper/group-bots/1";
const GROUP_POSTS: &[u8] = b"pepper/group-bot-posts/1";
const GROUP_CAPTIONS: &[u8] = b"pepper/group-captions/1";
// Each capability here includes all preceding group post formats.
const LARGE_VIDEO: &[u8] = b"pepper/large-video/1";
const PAIRED_MEDIA: &[u8] = b"pepper/paired-media/1";
const EXTENDED_MEDIA: &[u8] = b"pepper/extended-media/1";
const PNG_PHOTOS: &[u8] = b"pepper/png-photos/1";
const FORWARDS: &[u8] = b"pepper/forwards/1";
const ATTACHMENTS: &[u8] = b"pepper/attachments/1";
const VOICE_TRANSCRIPT: &[u8] = b"pepper/voice-transcript/1";
const ACTIVITY: &[u8] = b"pepper/activity/1";
const RICH_ACTIVITY: &[u8] = b"pepper/activity/2";
const CAPTION_ACTIVITY: &[u8] = b"pepper/activity/4";
const TIMED_ACTIVITY: &[u8] = b"pepper/activity/3";
const BIO_ACTIVITY: &[u8] = b"pepper/profile-bio/1";
const MULTI_ACTIVITY: &[u8] = b"pepper/activity/9";
const PNG_ACTIVITY: &[u8] = b"pepper/activity/6";
const RICH_REPAIR: &[u8] = b"pepper/repair/2";
const PROTOCOL: &[u8] = b"pepper/federation/1";
const REPAIR: &[u8] = b"pepper/repair/1";
const GROUP: &[u8] = b"pepper/group/2";

// Only peer protocols with identical framing and authorization may negotiate
// both namespaces. Never include device, wake or worker sessions.
const PEER_PROTOCOLS: &[&[u8]] = &[
    GROUP_BOTS,
    GROUP_POSTS,
    MENTION_DIRECT,
    PUBLIC_REPAIR,
    MAP_REPAIR,
    SOCIAL_REPAIR,
    MEDIA_REPAIR,
    MENTION_REPAIR,
    MENTION_EDIT,
    LARGE_FILES,
    LARGE_DIRECT,
    PROTOCOL,
    LARGE_GROUP,
    LARGE_REPAIR,
    ATTACHMENTS,
    FORWARDS,
    GROUP_CAPTIONS,
    PNG_PHOTOS,
    EXTENDED_MEDIA,
    PAIRED_MEDIA,
    LARGE_VIDEO,
    // Prefer rich frames when both endpoints support them.
    RICH_REPAIR,
    MULTI_ACTIVITY,
    CAPTION_ACTIVITY,
    PNG_ACTIVITY,
    BIO_ACTIVITY,
    TIMED_ACTIVITY,
    PUBLIC_ACTIVITY,
    MAP_ACTIVITY,
    SOCIAL_ACTIVITY,
    RICH_ACTIVITY,
    REPAIR,
    GROUP,
    group_activity::TIMED_PROTOCOL,
    group_activity::PROTOCOL,
    ACTIVITY,
    contact::GROUP_PROTOCOL,
    contact::PROTOCOL,
];
const PROFILE_PROTOCOLS: &[&[u8]] = &[profiles::PNG_ALPN, profiles::ALPN];

fn peer_alpns(protocols: &[&[u8]]) -> Vec<Vec<u8>> {
    let mut names: Vec<_> = protocols.iter().map(|p| p.to_vec()).collect();
    for &protocol in protocols {
        if PEER_PROTOCOLS.contains(&protocol) || PROFILE_PROTOCOLS.contains(&protocol) {
            let suffix = protocol
                .strip_prefix(b"pepper/")
                .expect("peer protocol namespace");
            names.push([PEER_NAMESPACE_V1, suffix].concat());
        }
    }
    names
}

// Normalize only after TLS has selected an offered ALPN. In particular, keep
// the exact version for mentions, large files, receipts and caption reactions.
pub(crate) fn peer_protocol(alpn: &[u8]) -> &[u8] {
    let Some(suffix) = alpn.strip_prefix(PEER_NAMESPACE_V1) else {
        return alpn;
    };
    PEER_PROTOCOLS
        .iter()
        .chain(PROFILE_PROTOCOLS)
        .copied()
        .find(|p| p.strip_prefix(b"pepper/") == Some(suffix))
        .unwrap_or(alpn)
}

// One authenticated handshake per attempt. Never replay a request or relax
// its capability requirements after a transport or application error.
pub(crate) async fn connect_peer(
    endpoint: &Endpoint,
    addr: EndpointAddr,
    protocols: &[&[u8]],
) -> Result<Connection> {
    let mut offers = peer_alpns(protocols).into_iter();
    let first = offers.next().context("missing peer protocol")?;
    let options = ConnectOptions::new().with_additional_alpns(offers.collect());
    Ok(endpoint
        .connect_with_opts(addr, &first, options)
        .await?
        .await?)
}

const DEADLINE: Duration = Duration::from_secs(10);
const MEDIA_DEADLINE: Duration = Duration::from_secs(45);
const MAX_EVENT: usize = MAX_HEADER + 1 + images::MAX_MEDIA;

#[derive(Debug)]
struct Allow(Vec<EndpointId>);
impl AccessControl for Allow {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        if self.0.contains(&request.endpoint_id()) {
            Access::Allow
        } else {
            Access::Deny { reason: None }
        }
    }
}

pub async fn relay(
    bind: SocketAddr,
    allow: Vec<EndpointId>,
    proxy_socket: Option<PathBuf>,
) -> Result<()> {
    let mut relay = RelayConfig::new(bind);
    if !allow.is_empty() {
        relay.access = Arc::new(Allow(allow));
    }
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    let mut server = Server::spawn(config).await?;
    let addr = server.http_addr().unwrap();
    eprintln!("Relay listening at http://{addr}");
    tokio::select! {
        exit=server.join()=>exit??,
        result = crate::proxy::forward(proxy_socket, addr) => result?,
        _=tokio::signal::ctrl_c()=>server.shutdown().await?,
    }
    Ok(())
}

pub async fn bind(key: SecretKey, relay: Relays, iroh_devices: bool) -> Result<Endpoint> {
    bind_endpoint(key, relay, iroh_devices, None, false).await
}

pub async fn bind_member(
    key: SecretKey,
    relay: Relays,
    external: Option<SocketAddrV4>,
) -> Result<Endpoint> {
    // Each account has its own authenticated endpoint and UDP socket.
    match external {
        Some(addr) => bind_endpoint(key, relay, true, Some(addr), false).await,
        None => bind(key, relay, true).await,
    }
}

pub fn advertised_addr(value: &str) -> Result<SocketAddrV4> {
    let addr: SocketAddrV4 = value
        .trim()
        .parse()
        .context("expected PEPPER_IROH_ADDR=IPv4:port")?;
    let ip = addr.ip();
    ensure!(
        addr.port() != 0
            && !ip.is_unspecified()
            && !ip.is_loopback()
            && !ip.is_multicast()
            && !ip.is_broadcast(),
        "PEPPER_IROH_ADDR requires a reachable host IPv4 address and nonzero UDP port"
    );
    Ok(addr)
}

pub async fn bind_primary(
    key: SecretKey,
    relay: Relays,
    iroh_devices: bool,
    external: Option<SocketAddrV4>,
) -> Result<Endpoint> {
    bind_endpoint(key, relay, iroh_devices, external, true).await
}

// A successful capability handshake lets another home enqueue a durable
// message. Withhold each media protocol until we can safely receive it.
fn inbound_alpns(writes: MediaWrites, iroh_devices: bool, primary: bool) -> Vec<Vec<u8>> {
    let protocols: Vec<_> = PEER_PROTOCOLS
        .iter()
        .copied()
        .filter(|&protocol| match protocol {
            LARGE_VIDEO => writes >= MediaWrites::LargeVideo,
            PAIRED_MEDIA => writes >= MediaWrites::Paired,
            EXTENDED_MEDIA => writes >= MediaWrites::Extended,
            _ => true,
        })
        .collect();
    let mut alpns = peer_alpns(&protocols);
    // Prefer the dedicated transcript protocol to the capability-only
    // attachment probe. There is no legacy alias for shared transcripts.
    alpns.insert(0, VOICE_TRANSCRIPT.to_vec());
    // Calling first shipped under Pepper. Do not invent a legacy alias or
    // negotiate a different ALPN when the remote home lacks signaling.
    alpns.push(crate::store::calls::peer::RINGBACK_PROTOCOL.to_vec());
    alpns.push(crate::store::calls::peer::MEDIA_PROTOCOL.to_vec());
    alpns.push(crate::store::calls::peer::PROTOCOL.to_vec());
    if iroh_devices {
        if primary {
            alpns.push(bot::ALPN.to_vec());
            alpns.extend(peer_alpns(PROFILE_PROTOCOLS));
        }
        alpns.push(observation::PROTOCOL.to_vec());
        alpns.push(device::PROTOCOL.to_vec());
        alpns.push(device::WAKE_PROTOCOL.to_vec());
    }
    alpns
}

async fn bind_endpoint(
    key: SecretKey,
    relay: Relays,
    iroh_devices: bool,
    external: Option<SocketAddrV4>,
    primary: bool,
) -> Result<Endpoint> {
    let mut media = MediaWrites::subscribe();
    let initial = *media.borrow_and_update();
    let enabled = iroh_devices && call_home::configured_for(key.public())?;
    let protocols = move |writes| {
        let mut names = inbound_alpns(writes, iroh_devices, primary);
        if enabled {
            names.push(call_home::PROTOCOL.to_vec());
        }
        names
    };
    let alpns = protocols(initial);
    // Docker owns the host address. Bind only the matching port inside the container.
    let builder = match external {
        None => endpoint_builder(),
        Some(addr) => Endpoint::builder(presets::Minimal)
            .bind_addr_with_opts(
                (Ipv4Addr::UNSPECIFIED, addr.port()),
                BindOpts::default().set_is_required(false),
            )?
            .external_addr(addr.into()),
    };
    let endpoint = builder
        .secret_key(key)
        // Listen on the first relay while healthy so single-relay clients can
        // reach upgraded nodes. Outbound connects always try all candidates.
        .relay_mode(RelayMode::custom([relay.urls()[0].clone()]))
        .alpns(alpns)
        .bind()
        .await?;
    #[cfg(any(target_os = "linux", all(test, unix)))]
    if external.is_none() {
        lan_lease::start(&endpoint);
    }
    if let Some(addr) = external
        && !endpoint
            .bound_sockets()
            .iter()
            .any(|s| s.is_ipv4() && s.port() == addr.port())
    {
        endpoint.remove_external_addr(&addr.into()).await;
        eprintln!(
            "Published Iroh UDP port {} unavailable, continuing with automatic routing",
            addr.port()
        );
    }
    if initial != MediaWrites::LargeVideo {
        let endpoint = endpoint.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = endpoint.closed() => break,
                    Ok(()) = media.changed() => {
                        let writes = *media.borrow_and_update();
                        endpoint.set_alpns(protocols(writes));
                        if writes == MediaWrites::LargeVideo { break; }
                    }
                }
            }
        });
    }
    Ok(endpoint)
}

static LOG_PATHS: LazyLock<bool> =
    LazyLock::new(|| std::env::var("PEPPER_LOG_PATHS").as_deref() == Ok("1"));

// Sample the selected path at write time. A relay can remain open as a
// backup throughout a direct transfer. Never log addresses or peer IDs.
pub(crate) fn log_path(connection: &Connection) {
    if !*LOG_PATHS {
        return;
    }
    let role = if connection.alpn() == device::PROTOCOL {
        "device"
    } else {
        "federation"
    };
    let path = selected_path(connection);
    eprintln!("iroh role={role} path={path}");
}

pub(crate) fn selected_path(connection: &Connection) -> &'static str {
    let paths = connection.paths();
    match paths.iter().find(|p| p.is_selected()) {
        Some(p) if p.is_ip() => "direct",
        Some(p) if p.is_relay() => "relay",
        _ => "unknown",
    }
}

// Forward-aware nodes also understand file and voice messages.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Capability {
    Attachments,
    Forwards,
    LargeFiles,
    CaptionReactions,
    PngPhotos,
    ExtendedMedia,
    PairedMedia,
    LargeVideo,
    GroupBots,
    GroupBotPosts,
}

impl Capability {
    pub(crate) fn unavailable(self) -> crate::store::Denied {
        use crate::store::Denied;
        match self {
            Self::Attachments | Self::LargeFiles => Denied::AttachmentsUnavailable,
            Self::ExtendedMedia | Self::PairedMedia | Self::LargeVideo => {
                Denied::ExtendedMediaUnavailable
            }
            Self::Forwards => Denied::ForwardsUnavailable,
            Self::GroupBots | Self::GroupBotPosts => Denied::GroupBotsUnavailable,
            Self::CaptionReactions => Denied::CaptionReactionsUnavailable,
            Self::PngPhotos => Denied::PngPhotosUnavailable,
        }
    }
}

#[derive(Clone)]
pub(crate) struct CapabilityProbe(pub Endpoint, pub Relays);

#[derive(Clone, Copy, PartialEq)]
enum ProbeMode {
    Admission,
    Send,
    BotReview,
}

impl CapabilityProbe {
    pub(crate) async fn check(&self, peers: Vec<EndpointId>, capability: Capability) -> Result<()> {
        self.check_peers(peers, capability, ProbeMode::Admission)
            .await
    }

    pub(crate) async fn check_bot_review(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<()> {
        self.check_peers(peers, capability, ProbeMode::BotReview)
            .await
    }

    // Admission to immutable history needs a positive answer. Sending only
    // needs to distinguish a known incompatible reader from an offline one.
    pub(crate) async fn check_send(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<()> {
        self.check_peers(peers, capability, ProbeMode::Send).await
    }

    async fn check_peers(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
        mode: ProbeMode,
    ) -> Result<()> {
        use crate::store::Denied;
        let sending = mode == ProbeMode::Send;
        let protocol = match capability {
            Capability::Attachments => ATTACHMENTS,
            Capability::Forwards => FORWARDS,
            Capability::LargeFiles => LARGE_FILES,
            Capability::GroupBots => GROUP_BOTS,
            Capability::GroupBotPosts => GROUP_POSTS,
            Capability::CaptionReactions => GROUP_CAPTIONS,
            Capability::PngPhotos => PNG_PHOTOS,
            Capability::ExtendedMedia => EXTENDED_MEDIA,
            Capability::PairedMedia => PAIRED_MEDIA,
            Capability::LargeVideo => LARGE_VIDEO,
        };
        let mut pending = JoinSet::new();
        for peer in peers {
            let endpoint = self.0.clone();
            let addr = self.1.address(peer);
            pending.spawn(async move {
                // GROUP is a baseline ALPN, ordered after all media ALPNs in
                // PEER_PROTOCOLS. No stream or content is sent on this connection.
                let offers = [protocol, GROUP];
                // The review needs a positive legacy handshake to distinguish
                // an incompatible peer from one that could not be reached.
                let offered = if mode == ProbeMode::Admission {
                    &offers[..1]
                } else {
                    &offers[..]
                };
                let Ok(connection) = connect_peer(&endpoint, addr, offered).await else {
                    return None;
                };
                connection.close(0u32.into(), b"");
                Some(connection.remote_id() == peer && peer_protocol(connection.alpn()) == protocol)
            });
        }
        // One budget per roster. Unknown PNG recipients get the compatible
        // JPEG. Other formats can wait in the existing per-peer outboxes.
        let queue_unknown = sending && capability != Capability::PngPhotos;
        let budget = if sending {
            Duration::from_millis(1200)
        } else {
            Duration::from_secs(5)
        };
        match timeout(budget, async {
            while let Some(result) = pending.join_next().await {
                let supported = result?;
                if mode == ProbeMode::BotReview {
                    ensure!(
                        supported.ok_or(Denied::GroupBotUnreachable)?,
                        Denied::GroupBotIncompatible
                    );
                } else {
                    ensure!(supported.unwrap_or(queue_unknown), capability.unavailable());
                }
            }
            Ok(())
        })
        .await
        {
            Ok(result) => result,
            Err(_) if mode == ProbeMode::BotReview => Err(Denied::GroupBotUnreachable.into()),
            Err(_) if queue_unknown => Ok(()),
            Err(_) => Err(capability.unavailable().into()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    id: Uuid,
    digest: [u8; 32],
}

// One page per exchange. Send and store one verified chunk at a time
// without ever holding the SQLite account lock while waiting on network I/O.
// The request is only a starting index, scoped to this exact event.
const FILE_PAGE: u32 = 16;
async fn send_file(db: &Shared, connection: &Connection, file: Arc<Transfer>) -> Result<bool> {
    let peer = connection.remote_id();
    let (mut send, mut recv) = connection.accept_bi().await?;
    let start = u32::from_le_bytes(
        recv.read_to_end(4)
            .await?
            .try_into()
            .map_err(|_| anyhow::anyhow!("invalid file cursor"))?,
    );
    ensure!(start <= file.count());
    let end = file.count().min(start + FILE_PAGE);
    for index in start..end {
        let f = file.clone();
        let bytes = db.with_store(move |s| f.read(s, peer, index)).await?;
        send.write_all(&bytes).await?;
    }
    send.finish()?;
    Ok(end == file.count())
}

async fn receive_file(db: &Shared, connection: &Connection, file: Arc<Transfer>) -> Result<bool> {
    let peer = connection.remote_id();
    let f = file.clone();
    let start = db.with_store(move |s| f.resume(s, peer)).await?;
    let end = file.count().min(start + FILE_PAGE);
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&start.to_le_bytes()).await?;
    send.finish()?;
    for index in start..end {
        let mut bytes = vec![0; file.length(index)];
        recv.read_exact(&mut bytes).await?;
        let f = file.clone();
        db.with_store(move |s| f.write(s, peer, index, &bytes))
            .await?;
    }
    ensure!(recv.read_to_end(0).await?.is_empty());
    Ok(end == file.count())
}

async fn accept(db: Shared, connection: Connection) -> Result<()> {
    let remote = connection.remote_id();
    ensure!(db.run(move |s| s.trusted(remote)).await?, "unknown peer");
    let (mut send, mut recv) = connection.accept_bi().await?;
    let mentions = if peer_protocol(connection.alpn()) == MENTION_DIRECT {
        let mut len = [0; 2];
        recv.read_exact(&mut len).await?;
        let len = usize::from(u16::from_le_bytes(len));
        ensure!(len <= MAX_MENTIONS);
        if len == 0 {
            vec![]
        } else {
            let mut data = vec![0; len];
            recv.read_exact(&mut data).await?;
            serde_json::from_slice(&data)?
        }
    } else {
        vec![]
    };
    let bytes = recv.read_to_end(MAX_EVENT).await?;
    if let Some(file) = Transfer::direct(&bytes)? {
        ensure!(matches!(
            peer_protocol(connection.alpn()),
            LARGE_DIRECT | MENTION_DIRECT
        ));
        if !receive_file(&db, &connection, file).await? {
            send.write_all(b"more").await?;
            send.finish()?;
            connection.closed().await;
            return Ok(());
        }
    }
    let digest = digest(&bytes);
    let id = db
        .run(move |s| s.receive_delivery(remote, &bytes, &mentions))
        .await?;
    send.write_all(&serde_json::to_vec(&Stored { id, digest })?)
        .await?;
    send.finish()?;
    connection.closed().await;
    Ok(())
}

pub async fn listen(db: Shared, endpoint: Endpoint) {
    let local = endpoint.id();
    let slots = Arc::new(Semaphore::new(32));
    let bots = Arc::new(Semaphore::new(16));
    let profiles = Arc::new(Semaphore::new(16));
    let devices = Arc::new(Semaphore::new(16));
    let watchers = Arc::new(Semaphore::new(16));
    let calls = Arc::new(Semaphore::new(6));
    let observers = Arc::new(Semaphore::new(4));
    let routes = Arc::new(Semaphore::new(4));
    let contacts = Arc::new(Semaphore::new(8));
    let repairs = Arc::new(Semaphore::new(4));
    let group_slots = Arc::new(Semaphore::new(10));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        let db = db.clone();
        let bots = bots.clone();
        let profiles = profiles.clone();
        let devices = devices.clone();
        let watchers = watchers.clone();
        let calls = calls.clone();
        let observers = observers.clone();
        let routes = routes.clone();
        let owner = endpoint.clone();
        let received = Instant::now();
        let contacts = contacts.clone();
        let repairs = repairs.clone();
        let group_slots = group_slots.clone();
        tokio::spawn(async move {
            let Ok(Ok(connection)) = timeout(DEADLINE, incoming).await else {
                return;
            };
            match peer_protocol(connection.alpn()) {
                call_home::PROTOCOL => {
                    drop(slot);
                    let Ok(_slot) = routes.try_acquire_owned() else {
                        return;
                    };
                    let Ok(_inflight) = crate::runtime::admit() else {
                        return;
                    };
                    let _ = timeout(
                        Duration::from_secs(4),
                        call_home::accept(db, local, connection),
                    )
                    .await;
                }
                observation::PROTOCOL => {
                    drop(slot);
                    let Ok(_slot) = observers.try_acquire_owned() else {
                        return;
                    };
                    let _ = timeout(
                        Duration::from_secs(5),
                        crate::store::calls::observer::accept(db, local, connection, received),
                    )
                    .await;
                }
                crate::store::calls::peer::PROTOCOL
                | crate::store::calls::peer::MEDIA_PROTOCOL
                | crate::store::calls::peer::RINGBACK_PROTOCOL => {
                    drop(slot);
                    let Ok(_call) = calls.try_acquire_owned() else {
                        return;
                    };
                    let Ok(_inflight) = crate::runtime::admit() else {
                        return;
                    };
                    let _ = timeout(
                        Duration::from_secs(5),
                        crate::store::calls::peer::accept(db, connection),
                    )
                    .await;
                }
                profiles::ALPN | profiles::PNG_ALPN => {
                    drop(slot);
                    if let Ok(_profile) = profiles.try_acquire_owned() {
                        profiles::serve(db, connection).await;
                    }
                }
                bot::ALPN => {
                    drop(slot);
                    if let Ok(auth_slot) = bots.try_acquire_owned() {
                        bot::serve(db, connection, auth_slot).await;
                    }
                }
                ATTACHMENTS | FORWARDS | LARGE_FILES | GROUP_CAPTIONS | GROUP_BOTS
                | GROUP_POSTS | PNG_PHOTOS | EXTENDED_MEDIA | PAIRED_MEDIA | LARGE_VIDEO => {
                    // Keep the server side alive until the client sees the handshake.
                    let _ = timeout(Duration::from_secs(5), connection.closed()).await;
                }
                PROTOCOL | LARGE_DIRECT | MENTION_DIRECT => {
                    let Ok(_inflight) = crate::runtime::admit() else {
                        return;
                    };
                    let _ = timeout(MEDIA_DEADLINE, accept(db, connection)).await;
                }
                REPAIR | RICH_REPAIR | LARGE_REPAIR | MENTION_REPAIR | MEDIA_REPAIR
                | SOCIAL_REPAIR | MAP_REPAIR | PUBLIC_REPAIR => {
                    let Ok(_inflight) = crate::runtime::admit() else {
                        return;
                    };
                    if let Ok(_repair) = repairs.try_acquire_owned() {
                        let _ = timeout(MEDIA_DEADLINE, serve_history(db, connection)).await;
                    }
                }
                group_activity::PROTOCOL | group_activity::TIMED_PROTOCOL => {
                    let _ = timeout(DEADLINE, group_activity::accept(db, connection)).await;
                }
                GROUP | LARGE_GROUP => {
                    let Ok(_inflight) = crate::runtime::admit() else {
                        return;
                    };
                    if let Ok(_group) = group_slots.try_acquire_owned() {
                        let _ = timeout(MEDIA_DEADLINE, serve_group_history(db, connection)).await;
                    }
                }
                ACTIVITY | PUBLIC_ACTIVITY | MAP_ACTIVITY | SOCIAL_ACTIVITY | RICH_ACTIVITY
                | TIMED_ACTIVITY | MULTI_ACTIVITY | PNG_ACTIVITY | CAPTION_ACTIVITY
                | MENTION_EDIT | BIO_ACTIVITY | VOICE_TRANSCRIPT => {
                    let _ = timeout(DEADLINE, receive_activity(db, connection)).await;
                }
                contact::PROTOCOL | contact::GROUP_PROTOCOL => {
                    // After authentication a slow invitation must not hold
                    // a delivery slot. Close excess connections without a
                    // rejection response so legitimate polls can back off.
                    drop(slot);
                    let Ok(_contact) = contacts.try_acquire_owned() else {
                        return;
                    };
                    let Some(_admission) = contact_limits::admit(local, connection.remote_id())
                    else {
                        return;
                    };
                    let _ =
                        timeout(contact_limits::DEADLINE, contact::accept(db, connection)).await;
                }
                device::PROTOCOL | device::WAKE_PROTOCOL => {
                    // Long-lived device connections must not occupy the slots
                    // needed for incoming messages from other nodes.
                    drop(slot);
                    // Long waits must never consume the ordinary request slots.
                    let watch = connection.alpn() == device::WAKE_PROTOCOL;
                    let pool = if watch { watchers } else { devices };
                    if let Ok(_device) = pool.try_acquire_owned() {
                        let mut db = db;
                        if !watch {
                            db.observer = Some(owner);
                        }
                        let _ = device::serve_iroh(db, connection).await;
                    }
                }
                _ => (),
            }
        });
    }
}

async fn serve_group_history(db: Shared, connection: Connection) -> Result<()> {
    let peer = connection.remote_id();
    let (mut send, mut recv) = connection.accept_bi().await?;
    let hello: groups::Hello = serde_json::from_slice(&recv.read_to_end(4096).await?)?;
    let group = hello.group.clone();
    let large = peer_protocol(connection.alpn()) == LARGE_GROUP;
    let summary = db
        .run(move |s| {
            if !large && hello.joins() {
                ensure!(!s.group_has_large_files(&hello.group)?);
            }
            s.group_summary(peer, &hello)
        })
        .await?;
    send.write_all(&serde_json::to_vec(&summary)?).await?;
    send.finish()?;
    if !matches!(summary, groups::Summary::Done) {
        let (mut send, mut recv) = connection.accept_bi().await?;
        let batch = serde_json::from_slice(&recv.read_to_end(groups::MAX_RESPONSE).await?)?;
        let (group, batch, transfer) = db
            .with_store(move |s| {
                let transfer = s.check_group_file(&group, peer, &batch)?;
                ensure!(transfer.is_none() || large);
                Ok((group, batch, transfer))
            })
            .await?;
        let complete = match transfer {
            Some(file) => receive_file(&db, &connection, file).await?,
            None => true,
        };
        if complete {
            let accepted = db
                .run(move |s| s.receive_group(&group, peer, batch))
                .await?;
            send.write_all(if accepted { b"ui" } else { b"ok" }).await?;
        } else {
            send.write_all(b"+").await?;
        }
        send.finish()?;
    }
    connection.closed().await;
    Ok(())
}

async fn exchange_group(
    db: Shared,
    endpoint: &Endpoint,
    relay: Relays,
    job: &groups::Job,
    stage: &mut &'static str,
) -> Result<bool> {
    let peer = job.peer;
    // An offline peer can return while a stale connection is still trying
    // to establish a route. Only a real media transfer needs the longer
    // deadline. Release this job for retry after the normal control timeout.
    let (connection, summary) = timeout(DEADLINE, async {
        let connection = connect_peer(endpoint, relay.address(peer), &[LARGE_GROUP, GROUP]).await?;
        ensure!(connection.remote_id() == peer);
        *stage = "summary";
        let (mut send, mut recv) = connection.open_bi().await?;
        // A connection attempt may outlive a cancellation, retirement or leave.
        let id = job.id;
        ensure!(db.run(move |s| s.group_job_active(id)).await?);
        send.write_all(&serde_json::to_vec(&job.hello)?).await?;
        send.finish()?;
        let summary: groups::Summary = serde_json::from_slice(&recv.read_to_end(65536).await?)?;
        Ok::<_, anyhow::Error>((connection, summary))
    })
    .await??;
    *stage = "batch";
    let more = if matches!(summary, groups::Summary::Done) {
        ensure!(job.hello.is_signal());
        false
    } else {
        ensure!(!job.hello.is_signal());
        let g = job.hello.group.clone();
        let large = peer_protocol(connection.alpn()) == LARGE_GROUP;
        let (batch, more) = db
            .run(move |s| {
                if !large {
                    ensure!(!s.group_has_large_files(&g)?);
                }
                s.group_batch(&g, peer, summary)
            })
            .await?;
        let authored = batch.authored_through(endpoint.id());
        let bytes = serde_json::to_vec(&batch)?;
        ensure!(bytes.len() <= groups::MAX_RESPONSE);
        let (mut send, mut recv) = connection.open_bi().await?;
        send.write_all(&bytes).await?;
        send.finish()?;
        if let Some(file) = batch.transfer(&job.hello.group)?
            && !send_file(&db, &connection, file).await?
        {
            ensure!(recv.read_to_end(2).await? == b"+");
            connection.close(0u32.into(), b"next page");
            return Ok(true);
        }
        let reply = recv.read_to_end(2).await?;
        let accepted = reply == b"ui";
        ensure!(reply == b"ok" || (accepted && batch.expects_ui_receipt()));
        if let Some(request) = batch.ui_request() {
            let group = job.hello.group.clone();
            // Wake the actor's paired devices after committing an accepted tap.
            db.run(move |s| s.ui_delivered(&group, request, accepted))
                .await?;
            true
        } else if let Some((grant, sequence)) = authored {
            let g = job.hello.group.clone();
            let confirming = db
                .run(move |s| s.group_stored(&g, peer, grant, sequence))
                .await?;
            more || confirming
        } else {
            more
        }
    };
    connection.close(0u32.into(), b"stored");
    Ok(more)
}

// A peer can go offline while our own relay is healthy. After repeated
// handshake timeouts, ask Iroh to re-check interfaces and routes, without
// rebinding the identity or disturbing other sessions. Share the cooldown
// across all direct and group workers on this endpoint. No extra polling.
#[derive(Clone, Default)]
struct RouteRecovery(Arc<std::sync::Mutex<Option<Instant>>>);

impl RouteRecovery {
    fn claim(&self, now: Instant) -> bool {
        let mut last = self.0.lock().unwrap();
        if last.is_some_and(|t| now.duration_since(t) < Duration::from_secs(120)) {
            return false;
        }
        *last = Some(now);
        true
    }

    async fn rescan(&self, endpoint: &Endpoint) {
        if self.claim(Instant::now()) {
            let _ = timeout(Duration::from_secs(1), endpoint.network_change()).await;
        }
    }
}

fn relay_connected(endpoint: &Endpoint) -> bool {
    endpoint
        .home_relay_status()
        .get()
        .iter()
        .any(|s| s.is_connected())
}

fn timed_out<T>(result: &Result<Result<T>, tokio::time::error::Elapsed>) -> bool {
    match result {
        Err(_) => true,
        Ok(Err(error)) => error.chain().any(|cause| {
            cause.is::<tokio::time::error::Elapsed>()
                || matches!(
                    cause.downcast_ref::<iroh::endpoint::ConnectionError>(),
                    Some(iroh::endpoint::ConnectionError::TimedOut)
                )
        }),
        Ok(Ok(_)) => false,
    }
}

#[cfg(test)]
pub(crate) async fn dispatch_groups(db: Shared, endpoint: Endpoint, relay: Relays) -> Result<()> {
    group_workers(db, endpoint, relay, RouteRecovery::default()).await
}

async fn group_workers(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    recovery: RouteRecovery,
) -> Result<()> {
    // A single ten-person group must still reach its last online peer
    // while connection attempts to the others time out.
    const CONCURRENCY: usize = 12;
    db.with_store(|s| s.reset_group_jobs()).await?;
    let mut active = HashSet::new();
    let mut workers = JoinSet::<(groups::Job, Option<bool>)>::new();
    let mut tick = interval(Duration::from_millis(200));
    let mut cleanup = interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = cleanup.tick() => db.run(|s| s.expire_group_seats()).await?,
            Some(done) = workers.join_next() => {
                let (job, result) = done?;
                active.remove(&job.id);
                // Scheduling metadata is invisible to devices.
                db.with_store(move |s| s.finish_group_job(job,result)).await?;
            },
            _ = tick.tick(), if active.len() < CONCURRENCY => {
                for job in db.run(|s| s.group_jobs()).await? {
                    if active.len() == CONCURRENCY { break; }
                    if !active.insert(job.id) {continue;}
                    let (db, ep, relay) = (db.clone(), endpoint.clone(), relay.clone());
                    let recovery = recovery.clone();
                    workers.spawn(async move {
                        let mut stage = "connect";
                        let exchange = exchange_group(db, &ep, relay, &job, &mut stage);
                        let result = timeout(MEDIA_DEADLINE, exchange).await;
                        let expired = timed_out(&result);
                        let result = result.ok().and_then(Result::ok);
                        if result.is_none() {
                            let failures = job.failures + 1;
                            if failures >= 3 && expired && stage == "connect" {
                                recovery.rescan(&ep).await;
                            }
                            if failures == 3 || (failures >= 8 && (failures as u64).is_power_of_two()) {
                                let reason = if expired { "timeout" } else { "error" };
                                let home = relay_connected(&ep);
                                eprintln!("Group sync stalled stage={stage} reason={reason} home_relay_connected={home} failures={failures}. Retrying.");
                            }
                        } else if job.failures >= 3 {
                            eprintln!("Group sync resumed retries={}", job.failures);
                        }
                        (job, result)
                    });
                }
            }
        }
    }
}

// A group storage failure must not take down the account's DM workers.
async fn run_groups(db: Shared, endpoint: Endpoint, relay: Relays, recovery: RouteRecovery) -> ! {
    loop {
        if group_workers(
            db.clone(),
            endpoint.clone(),
            relay.clone(),
            recovery.clone(),
        )
        .await
        .is_err()
        {
            eprintln!("Group delivery unavailable, retrying");
        }
        sleep(Duration::from_secs(5)).await;
    }
}

fn legacy_preview(protocol: &[u8]) -> LegacyPreview {
    match protocol {
        MAP_REPAIR | MAP_ACTIVITY => LegacyPreview::Maps,
        SOCIAL_REPAIR | SOCIAL_ACTIVITY => LegacyPreview::Social,
        REPAIR | ACTIVITY => LegacyPreview::Text,
        _ => LegacyPreview::Rich,
    }
}

async fn serve_history(db: Shared, connection: Connection) -> Result<()> {
    let peer = connection.remote_id();
    ensure!(db.run(move |s| s.trusted(peer)).await?, "unknown peer");
    let (mut send, mut recv) = connection.accept_bi().await?;
    let protocol = peer_protocol(connection.alpn());
    let tip = serde_json::from_slice(&recv.read_to_end(512).await?)?;
    let mut batch = db.run(move |s| s.repair_batch(peer, tip)).await?;
    if matches!(
        protocol,
        MEDIA_REPAIR | SOCIAL_REPAIR | MAP_REPAIR | PUBLIC_REPAIR
    ) {
        batch.media = Some(crate::store::peer_media::MediaSupport::local());
    } else if protocol != MENTION_REPAIR {
        batch.strip_mentions();
    }
    if protocol != PUBLIC_REPAIR {
        batch.downgrade_previews(legacy_preview(protocol));
    }
    let transfer = batch.transfer()?;
    ensure!(
        transfer.is_none()
            || matches!(
                protocol,
                LARGE_REPAIR
                    | MENTION_REPAIR
                    | MEDIA_REPAIR
                    | SOCIAL_REPAIR
                    | MAP_REPAIR
                    | PUBLIC_REPAIR
            )
    );
    send.write_all(&serde_json::to_vec(&batch)?).await?;
    send.finish()?;
    if let Some(file) = transfer {
        send_file(&db, &connection, file).await?;
    }
    connection.closed().await;
    Ok(())
}

async fn fetch_history(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    peer: EndpointId,
) -> Result<bool> {
    let tip = db.run(move |s| s.received_tip(peer)).await?;
    let addr = relay.address(peer);
    let connection = connect_peer(
        &endpoint,
        addr,
        &[
            PUBLIC_REPAIR,
            MAP_REPAIR,
            SOCIAL_REPAIR,
            MEDIA_REPAIR,
            MENTION_REPAIR,
            LARGE_REPAIR,
            RICH_REPAIR,
            REPAIR,
        ],
    )
    .await?;
    ensure!(connection.remote_id() == peer, "wrong endpoint");
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&serde_json::to_vec(&tip)?).await?;
    send.finish()?;
    let batch: repair::Batch =
        serde_json::from_slice(&recv.read_to_end(repair::MAX_RESPONSE).await?)?;
    ensure!(
        batch.media.is_none()
            || matches!(
                peer_protocol(connection.alpn()),
                MEDIA_REPAIR | SOCIAL_REPAIR | MAP_REPAIR | PUBLIC_REPAIR
            )
    );
    if let Some(file) = batch.transfer()? {
        ensure!(matches!(
            peer_protocol(connection.alpn()),
            LARGE_REPAIR
                | MENTION_REPAIR
                | MEDIA_REPAIR
                | SOCIAL_REPAIR
                | MAP_REPAIR
                | PUBLIC_REPAIR
        ));
        if !receive_file(&db, &connection, file).await? {
            connection.close(0u32.into(), b"next page");
            return Ok(true);
        }
    }
    connection.close(0u32.into(), b"received");
    db.run(move |s| s.apply_repair(peer, batch)).await
}

// Check on restart even if neither side sends again. A rejected live frame
// signals an immediate check; the slow sweep also catches an offline peer
// returning later. A separate bounded pool keeps old peers and large
// repairs away from delivery and receipt slots. Give each peer a page per turn.
async fn dispatch_repairs(db: Shared, endpoint: Endpoint, relay: Relays) -> Result<()> {
    let mut queue = VecDeque::new();
    let mut active = HashSet::new();
    let mut workers = JoinSet::new();
    let mut tick = interval(Duration::from_millis(500));
    let mut sweep_at = Instant::now();
    let mut startup = true;
    loop {
        tokio::select! {
            Some(done) = workers.join_next() => {
                let (peer, more) = done?;
                if more {
                    queue.push_back(peer);
                } else {
                    active.remove(&peer);
                }
            }
            _ = tick.tick() => {
                let sweep = Instant::now() >= sweep_at;
                if sweep {
                    let seconds = if startup { 5 } else { 300 + getrandom::u32().unwrap_or(0) as u64 % 60 };
                    startup = false;
                    sweep_at = Instant::now() + Duration::from_secs(seconds);
                }
                for peer in db.run(move |s| s.repair_targets(sweep)).await? {
                    if active.insert(peer) {
                        queue.push_back(peer);
                    }
                }
            }
        }
        while workers.len() < 4 {
            let Some(peer) = queue.pop_front() else { break };
            let job = fetch_history(db.clone(), endpoint.clone(), relay.clone(), peer);
            workers.spawn(async move {
                (
                    peer,
                    matches!(timeout(MEDIA_DEADLINE, job).await, Ok(Ok(true))),
                )
            });
        }
    }
}

// Only fixed labels may reach the log. Transport errors and peer-provided
// responses can contain identifying information or untrusted text.
struct DeliveryAttempt {
    stage: &'static str,
    clip: bool,
}

async fn deliver(
    db: &Shared,
    endpoint: &Endpoint,
    relay: &Relays,
    peer: EndpointId,
    attempt: &mut DeliveryAttempt,
) -> Result<Option<Uuid>> {
    let addr = relay.address(peer);
    // Don't tie up a delivery slot for a full media transfer deadline when
    // the peer is offline. Only an established transfer needs that long.
    let connection = timeout(
        DEADLINE,
        connect_peer(endpoint, addr, &[MENTION_DIRECT, LARGE_DIRECT, PROTOCOL]),
    )
    .await??;
    ensure!(connection.remote_id() == peer, "wrong endpoint");
    attempt.stage = "stream";
    let (mut send, mut recv) = connection.open_bi().await?;
    // Opening the connection may take seconds. Re-read the outbox after
    // connecting so an offline retraction replaces the unsent original.
    attempt.stage = "outbox";
    let (wire, mentions) = db
        .run(move |s| s.pending_delivery(peer))
        .await?
        .ok_or_else(|| anyhow::anyhow!("outbox closed"))?;
    let (header, _) = split_event(&wire)?;
    #[derive(Deserialize)]
    struct Envelope {
        sender: EndpointId,
        recipient: EndpointId,
        id: Uuid,
        image: Option<images::Dimensions>,
    }
    let event: Envelope = serde_json::from_slice(header)?;
    ensure!(
        event.recipient == peer && event.sender == endpoint.id(),
        "invalid outbox entry"
    );
    attempt.clip = event.image.is_some_and(|image| image.is_clip());
    attempt.stage = "upload";
    log_path(&connection);
    let transfer = Transfer::direct(&wire)?;
    ensure!(
        transfer.is_none()
            || matches!(
                peer_protocol(connection.alpn()),
                LARGE_DIRECT | MENTION_DIRECT
            )
    );
    if peer_protocol(connection.alpn()) == MENTION_DIRECT {
        let spans = mentions.as_deref().unwrap_or_default().as_bytes();
        ensure!(spans.len() <= MAX_MENTIONS);
        send.write_all(&u16::try_from(spans.len())?.to_le_bytes())
            .await?;
        if !spans.is_empty() {
            send.write_all(spans).await?;
        }
    }
    send.write_all(&wire).await?;
    send.finish()?;
    if let Some(file) = transfer
        && !send_file(db, &connection, file).await?
    {
        ensure!(recv.read_to_end(4).await? == b"more");
        connection.close(0u32.into(), b"next page");
        return Ok(None);
    }
    attempt.stage = "awaiting_storage";
    let response = recv.read_to_end(1024).await?;
    attempt.stage = "verify_receipt";
    let stored: Stored = serde_json::from_slice(&response)?;
    ensure!(
        stored.id == event.id && stored.digest == digest(&wire),
        "invalid receipt"
    );
    connection.close(0u32.into(), b"stored");
    Ok(Some(stored.id))
}

// Exactly one sender per pending recipient. A stalled contact cannot hold up
// other chats. A process crash forgets backoff, but never the queued event.
async fn send_queue(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    peer: EndpointId,
    slots: Arc<Semaphore>,
    recovery: RouteRecovery,
) -> Result<()> {
    let mut delay = 1u64;
    let mut failures = 0u64;
    let mut next_report = Instant::now();
    // Correlate a stall and its recovery without logging stable identifiers.
    let mut stall = None;
    while db.run(move |s| s.has_pending(peer)).await? {
        let slot = slots.acquire().await?;
        let mut attempt = DeliveryAttempt {
            stage: "connect",
            clip: false,
        };
        let result = timeout(
            MEDIA_DEADLINE,
            deliver(&db, &endpoint, &relay, peer, &mut attempt),
        )
        .await;
        drop(slot);
        if let Ok(Ok(id)) = result {
            let Some(id) = id else {
                delay = 1;
                continue;
            };
            db.run(move |s| s.delivered(id)).await?;
            if let Some(tag) = stall.take() {
                eprintln!("DM storage confirmed stall={tag:08x} retries={failures}");
            }
            failures = 0;
            delay = 1;
        } else {
            failures += 1;
            let expired = timed_out(&result);
            if failures >= 3 && expired && attempt.stage == "connect" {
                recovery.rescan(&endpoint).await;
            }
            if failures >= 3 && (stall.is_none() || Instant::now() >= next_report) {
                let tag = stall.get_or_insert_with(|| getrandom::u32().unwrap_or(0));
                let reason = if expired { "timeout" } else { "error" };
                let home = relay_connected(&endpoint);
                let hint = if attempt.clip {
                    " Check that the recipient node supports GIFs and video (0.22.0+)."
                } else {
                    ""
                };
                eprintln!(
                    "DM delivery stalled stall={tag:08x} stage={} reason={reason} home_relay_connected={home} failures={failures}. Retrying in order.{hint}",
                    attempt.stage
                );
                next_report = Instant::now() + Duration::from_secs(300);
            }
            let jitter = getrandom::u32().unwrap_or(0) as u64 % 500;
            let backoff = Duration::from_millis(delay * 1000 + jitter);
            if expired && attempt.stage == "connect" && !relay_connected(&endpoint) {
                // A newly connected home relay can unblock the queue early.
                let _ = timeout(backoff, endpoint.online()).await;
            } else {
                sleep(backoff).await;
            }
            delay = (delay * 2).min(16);
        }
    }
    Ok(())
}

async fn receive_activity(db: Shared, connection: Connection) -> Result<()> {
    let peer = connection.remote_id();
    let transcript = connection.alpn() == VOICE_TRANSCRIPT;
    ensure!(
        db.run(move |s| if transcript {
            s.can_receive_transcripts(peer)
        } else {
            s.knows_peer(peer)
        })
        .await?,
        "unknown peer"
    );
    let (mut send, mut recv) = connection.accept_bi().await?;
    let wire = recv.read_to_end(MAX_HEADER).await?;
    if transcript {
        let record = serde_json::from_slice(&wire)?;
        db.run(move |s| s.receive_transcript(peer, record)).await?;
    } else {
        let update = serde_json::from_slice(&wire)?;
        db.run(move |s| s.receive_activity(peer, update)).await?;
    }
    send.write_all(&digest(&wire)).await?;
    send.finish()?;
    connection.closed().await;
    Ok(())
}

// Legacy peers reject unknown activity fields. Separate frames, workers and
// retry timers let receipts, reactions and typing continue during upgrades.
#[derive(Clone, Copy)]
enum ActivityQueue {
    Standard,
    Captions,
    Names,
    Bios,
    Presence,
    Previews,
    Edits,
    Transcripts,
    Deletes,
}

async fn send_activity(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    peer: EndpointId,
    queue: ActivityQueue,
) -> Result<()> {
    let addr = relay.address(peer);
    // A legacy peer must never mistake a caption vote for a photo vote.
    let protocols: &[&[u8]] = match queue {
        ActivityQueue::Transcripts => &[VOICE_TRANSCRIPT, ATTACHMENTS],
        ActivityQueue::Edits => &[MENTION_EDIT, ACTIVITY],
        ActivityQueue::Standard => &[MULTI_ACTIVITY, PNG_ACTIVITY, TIMED_ACTIVITY, ACTIVITY],
        ActivityQueue::Captions => &[MULTI_ACTIVITY, CAPTION_ACTIVITY],
        ActivityQueue::Bios => &[BIO_ACTIVITY],
        ActivityQueue::Previews => &[
            PUBLIC_ACTIVITY,
            MAP_ACTIVITY,
            SOCIAL_ACTIVITY,
            RICH_ACTIVITY,
            ACTIVITY,
        ],
        _ => &[ACTIVITY],
    };
    let connection = connect_peer(&endpoint, addr, protocols).await?;
    ensure!(connection.remote_id() == peer, "wrong peer");
    let protocol = peer_protocol(connection.alpn());
    if matches!(queue, ActivityQueue::Transcripts) {
        if protocol == ATTACHMENTS {
            connection.close(0u32.into(), b"unsupported");
            return db.run(move |s| s.park_transcripts(peer)).await;
        }
        ensure!(connection.alpn() == VOICE_TRANSCRIPT);
        if let Some((generation, record)) = db.run(move |s| s.next_transcript(peer)).await? {
            send_activity_frame(connection, serde_json::to_vec(&record)?).await?;
            db.run(move |s| s.transcript_ack(peer, generation)).await?;
        }
        return Ok(());
    }
    let png = matches!(protocol, PNG_ACTIVITY | MULTI_ACTIVITY);
    let Some(mut update) = db
        .run(move |s| match queue {
            ActivityQueue::Standard => s.next_activity_for(peer, png),
            ActivityQueue::Captions => s.next_caption_reactions(peer),
            ActivityQueue::Names => s.next_name(peer),
            ActivityQueue::Bios => s.next_bio(peer),
            ActivityQueue::Presence => s.next_presence(peer),
            ActivityQueue::Previews => s.next_previews(peer),
            ActivityQueue::Edits => s.next_edit(peer),
            ActivityQueue::Transcripts => unreachable!(),
            ActivityQueue::Deletes => s.next_delete(peer),
        })
        .await?
    else {
        return Ok(());
    };
    if protocol != MENTION_EDIT {
        update.strip_mentions();
    }
    if protocol != MULTI_ACTIVITY {
        update.strip_reaction_sets();
    }
    if !matches!(protocol, TIMED_ACTIVITY | PNG_ACTIVITY | MULTI_ACTIVITY) {
        update.strip_read_times();
    }
    let wire = if matches!(queue, ActivityQueue::Previews) && protocol != PUBLIC_ACTIVITY {
        let Some(wire) = update.compatible_preview_wire(legacy_preview(protocol))? else {
            // Keep the card locally for future repair, but don't block later
            // previews or send an empty update to the authenticated peer.
            connection.close(0u32.into(), b"unsupported preview");
            return db.run(move |s| s.activity_sent(peer, update)).await;
        };
        wire
    } else {
        serde_json::to_vec(&update)?
    };
    send_activity_frame(connection, wire).await?;
    db.run(move |s| s.activity_sent(peer, update)).await
}

async fn send_activity_frame(connection: Connection, wire: Vec<u8>) -> Result<()> {
    ensure!(wire.len() <= MAX_HEADER);
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&wire).await?;
    send.finish()?;
    ensure!(
        recv.read_to_end(32).await? == digest(&wire),
        "activity not acknowledged"
    );
    connection.close(0u32.into(), b"acknowledged");
    Ok(())
}

const ACTIVITY_SLOTS: usize = 16;

// A renewal replaces the pending set in the store. Keep unsent contacts at
// the front across renewals, and never cache a lease or a trust decision here.
#[derive(Default)]
struct PresenceDispatch {
    ready: VecDeque<EndpointId>,
    starts: VecDeque<Instant>,
}

impl PresenceDispatch {
    fn refresh(
        &mut self,
        mut waiting: HashSet<EndpointId>,
        active: &HashSet<EndpointId>,
        retries: &HashMap<EndpointId, (Instant, u64)>,
        now: Instant,
    ) {
        waiting.retain(|peer| {
            !active.contains(peer) && retries.get(peer).is_none_or(|(at, _)| *at <= now)
        });
        self.ready.retain(|peer| waiting.remove(peer));
        self.ready.extend(waiting);
    }

    fn refill(
        &mut self,
        active: &mut HashSet<EndpointId>,
        now: Instant,
        mut start: impl FnMut(EndpointId),
    ) -> Option<Instant> {
        while active.len() < ACTIVITY_SLOTS && !self.ready.is_empty() {
            // Also bound fast handshakes/failures to 16 starts per rolling
            // 100 ms. At that ceiling 1,000 contacts fit in one 12 s renewal.
            if self.starts.len() == ACTIVITY_SLOTS {
                let next = self.starts[0] + Duration::from_millis(100);
                if now < next {
                    return Some(next);
                }
                self.starts.pop_front();
            }
            let peer = self.ready.pop_front().unwrap();
            self.starts.push_back(now);
            active.insert(peer);
            start(peer);
        }
        None
    }
}

// Keep ephemeral activity and receipt retries independent of message queues.
async fn dispatch_activity(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    queue: ActivityQueue,
) -> Result<()> {
    let mut workers = JoinSet::<(EndpointId, bool)>::new();
    let mut active = HashSet::new();
    let mut retries = HashMap::<EndpointId, (Instant, u64)>::new();
    let mut tick = interval(Duration::from_millis(300));
    // The presence worker sleeps entirely while idle. Foreground changes
    // wake it immediately. Only expiry and CLI revocation need a timer.
    let wake = if matches!(queue, ActivityQueue::Presence) {
        Some(db.with_store(|s| Ok(s.presence_wake())).await?)
    } else {
        None
    };
    let mut idle = false;
    let mut presence = PresenceDispatch::default();
    let mut poll_at = Instant::now();
    let spawn = |workers: &mut JoinSet<_>, peer| {
        let job = send_activity(db.clone(), endpoint.clone(), relay.clone(), peer, queue);
        workers.spawn(async move {
            let result = timeout(Duration::from_secs(4), job).await;
            (peer, matches!(result, Ok(Ok(()))))
        });
    };
    loop {
        let refill_at = wake.as_ref().and_then(|_| {
            presence.refill(&mut active, Instant::now(), |peer| {
                spawn(&mut workers, peer)
            })
        });
        tokio::select! {
            Some(done) = workers.join_next() => {
                let (peer, success) = done?;
                active.remove(&peer);
                if success {
                    retries.remove(&peer);
                } else {
                    // An offline contact should not tie up an activity slot.
                    // Upgrades and deletion notices may wait days.
                    let cap = if !matches!(queue, ActivityQueue::Standard) || db.run(|s| s.is_deleted()).await? { 300 } else { 5 };
                    let delay = retries.get(&peer).map_or(5, |(_, old)| (old * 2).min(cap));
                    retries.insert(peer, (Instant::now() + Duration::from_secs(delay), delay));
                }
            }
            _ = tokio::time::sleep_until(refill_at.unwrap_or(poll_at)), if refill_at.is_some() => {}
            _ = async {
                if let Some(signal) = &wake {
                    if idle { signal.notified().await; }
                    else { let _ = tokio::time::timeout_at(poll_at, signal.notified()).await; }
                } else {
                    tick.tick().await;
                }
            } => {
                if wake.is_some() {
                    // Expiry explicitly notifies devices. A private last-seen
                    // checkpoint must not invalidate every device's sync.
                    let (waiting, sleeping) = db.poll_presence().await?;
                    idle = sleeping;
                    let now = Instant::now();
                    // Refill and completion must not postpone expiry or revocation.
                    poll_at = now + Duration::from_secs(2);
                    retries.retain(|peer, _| waiting.contains(peer));
                    presence.refresh(waiting, &active, &retries, now);
                    continue;
                }
                let waiting = db.run(move |s| match queue {
                    ActivityQueue::Standard => s.waiting_activity(),
                    ActivityQueue::Captions => s.waiting_caption_reactions(),
                    ActivityQueue::Names => s.waiting_names(),
                    ActivityQueue::Bios => s.waiting_bios(),
                    ActivityQueue::Presence => unreachable!(),
                    ActivityQueue::Previews => s.waiting_previews(),
                    ActivityQueue::Edits => s.waiting_edits(),
                    ActivityQueue::Transcripts => s.waiting_transcripts(),
                    ActivityQueue::Deletes => s.waiting_deletes(),
                }).await?;
                retries.retain(|peer, _| waiting.contains(peer));
                for peer in waiting {
                    if active.len() >= ACTIVITY_SLOTS { break }
                    if retries.get(&peer).is_some_and(|(at, _)| *at > Instant::now()) { continue }
                    if active.insert(peer) {
                        spawn(&mut workers, peer);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[test]
fn call_alpn_is_peer_only_with_no_legacy_alias() {
    let call = crate::store::calls::peer::PROTOCOL;
    let alias = b"codename/calls/1";
    assert_eq!(peer_alpns(&[call]), vec![call.to_vec()]);
    assert_eq!(
        peer_alpns(&[observation::PROTOCOL]),
        vec![observation::PROTOCOL.to_vec()]
    );
    assert_eq!(peer_protocol(alias), alias);
    for devices in [false, true] {
        let names = inbound_alpns(MediaWrites::LargeVideo, devices, true);
        assert!(names.contains(&call.to_vec()));
        assert!(names.contains(&crate::store::calls::peer::MEDIA_PROTOCOL.to_vec()));
        assert!(names.contains(&crate::store::calls::peer::RINGBACK_PROTOCOL.to_vec()));
        assert!(!names.contains(&b"codename/calls/3".to_vec()));
        assert!(!names.contains(&b"codename/calls/2".to_vec()));
        assert!(!names.contains(&alias.to_vec()));
        assert_eq!(names.contains(&device::PROTOCOL.to_vec()), devices);
        assert_eq!(names.contains(&observation::PROTOCOL.to_vec()), devices);
        assert!(!names.contains(&b"codename/voice-observe/1".to_vec()));
        assert_eq!(names.contains(&device::WAKE_PROTOCOL.to_vec()), devices);
    }
}

#[cfg(test)]
#[test]
fn presence_dispatch_refills_fairly_across_large_renewals() {
    let start = Instant::now();
    let mut now = start;
    let mut queue = PresenceDispatch::default();
    let mut active = HashSet::new();
    let mut sent = Vec::new();
    let mut contacts: HashSet<_> = (0_u32..1025)
        .map(|i| SecretKey::from_bytes(&digest(&i.to_le_bytes())).public())
        .collect();
    let offline = *contacts.iter().next().unwrap();
    let retry_at = start + Duration::from_secs(10);
    let retries = HashMap::from([(offline, (retry_at, 10))]);
    queue.refresh(contacts.clone(), &active, &retries, now);
    queue.refill(&mut active, now, |peer| sent.push(peer));
    assert_eq!(sent.len(), 16);
    active.remove(&sent[0]);
    // A fast failure frees a slot but must not bypass the start rate.
    now = queue.refill(&mut active, now, |_| panic!()).unwrap();
    assert_eq!(now, start + Duration::from_millis(100));
    queue.refill(&mut active, now, |peer| sent.push(peer));
    assert_eq!(sent.len(), 17);
    assert_eq!(active.len(), 16);

    // Two overlapping renewals must not send the first contacts twice
    // before reaching the tail, or duplicate in-flight work.
    for _ in 0..2 {
        queue.refresh(contacts.clone(), &active, &retries, now);
    }
    while sent.len() < 1024 {
        active.clear();
        now += Duration::from_millis(100);
        assert!(now < retry_at);
        queue.refill(&mut active, now, |peer| sent.push(peer));
        assert!(active.len() <= 16);
    }
    contacts.remove(&offline);
    assert_eq!(
        sent[..1024].iter().copied().collect::<HashSet<_>>(),
        contacts
    );
    assert_eq!(&sent[1024..], &[sent[0]]);
    // Supersede any queued renewals and permit the expired retry.
    active.clear();
    queue.refresh(HashSet::from([offline]), &active, &retries, retry_at);
    let mut retried = Vec::new();
    queue.refill(&mut active, retry_at, |peer| retried.push(peer));
    assert_eq!(retried, vec![offline]);
}

// An inbound relay can disappear between Iroh's periodic latency probes.
// Rotate the listener without restarting the endpoint or changing identity.
// The grace period covers normal reconnects, including the initial probe.
async fn watch_relay(endpoint: &Endpoint, relays: &Relays) {
    let urls = relays.urls();
    if urls.len() == 1 {
        return std::future::pending().await;
    }
    let mut status = endpoint.home_relay_status();
    let mut current = 0;
    loop {
        if status.get().iter().any(|s| s.is_connected()) {
            if status.updated().await.is_err() {
                return;
            }
            continue;
        }
        sleep(Duration::from_secs(4)).await;
        if status.get().iter().any(|s| s.is_connected()) {
            continue;
        }
        let next = (current + 1) % urls.len();
        // Preserve QUIC address discovery on the backup relay too.
        let config = iroh::RelayConfig::from(urls[next].clone());
        endpoint
            .insert_relay(urls[next].clone(), Arc::new(config))
            .await;
        endpoint.remove_relay(&urls[current]).await;
        current = next;
    }
}

pub async fn dispatch(db: Shared, endpoint: Endpoint, relay: Relays) -> Result<()> {
    let recovery = RouteRecovery::default();
    tokio::select! {
        _=watch_relay(&endpoint, &relay)=>anyhow::bail!("relay monitor stopped"),
        _=group_activity::dispatch(db.clone(),endpoint.clone(),relay.clone())=>unreachable!(),
        _=run_groups(db.clone(),endpoint.clone(),relay.clone(),recovery.clone())=>unreachable!(),
        result=dispatch_repairs(db.clone(),endpoint.clone(),relay.clone())=>result,
        _=crate::store::push::dispatch(db.clone())=>unreachable!(),
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Standard)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Captions)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Names)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Bios)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Presence)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Previews)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Edits)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Transcripts)=>result,
        result=dispatch_activity(db.clone(),endpoint.clone(),relay.clone(),ActivityQueue::Deletes)=>result,
        result=dispatch_messages(db,endpoint.clone(),relay.clone(),recovery.clone())=>result,
    }
}

async fn dispatch_messages(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    recovery: RouteRecovery,
) -> Result<()> {
    let slots = Arc::new(Semaphore::new(16));
    let mut active = HashSet::new();
    let mut workers = JoinSet::new();
    let mut tick = interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            Some(done)=workers.join_next()=>{
                let peer=done?;
                active.remove(&peer);
            },
            _=tick.tick()=>{
                for peer in db.run(|s|s.waiting()).await? {
                    if active.insert(peer) {
                        let task=send_queue(db.clone(),endpoint.clone(),relay.clone(),peer,slots.clone(),recovery.clone());
                        workers.spawn(async move {
                            if task.await.is_err() {eprintln!("Outbox storage unavailable");}
                            peer
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "federation_caption_test.rs"]
mod caption_test;

#[test]
fn peers_on_one_endpoint_share_a_route_rescan_budget() {
    let groups = RouteRecovery::default();
    let direct = groups.clone();
    let now = Instant::now();
    assert!(groups.claim(now));
    assert!(!direct.claim(now + Duration::from_secs(119)));
    assert!(direct.claim(now + Duration::from_secs(120)));
    assert!(RouteRecovery::default().claim(now));
}

#[tokio::test]
async fn offline_dm_releases_delivery_slot_then_resumes_without_restart() -> Result<()> {
    use crate::store::Store;
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let server = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", server.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    let root = tempfile::tempdir()?;
    let mut author = Store::open(&root.path().join("a"), Some("Author"))?;
    let reader = Store::open(&root.path().join("b"), Some("Reader"))?;
    let peer = reader.account.id;
    author.peer(peer, "Reader")?;
    reader.peer(author.account.id, "Author")?;
    author.submit(peer, Uuid::new_v4(), "queued".into(), None)?;
    let src = bind(author.key.clone(), relays.clone(), false).await?;
    timeout(DEADLINE, src.online()).await?;
    let db = Shared::new(author);
    let slots = Arc::new(Semaphore::new(1));
    let sender = tokio::spawn(send_queue(
        db.clone(),
        src.clone(),
        relays.clone(),
        peer,
        slots.clone(),
        RouteRecovery::default(),
    ));
    timeout(Duration::from_secs(3), async {
        while slots.available_permits() != 0 {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    // An unrelated recipient can claim the slot after the control deadline
    // while the original message remains queued for an authenticated receipt.
    let slot = timeout(DEADLINE + Duration::from_secs(2), slots.acquire()).await??;
    assert!(db.run(move |s| s.has_pending(peer)).await?);
    let dst = bind(reader.key.clone(), relays, false).await?;
    let listener = tokio::spawn(listen(Shared::new(reader), dst.clone()));
    timeout(DEADLINE, dst.online()).await?;
    drop(slot);
    timeout(DEADLINE, sender).await???;
    assert!(!db.run(move |s| s.has_pending(peer)).await?);
    listener.abort();
    tokio::join!(src.close(), dst.close());
    server.shutdown().await?;
    Ok(())
}

#[cfg(test)]
#[path = "federation_file_tests.rs"]
mod file_tests;

#[cfg(test)]
#[path = "large_boundary.rs"]
mod large_boundary;
