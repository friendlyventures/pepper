//! Encrypted QUIC datagrams enter here after Iroh packetization. No IP transport.
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayUrl, SecretKey, TransportAddr,
    endpoint::{
        Builder, presets,
        transports::{CustomEndpoint, CustomSender, CustomTransport, RecvInfo, Transmit},
    },
};
use iroh_base::CustomAddr;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex, OnceLock},
    task::{Context, Poll, ready},
    time::Duration,
};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep_until},
};

const KIND: u64 = 0x7065706c6162;
fn addr(id: EndpointId) -> CustomAddr {
    CustomAddr::from((KIND, &id.as_bytes()[..]))
}

// Address book for the unmodified native device client, including fresh
// endpoints created by its retry path. No production rendezvous addresses.
#[derive(Clone, Copy)]
pub struct Relays;
impl Relays {
    pub fn urls(&self) -> &[RelayUrl] {
        &[]
    }
    pub fn address(&self, peer: EndpointId) -> EndpointAddr {
        EndpointAddr::from_parts(peer, [TransportAddr::Custom(addr(peer))])
    }
}

pub fn endpoint_builder() -> Builder {
    endpoint(SecretKey::generate())
}

pub fn endpoint(key: SecretKey) -> Builder {
    Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .clear_relay_transports()
        .add_custom_transport(Arc::new(Port(addr(key.public()))))
        .secret_key(key)
}

#[derive(Debug, Clone)]
struct Port(CustomAddr);
type Datagram = (CustomAddr, Vec<u8>);

#[derive(Debug)]
struct Socket {
    port: Port,
    addrs: n0_watcher::Watchable<Vec<CustomAddr>>,
    rx: mpsc::Receiver<Datagram>,
}

impl CustomTransport for Port {
    fn bind(&self) -> io::Result<Box<dyn CustomEndpoint>> {
        let (tx, rx) = mpsc::channel(1024);
        assert!(net().ports.insert(self.0.clone(), tx).is_none());
        Ok(Box::new(Socket {
            port: self.clone(),
            addrs: n0_watcher::Watchable::new(vec![self.0.clone()]),
            rx,
        }))
    }
}
impl CustomEndpoint for Socket {
    fn watch_local_addrs(&self) -> n0_watcher::Direct<Vec<CustomAddr>> {
        self.addrs.watch()
    }
    fn create_sender(&self) -> Arc<dyn CustomSender> {
        Arc::new(self.port.clone())
    }
    fn poll_recv(
        &mut self,
        cx: &mut Context<'_>,
        bufs: &mut [io::IoSliceMut<'_>],
        metas: &mut [noq_udp::RecvMeta],
        infos: &mut [RecvInfo],
    ) -> Poll<io::Result<usize>> {
        if bufs.is_empty() {
            return Poll::Ready(Ok(0));
        }
        let (src, bytes) = ready!(self.rx.poll_recv(cx)).expect("network active");
        bufs[0][..bytes.len()].copy_from_slice(&bytes);
        metas[0].len = bytes.len();
        metas[0].stride = bytes.len();
        infos[0] = RecvInfo::new(src, Some(self.port.0.clone()));
        Poll::Ready(Ok(1))
    }
}

#[derive(Default)]
struct Stats {
    sent: u64,
    delivered: u64,
    bytes: u64,
    loss: u64,
    queue: u64,
    outage: u64,
}
impl Stats {
    fn report(&self) -> Value {
        json!({"sent":self.sent, "delivered":self.delivered,"bytes":self.bytes,
            "loss":self.loss,"queue":self.queue,"outage":self.outage})
    }
}

struct Direction {
    kbps: u64,
    free: Instant,
    stats: Stats,
    line: mpsc::Sender<(Instant, CustomAddr, Datagram)>,
}

struct Network {
    home: CustomAddr,
    ports: HashMap<CustomAddr, mpsc::Sender<Datagram>>,
    links: [Direction; 2],
    one_way: u64,
    jitter: u64,
    period: u64,
    burst: u64,
    blocked: [bool; 2],
    retired: Vec<CustomAddr>,
}

// One test process per profile. Every connection on Alice's device shares
// the same bottleneck in each direction, including parallel media streams.
static NETWORK: OnceLock<Mutex<Network>> = OnceLock::new();
fn net() -> std::sync::MutexGuard<'static, Network> {
    NETWORK.get().expect("install first").lock().unwrap()
}

