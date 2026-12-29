//! Simultaneous direct setup. The logical caller elects one connection
//! regardless of which side initiated the winning QUIC handshake.
use super::*;

impl VoiceEndpoint {
    /// Only local verified observation enables simultaneous setup. The
    /// answerer dials only public high ports from accepted signaling.
    pub async fn connect_observed(
        self,
        role: Role,
        approved_peer: EndpointId,
        candidates: EndpointAddr,
    ) -> Result<VoiceSession> {
        let simultaneous = self.has_verified_observation();
        self.setup(role, approved_peer, candidates, simultaneous)
            .await
    }

    pub fn has_verified_observation(&self) -> bool {
        self.observed_socket.get().is_some()
    }

    pub(super) async fn establish(
        &self,
        role: Role,
        peer: EndpointAddr,
        simultaneous: bool,
    ) -> Result<Connection> {
        let id = peer.id;
        match role {
            Role::Caller => {
                let outgoing = self.handshake(id, Some(peer));
                // Elect only after peer ID, ALPN and datagram capability
                // checks. Open exactly one call-binding stream on the winner.
                let winner = if simultaneous {
                    first_valid(outgoing, self.handshake(id, None)).await?
                } else {
                    outgoing.await?
                };
                self.bind_connection(role, winner).await
            }
            Role::Answerer => {
                // A completed handshake alone is insufficient: the caller
                // might choose the other socket. Wait for its binding.
                let accept = |target| async move {
                    let conn = self.handshake(id, target).await?;
                    self.bind_connection(role, conn).await
                };
                if simultaneous && let Some(public) = reverse_targets(&peer, self.loopback) {
                    first_valid(accept(None), accept(Some(public))).await
                } else {
                    accept(None).await
                }
            }
        }
    }
}

// Refusal by an older peer or a failed alternate must not kill the original
// attempt. Both futures still share the outer timeout and cancellation.
async fn first_valid(
    primary: impl Future<Output = Result<Connection>>,
    alternate: impl Future<Output = Result<Connection>>,
) -> Result<Connection> {
    tokio::pin!(primary, alternate);
    tokio::select! {
        biased;
        result = &mut primary => match result {
            Ok(conn) => Ok(conn),
            Err(error) => alternate.await.map_err(|_|error),
        },
        result = &mut alternate => match result {
            Ok(conn) => Ok(conn),
            Err(_) => primary.await,
        }
    }
}

// The reverse dial must never mutate the canonical address set.
fn reverse_targets(candidates: &EndpointAddr, loopback: bool) -> Option<EndpointAddr> {
    let mut targets = candidates.clone();
    targets
        .addrs
        .retain(|a| matches!(a, TransportAddr::Ip(addr) if loopback || wan(addr)));
    (!targets.addrs.is_empty()).then_some(targets)
}

// After usable() has rejected loopback, link-local, multicast, unspecified,
// mapped and scoped IPs, exclude LAN, shared, documentation, transition and
// reserved ranges. Only high UDP ports can receive peer-directed probes.
pub(super) fn wan(addr: &SocketAddr) -> bool {
    if addr.port() < 1024 {
        return false;
    }
    match addr.ip() {
        std::net::IpAddr::V4(ip) => {
            !ip.is_private()
                && !ip.is_documentation()
                && !matches!(
                    ip.octets(),
                    [0 | 240..=255, ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18..=19, ..]
                )
        }
        std::net::IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&first)
                && !matches!(
                    (first, second),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::timeout;

    #[test]
    fn filters_non_wan_probe_targets() {
        // Synthetic range representatives only. These are never dialed.
        for ip in [
            [10, 0, 0, 2],
            [172, 16, 0, 1],
            [192, 168, 0, 2],
            [100, 64, 0, 1],
        ] {
            assert!(!wan(&SocketAddr::from((ip, 1234))));
        }
        let ula = SocketAddr::from(([0xfc00, 0, 0, 0, 0, 0, 0, 1], 1234));
        assert!(!wan(&ula));
        for address in [
            "0.1.2.3:1234",
            "1.1.1.1:53",
            "[64:ff9b::a00:1]:1234",
            "[2002:7f00:1::1]:1234",
            "[2001:db8::1]:1234",
        ] {
            assert!(!wan(&address.parse().unwrap()));
        }
        for address in ["1.1.1.1:1234", "[2606:4700:4700::1111]:1234"] {
            assert!(wan(&address.parse().unwrap()));
        }
    }

    #[tokio::test]
    async fn lan_candidates_remain_canonical_without_enabling_reverse_dials() -> Result<()> {
        let bind = || VoiceEndpoint::bind_loopback("123456781234423481230123456789ab", 1, SETUP);
        let caller = bind().await?;
        let answerer = bind().await?;
        let a = caller.addr();
        let b = answerer.addr();
        let mixed = a.clone().with_ip_addr("127.0.0.1:0".parse().unwrap());
        let invalid = bind()
            .await?
            .connect_observed(Role::Answerer, a.id, mixed)
            .await;
        assert!(matches!(invalid, Err(e) if e.kind() == ErrorKind::InvalidInput));

        // Exercise production filtering without sending to any external IP.
        let lan = EndpointAddr::new(a.id).with_ip_addr(([192, 168, 0, 2], 1234).into());
        assert!(reverse_targets(&lan, false).is_none());
        let public = "1.1.1.1:1234".parse().unwrap();
        let mixed = lan.with_ip_addr(public);
        assert_eq!(
            reverse_targets(&mixed, false),
            Some(EndpointAddr::new(a.id).with_ip_addr(public))
        );
        assert_eq!(mixed.addrs.len(), 2);

        // Loopback targets would qualify in test mode, but this socket has
        // no authenticated observation. It must wait silently for the caller.
        let initiate = async {
            assert!(
                timeout(Duration::from_millis(100), caller.endpoint.accept())
                    .await
                    .is_err()
            );
            caller.connect_observed(Role::Caller, b.id, b).await
        };
        let (a, b) =
            tokio::try_join!(initiate, answerer.connect_observed(Role::Answerer, a.id, a))?;
        a.send(b"local")?;
        assert_eq!(b.recv().await?, b"local");
        tokio::join!(a.close(), b.close());
        Ok(())
    }
}
