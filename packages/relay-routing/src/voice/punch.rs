//! Optional simultaneous dial for accepted peers advertising WAN candidates.
//! No discovery, relay, audio or alternate session on the reverse dial.
use super::*;

const PROBE: &[u8] = b"pepper/voice-punch/1";

impl VoiceEndpoint {
    /// Keep every validated IP for the canonical call, including same-LAN
    /// routes. Only a confirmed observation of our own socket can enable a
    /// reverse probe. Remote candidates are untrusted, even after consent.
    pub async fn connect_observed(
        self,
        role: Role,
        approved_peer: EndpointId,
        candidates: EndpointAddr,
    ) -> Result<VoiceSession> {
        self.validate(approved_peer, &candidates)?;
        let Some(peer) = self
            .observed_wan
            .get()
            .and_then(|_| reverse_targets(&candidates, self.loopback))
        else {
            return self.connect(role, approved_peer, candidates).await;
        };
        let endpoint = self.endpoint.clone();
        let canonical = self.connect(role, approved_peer, candidates);
        tokio::pin!(canonical);
        // A non-listening ALPN prevents a second media connection. The caller
        // refuses the reverse connection. Only the ordinary, authenticated caller
        // dial can carry data. Both futures are dropped together on hangup.
        let probe = async {
            match role {
                Role::Caller => {
                    if let Some(incoming) = endpoint.accept().await {
                        incoming.refuse();
                    }
                }
                Role::Answerer => {
                    if let Ok(conn) = endpoint.connect(peer, PROBE).await {
                        conn.close(0u32.into(), b"");
                    }
                }
            }
        };
        tokio::select! {
            biased;
            () = probe => canonical.await,
            session = &mut canonical => session,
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