pub fn install(profile: &str, home: EndpointId) {
    let (rates, one_way, jitter, period, burst) = match profile {
        "clean" => ([100_000, 100_000], 2, 0, 0, 0),
        "slow" => ([384, 768], 75, 5, 0, 0),
        "high-latency" => ([4000, 8000], 500, 10, 0, 0),
        "mobile" => ([1600, 5000], 55, 20, 50, 1),
        "burst" => ([3000, 6000], 40, 10, 100, 4),
        "handoff" => ([2500, 8000], 38, 8, 0, 0),
        _ => panic!("unknown profile"),
    };
    let links = std::array::from_fn(|index| {
        let (line, mut rx) = mpsc::channel::<(Instant, CustomAddr, Datagram)>(1024);
        tokio::spawn(async move {
            while let Some((at, dst, packet)) = rx.recv().await {
                sleep_until(at).await;
                let mut n = net();
                if n.blocked[index]
                    || n.retired
                        .contains(if index == 0 { &packet.0 } else { &dst })
                {
                    n.links[index].stats.outage += 1;
                } else if let Some(dest) = n.ports.get(&dst) {
                    let len = packet.1.len();
                    match dest.try_send(packet) {
                        Ok(()) => {
                            n.links[index].stats.delivered += 1;
                            n.links[index].stats.bytes += len as u64;
                        }
                        Err(mpsc::error::TrySendError::Full(_)) => n.links[index].stats.queue += 1,
                        Err(mpsc::error::TrySendError::Closed(_)) => (),
                    }
                }
            }
        });
        Direction {
            kbps: rates[index],
            free: Instant::now(),
            stats: Stats::default(),
            line,
        }
    });
    assert!(
        NETWORK
            .set(Mutex::new(Network {
                home: addr(home),
                ports: HashMap::new(),
                links,
                one_way,
                jitter,
                period,
                burst,
                blocked: [false; 2],
                retired: vec![],
            }))
            .is_ok()
    );
}

pub fn block(up: bool, down: bool) {
    net().blocked = [up, down];
}

pub fn handoff() {
    let mut n = net();
    n.retired = n.ports.keys().cloned().collect();
    n.blocked = [false, false];
}

pub fn report() -> Value {
    let n = net();
    json!({"up":n.links[0].stats.report(), "down":n.links[1].stats.report(),
        "endpoints":n.ports.len(), "kbps":[n.links[0].kbps,n.links[1].kbps],
        "base_rtt_ms":2*n.one_way,"jitter_ms":n.jitter})
}

impl CustomSender for Port {
    fn is_valid_send_addr(&self, dst: &CustomAddr) -> bool {
        dst.id() == KIND
    }
    fn poll_send(
        &self,
        _: &mut Context<'_>,
        dst: &CustomAddr,
        src: Option<&CustomAddr>,
        tx: &Transmit<'_>,
    ) -> Poll<io::Result<()>> {
        let n = &mut *net();
        if !self.is_valid_send_addr(dst)
            || src.is_some_and(|s| *s != self.0)
            || !n.ports.contains_key(dst)
        {
            return Poll::Ready(Err(io::ErrorKind::PermissionDenied.into()));
        }
        let packet = (self.0.clone(), tx.contents.to_vec());
        if self.0 != n.home && *dst != n.home {
            // Bob's independent device leg is the unimpaired observer.
            let _ = n.ports[dst].try_send(packet);
            return Poll::Ready(Ok(()));
        }
        let index = usize::from(self.0 == n.home);
        let link = &mut n.links[index];
        let now = Instant::now();
        let stats = &mut link.stats;
        stats.sent += 1;
        if n.blocked[index] || n.retired.contains(if index == 0 { &self.0 } else { dst }) {
            stats.outage += 1;
        } else if link.free > now + Duration::from_millis(250) {
            stats.queue += 1;
        } else {
            // Serialize bytes + UDP/IPv4 overhead before propagation and loss.
            let ns = (tx.contents.len() as u64 + 28) * 8_000_000 / link.kbps;
            link.free = link.free.max(now) + Duration::from_nanos(ns);
            if n.period > 0 && (stats.sent + 29 + 17 * index as u64) % n.period < n.burst {
                stats.loss += 1;
            } else {
                let spread = (stats.sent * 7919 + 31 * index as u64) % (2 * n.jitter + 1);
                let due = link.free + Duration::from_millis(n.one_way + spread - n.jitter);
                if link.line.try_send((due, dst.clone(), packet)).is_err() {
                    stats.queue += 1;
                }
            }
        }
        Poll::Ready(Ok(()))
    }
}
