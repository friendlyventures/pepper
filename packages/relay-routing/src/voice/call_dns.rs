//! Local IPv6 interfaces can exist without any route to a QAD observer.
//! In that case Iroh 1.7 can hold working IPv4 results for three seconds.
//! Limit the route check to the stock voice observers, leaving the IPv6
//! socket and every other DNS answer alone (including local LAN routes).
//! A connected UDP socket selects a route without sending a datagram.
use iroh::dns::{BoxIter, DNS_TIMEOUT, DnsError, DnsResolver, Resolver, TxtRecordData};
use std::{
    io::ErrorKind,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, UdpSocket},
    pin::Pin,
};

#[derive(Default, Debug)]
struct CallDns(DnsResolver);

pub(super) fn resolver() -> DnsResolver {
    DnsResolver::custom(CallDns::default())
}

type Lookup<T> = Pin<Box<dyn Future<Output = Result<BoxIter<T>, DnsError>> + Send>>;

impl Resolver for CallDns {
    fn lookup_ipv4(&self, host: String) -> Lookup<Ipv4Addr> {
        let dns = self.0.clone();
        Box::pin(async move {
            let ips = dns.lookup_ipv4(host, DNS_TIMEOUT).await?;
            Ok(Box::new(ips.filter_map(|ip| {
                if let IpAddr::V4(v) = ip {
                    Some(v)
                } else {
                    None
                }
            })) as BoxIter<_>)
        })
    }

    fn lookup_ipv6(&self, host: String) -> Lookup<Ipv6Addr> {
        let dns = self.0.clone();
        Box::pin(async move {
            let vetted = crate::Relays::default()
                .urls()
                .iter()
                .any(|url| url.host_str() == Some(&host));
            let ips = dns.lookup_ipv6(host, DNS_TIMEOUT).await?;
            Ok(Box::new(ips.filter_map(move |ip| match ip {
                IpAddr::V6(v) if !vetted || routed(v) => Some(v),
                _ => None,
            })) as BoxIter<_>)
        })
    }

    fn lookup_txt(&self, host: String) -> Lookup<TxtRecordData> {
        let dns = self.0.clone();
        Box::pin(async move {
            Ok(Box::new(
                dns.lookup_txt(host, DNS_TIMEOUT)
                    .await?
                    .collect::<Vec<_>>()
                    .into_iter(),
            ) as BoxIter<_>)
        })
    }

    fn clear_cache(&self) {
        self.0.clear_cache();
    }

    fn reset(&self) -> Box<dyn Resolver> {
        Box::<Self>::default()
    }
}

fn routed(ip: Ipv6Addr) -> bool {
    let Ok(socket) = UdpSocket::bind((Ipv6Addr::UNSPECIFIED, 0)) else {
        return true;
    };
    keep(socket.connect((ip, iroh::defaults::DEFAULT_RELAY_QUIC_PORT)))
}

// macOS reports EHOSTUNREACH for an absent outbound route. Leave
// ambiguous errors to Iroh since an unsuccessful check is not conclusive.
fn keep(route: std::io::Result<()>) -> bool {
    !matches!(route,Err(e) if matches!(e.kind(),ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_filter_preserves_dual_stack_and_uncertain_results() {
        assert!(keep(Ok(())));
        for kind in [
            ErrorKind::PermissionDenied,
            ErrorKind::TimedOut,
            ErrorKind::AddrNotAvailable,
        ] {
            assert!(keep(Err(kind.into())));
        }
        for kind in [ErrorKind::HostUnreachable, ErrorKind::NetworkUnreachable] {
            assert!(!keep(Err(kind.into())));
        }
    }
}
