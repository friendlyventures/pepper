use super::*;
use iroh::Watcher;
use tokio::time::timeout;

const ID: &str = "12345678-1234-4234-8123-0123456789ab";
const LIFE: Duration = Duration::from_secs(5);

async fn local() -> Result<VoiceEndpoint> {
    VoiceEndpoint::bind_loopback(ID, 1, LIFE).await
}

async fn pair(a: VoiceEndpoint, b: VoiceEndpoint) -> Result<(VoiceSession, VoiceSession)> {
    let caller = a.addr();
    let answerer = b.addr();
    tokio::try_join!(
        a.connect(Role::Caller, answerer.id, answerer),
        b.connect(Role::Answerer, caller.id, caller),
    )
}

#[tokio::test]
async fn carries_pcm_in_both_directions_and_stops_on_close() -> Result<()> {
    let a = VoiceEndpoint::bind_loopback("123456781234423481230123456789AB", 1, LIFE).await?;
    let (a, b) = pair(a, local().await?).await?;
    // One synthetic 20 ms, 16 kHz signed little-endian mono test tone.
    let frame: Vec<u8> = (0..320)
        .flat_map(|i| {
            (((i as f32 * std::f32::consts::TAU / 32.).sin() * 4096.) as i16).to_le_bytes()
        })
        .collect();
    for (sender, receiver) in [(&a, &b), (&b, &a)] {
        assert!(
            sender
                .endpoint
                .endpoint
                .home_relay_status()
                .get()
                .is_empty()
        );
        let paths = sender.connection.paths();
        assert!(paths.iter().any(|p| p.is_selected()));
        assert!(
            paths
                .iter()
                .all(|p| matches!(p.remote_addr(), TransportAddr::Ip(ip) if ip.ip().is_loopback()))
        );
        sender.send(&frame)?;
        assert_eq!(receiver.recv().await?, frame);
    }
    assert!(a.send(&[]).is_err());
    assert!(a.send(&[0; MAX_FRAME + 1]).is_err());
    // A faulty peer bypassing our send guard must not feed the decoder.
    b.connection
        .send_datagram(vec![1; MAX_FRAME + 1].into())
        .unwrap();
    assert_eq!(a.recv().await.unwrap_err().kind(), ErrorKind::InvalidData);
    a.send(&[2; MAX_FRAME])?;
    assert_eq!(b.recv().await?, [2; MAX_FRAME]);
    let (received, ()) = tokio::join!(b.recv(), a.close());
    assert_eq!(received.unwrap_err().kind(), ErrorKind::NotConnected);
    assert!(a.send(&frame).is_err());
    b.close().await;
    Ok(())
}

#[test]
fn network_mode_rejects_local_only_and_non_unicast_candidates() {
    for ip in [
        "127.0.0.1:9000",
        "[::1]:9000",
        "[::ffff:127.0.0.1]:9000",
        "0.0.0.0:9000",
        "255.255.255.255:9000",
        "169.254.1.2:9000",
        "[fe80::1234]:9000",
        "[ff02::1]:9000",
    ] {
        assert!(!usable(&ip.parse().unwrap(), false));
    }
    for candidate in [
        SocketAddr::from(([192, 168, 1, 5], 9000)),
        "[2001:db8::1234]:9000".parse().unwrap(),
    ] {
        assert!(usable(&candidate, false));
        assert!(!usable(&candidate, true));
    }
}

#[tokio::test]
async fn rejects_unapproved_addresses_before_dial() -> Result<()> {
    let peer = local().await?.addr();
    let relay: iroh::RelayUrl = "http://127.0.0.1:1".parse().unwrap();
    let mut many = EndpointAddr::new(peer.id);
    for port in 1..=MAX_CANDIDATES + 1 {
        many = many.with_ip_addr(([127, 0, 0, 1], port as u16).into());
    }
    for candidate in [
        EndpointAddr::new(peer.id),
        EndpointAddr::new(peer.id).with_relay_url(relay.clone()),
        peer.clone().with_relay_url(relay),
        peer.clone().with_ip_addr(([127, 0, 0, 1], 0).into()),
        many,
        local().await?.addr(),
    ] {
        let connect = local().await?.connect(Role::Caller, peer.id, candidate);
        assert!(matches!(connect.await, Err(e) if e.kind() == ErrorKind::InvalidInput));
    }
    Ok(())
}

#[tokio::test]
async fn rejects_another_call_generation_or_device() -> Result<()> {
    for (id, generation) in [("000000001234423481230123456789AB", 1), (ID, 2)] {
        let other = VoiceEndpoint::bind_loopback(id, generation, LIFE).await?;
        assert!(
            matches!(pair(other, local().await?).await, Err(e) if e.kind() == ErrorKind::PermissionDenied)
        );
    }
    assert!(binding(ID, 0).is_err());
    assert!(binding("123456781234423481230123456789aX", 1).is_err());
    let approved = local().await?.addr();
    let other = local().await?;
    let b = local().await?;
    let target = b.addr();
    let (outbound, inbound) = tokio::join!(
        other.connect(Role::Caller, target.id, target),
        b.connect(Role::Answerer, approved.id, approved)
    );
    assert!(outbound.is_err());
    assert!(matches!(inbound, Err(e) if e.kind() == ErrorKind::PermissionDenied));
    Ok(())
}

#[tokio::test]
async fn cancellation_and_expiry_close_idle_endpoints() -> Result<()> {
    let a = local().await?;
    let peer = local().await?.addr();
    let closed = a.endpoint.closed();
    let waiting = a.connect(Role::Answerer, peer.id, peer);
    assert!(timeout(Duration::from_millis(10), waiting).await.is_err());
    timeout(Duration::from_secs(1), closed).await.unwrap();

    let short = VoiceEndpoint::bind_loopback(ID, 1, Duration::from_millis(500)).await?;
    let (a, b) = pair(short, local().await?).await?;
    assert_eq!(a.recv().await.unwrap_err().kind(), ErrorKind::TimedOut);
    assert!(a.send(&[1]).is_err());
    timeout(Duration::from_secs(1), a.endpoint.endpoint.closed())
        .await
        .unwrap();
    assert!(a.endpoint.addr().addrs.is_empty());
    b.close().await;
    Ok(())
}
