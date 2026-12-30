//! Address discovery for individual calls and joined group pairs. Iroh 1.7.0 binds
//! transports once. After an IP-only bind, inserting entries into the empty
//! RelayMap triggers same-socket QUIC address discovery without creating a
//! relay sender or receiver. Keep this invariant tested when upgrading Iroh.
use super::*;
use iroh::{RelayConfig, Watcher};
use std::sync::Arc;

// Iroh 1.7 can hold successful IPv4 results until its 3s probe timeout
// while another family is silent. Return immediately on earlier reports.
const WAIT: Duration = Duration::from_millis(3600);

pub(super) struct Discovery {
    pub(super) offer: EndpointAddr,
    pub(super) reflexive: Vec<SocketAddr>,
}

impl VoiceEndpoint {
    /// Pass the locally configured rendezvous set, never peer-supplied URLs.
    /// Call once with a fresh socket after consent and before owner observation.
    /// Timeout or blocked UDP leaves ordinary direct setup available.
    pub async fn discover(mut self, observers: &crate::Relays) -> Self {
        if self.loopback || self.discovery.is_some() || self.observation_started {
            return self;
        }
        let local = self.addr();
        if local.addrs.is_empty() {
            return self;
        }
        let configs = observers
            .urls()
            .iter()
            .filter(|url| url.scheme() == "https")
            .take(2)
            .cloned()
            .map(RelayConfig::from)
            .collect::<Vec<_>>();
        let deadline = self.expires.min(Instant::now() + WAIT);
        let reflexive = discover(&self.endpoint, configs, deadline, &self.observed_socket)
            .await
            .into_iter()
            .filter(|addr| usable(addr, false) && punch::wan(addr))
            .collect::<Vec<_>>();
        // Snapshot before signaling. Do not publish inferred ports, late
        // reports, or addresses learned after a network change on this handle.
        let mut offer = EndpointAddr::new(local.id);
        for addr in reflexive.iter().chain(local.ip_addrs()) {
            if offer.addrs.len() == MAX_CANDIDATES {
                break;
            }
            offer = offer.with_ip_addr(*addr);
        }
        self.discovery = Some(Discovery { offer, reflexive });
        self
    }

    /// Whether an authenticated address-discovery service saw a usable WAN
    /// candidate for this socket. This does not guarantee peer reachability.
    pub fn has_reflexive_candidate(&self) -> bool {
        self.discovery
            .as_ref()
            .is_some_and(|d| !d.reflexive.is_empty())
    }
}

async fn discover(
    ep: &Endpoint,
    configs: Vec<RelayConfig>,
    deadline: Instant,
    observed: &std::sync::OnceLock<()>,
) -> Vec<SocketAddr> {
    if configs.is_empty() {
        return Vec::new();
    }
    let mut urls = Vec::new();
    for config in configs {
        urls.push(config.url.clone());
        ep.insert_relay(config.url.clone(), Arc::new(config)).await;
    }
    let result = timeout_at(deadline, ep.net_report().initialized()).await;
    // Stop future discovery rounds. The underlying QAD keepalive may live
    // until this call endpoint closes. It cannot carry streams or datagrams.
    for url in urls {
        ep.remove_relay(&url).await;
    }
    let Ok(report) = result else {
        return Vec::new();
    };
    // A varying port is unsuitable for signaling, but this socket can
    // still initiate an outbound handshake to a reachable pinned peer.
    let v4 = report
        .global_v4
        .filter(|_| report.udp_v4)
        .map(SocketAddr::V4);
    let v6 = report
        .global_v6
        .filter(|_| report.udp_v6)
        .map(SocketAddr::V6);
    if [v4, v6]
        .into_iter()
        .flatten()
        .any(|a| usable(&a, false) && punch::wan(&a))
    {
        let _ = observed.set(());
    }
    [
        v4.filter(|_| report.mapping_varies_by_dest_ipv4 != Some(true)),
        v6.filter(|_| report.mapping_varies_by_dest_ipv6 != Some(true)),
    ]
    .into_iter()
    .flatten()
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    use iroh_relay::{
        RelayConfig, RelayQuicConfig,
        server::{
            CertConfig, QuicConfig, RelayConfig as RelayServer, RelayUrls, Server, ServerConfig,
            TlsConfig, testing,
        },
        tls::CaTlsConfig,
    };
    use std::net::Ipv4Addr;
    use tokio::time::timeout;

    #[tokio::test]
    async fn same_socket_qad_without_relay() {
        let (certs, server_config) = testing::self_signed_tls_certs_and_config();
        let addr = (Ipv4Addr::LOCALHOST, 0);
        let https = std::net::TcpListener::bind(addr).unwrap();
        let url: iroh::RelayUrl = format!("https://{}", https.local_addr().unwrap())
            .parse()
            .unwrap();
        let mut relay = RelayServer::new(addr);
        relay.tls = Some(
            TlsConfig::from_https_listener(https, CertConfig::Manual { server_config }).unwrap(),
        );
        relay.relay_urls = Some(RelayUrls::new([url.clone()]).unwrap());
        let mut config = ServerConfig::default();
        config.relay = Some(relay);
        config.quic = Some(QuicConfig::new(addr));
        let server = Server::spawn(config).await.unwrap();
        let observer = RelayConfig::new(
            url.clone(),
            Some(RelayQuicConfig::new(server.quic_addr().unwrap().port())),
        );
        let tls = CaTlsConfig::custom_roots(certs);
        let ep = VoiceEndpoint::builder()
            .ca_tls_config(tls.clone())
            .clear_ip_transports()
            .bind_addr(addr)
            .unwrap()
            .bind()
            .await
            .unwrap();
        let start = Instant::now();
        let reported = discover(
            &ep,
            vec![observer.clone()],
            start + WAIT,
            &Default::default(),
        )
        .await;
        assert_eq!(reported, ep.bound_sockets());
        eprintln!("QAD matched media socket in {:?}", start.elapsed());

        // Positive control: the test relay really accepts relay-only peers.
        let remote = Endpoint::builder(presets::Minimal)
            .ca_tls_config(tls)
            .clear_ip_transports()
            .relay_mode(RelayMode::custom([url.clone()]))
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await
            .unwrap();
        timeout(Duration::from_secs(3), remote.online())
            .await
            .unwrap();
        let target = EndpointAddr::new(remote.id()).with_relay_url(url.clone());
        // Even a deliberately injected relay-only address must fail while
        // the QAD configuration is present and after a network change.
        ep.insert_relay(url.clone(), Arc::new(observer)).await;
        ep.network_change().await;
        let (outgoing, incoming) = tokio::join!(
            timeout(Duration::from_millis(500), ep.connect(target, ALPN)),
            timeout(Duration::from_millis(500), remote.accept())
        );
        assert!(!matches!(outgoing, Ok(Ok(_))));
        assert!(incoming.is_err());
        remote.close().await;
        assert!(ep.home_relay_status().get().is_empty());
        assert_eq!(ep.metrics().socket.relay_conns_success.get(), 0);
        assert_eq!(ep.metrics().socket.relay_conns_failed.get(), 0);
        assert_eq!(ep.metrics().socket.send_relay.get(), 0);
        ep.remove_relay(&url).await;
        ep.close().await;
        server.shutdown().await.unwrap();
    }
}
