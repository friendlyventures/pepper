//! Each encrypted inner QUIC packet is one outer unreliable datagram.
//! No fragment reassembly, address lookup, or user-controlled destination.
use super::*;
use iroh::endpoint::transports::{
    CustomEndpoint, CustomSender, CustomTransport, RecvInfo, Transmit,
};
use iroh_base::CustomAddr;
use std::{
    fmt,
    io::{self, IoSliceMut},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll, ready},
};

const KIND: u64 = 0x706570706572;

fn label(id: EndpointId) -> CustomAddr {
    CustomAddr::from((KIND, &id.as_bytes()[..]))
}

pub(super) fn destination(id: EndpointId) -> EndpointAddr {
    EndpointAddr::from_parts(id, [TransportAddr::Custom(label(id))])
}

#[derive(Clone)]
struct Link {
    local: CustomAddr,
    remote: CustomAddr,
    leg: Connection,
}

impl fmt::Debug for Link {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Private voice leg")
    }
}

impl CustomSender for Link {
    fn is_valid_send_addr(&self, addr: &CustomAddr) -> bool {
        addr == &self.remote
    }

    fn poll_send(
        &self,
        _: &mut Context<'_>,
        dst: &CustomAddr,
        src: Option<&CustomAddr>,
        tx: &Transmit<'_>,
    ) -> Poll<io::Result<()>> {
        if !self.is_valid_send_addr(dst) || src.is_some_and(|a| *a != self.local) {
            return Poll::Ready(Err(io::ErrorKind::PermissionDenied.into()));
        }
        if tx.contents.len() > INNER_MTU
            || self.leg.max_datagram_size().unwrap_or_default() < INNER_MTU
        {
            return Poll::Ready(Err(io::ErrorKind::InvalidData.into()));
        }
        Poll::Ready(
            self.leg
                .send_datagram(tx.contents.to_vec().into())
                .map_err(|_| io::ErrorKind::NotConnected.into()),
        )
    }
}

type Read = Pin<Box<dyn Future<Output = Option<Vec<u8>>> + Send + Sync>>;

fn read(leg: Connection) -> Read {
    Box::pin(async move { leg.read_datagram().await.ok().map(|data| data.to_vec()) })
}

struct Socket {
    link: Link,
    addresses: n0_watcher::Watchable<Vec<CustomAddr>>,
    next: Read,
}

impl fmt::Debug for Socket {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Private voice socket")
    }
}

impl CustomTransport for Link {
    fn bind(&self) -> io::Result<Box<dyn CustomEndpoint>> {
        Ok(Box::new(Socket {
            link: self.clone(),
            addresses: n0_watcher::Watchable::new(vec![self.local.clone()]),
            next: read(self.leg.clone()),
        }))
    }
}

impl CustomEndpoint for Socket {
    fn watch_local_addrs(&self) -> n0_watcher::Direct<Vec<CustomAddr>> {
        self.addresses.watch()
    }

    fn create_sender(&self) -> Arc<dyn CustomSender> {
        Arc::new(self.link.clone())
    }

    fn poll_recv(
        &mut self,
        cx: &mut Context<'_>,
        bufs: &mut [IoSliceMut<'_>],
        metas: &mut [noq_udp::RecvMeta],
        infos: &mut [RecvInfo],
    ) -> Poll<io::Result<usize>> {
        if bufs.is_empty() {
            return Poll::Ready(Ok(0));
        }
        let Some(data) = ready!(self.next.as_mut().poll(cx)) else {
            // The leg-close watcher also closes the inner endpoint.
            self.next = Box::pin(std::future::pending());
            return Poll::Pending;
        };
        self.next = read(self.link.leg.clone());
        if data.is_empty() || data.len() > bufs[0].len().min(INNER_MTU) {
            return Poll::Ready(Err(io::ErrorKind::InvalidData.into()));
        }
        bufs[0][..data.len()].copy_from_slice(&data);
        metas[0].len = data.len();
        metas[0].stride = data.len();
        infos[0] = RecvInfo::new(self.link.remote.clone(), Some(self.link.local.clone()));
        Poll::Ready(Ok(1))
    }
}

// Only the device owns this secret. The destination ID must come from the
// authenticated accepted-device mapping, independently of the forwarding home.
pub(super) async fn bind(key: SecretKey, other: EndpointId, leg: Connection) -> Result<Endpoint> {
    let link = Link {
        local: label(key.public()),
        remote: label(other),
        leg,
    };
    Endpoint::builder(presets::Minimal)
        .secret_key(key)
        .clear_ip_transports()
        .relay_mode(RelayMode::Disabled)
        .alpns(vec![ALPN.to_vec()])
        .transport_config(
            config()
                .initial_mtu(INNER_MTU as u16)
                .mtu_discovery_config(None)
                .enable_segmentation_offload(false)
                .build(),
        )
        .add_custom_transport(Arc::new(link))
        .bind()
        .await
        .map_err(|_| ErrorKind::AddrNotAvailable.into())
}
