use super::*;
use iroh::Watcher;
use tokio::{task::JoinHandle, time::timeout};

const CALL: &str = "0123456789abcdef0123456789abcdef";
const LIFE: Duration = Duration::from_secs(12);
pub(super) const CANARY: &[u8] = b"test-device-to-device-voice-plaintext";

async fn home() -> Result<(HomeListener, EndpointAddr)> {
    let (listener, addr) = HomeListener::bind_loopback(SecretKey::generate()).await?;
    assert!(listener.endpoint.home_relay_status().get().is_empty());
    Ok((listener, addr))
}

fn devices(generation: u64) -> Result<[Device; 2]> {
    let deadline = Instant::now() + LIFE;
    Ok([
        Device::new(CALL, generation, Role::Caller, deadline)?,
        Device::new(CALL, generation, Role::Answerer, deadline)?,
    ])
}

struct Call {
    a: HomeSession,
    b: HomeSession,
    revoke: oneshot::Sender<()>,
    task: JoinHandle<Result<Stop>>,
}

async fn establish(home: &HomeListener, addr: &EndpointAddr, generation: u64) -> Result<Call> {
    let [a, b] = devices(generation)?;
    let ids = [a.ids(), b.ids()];
    let grant = Grant::new(
        home.id(),
        CALL,
        generation,
        ids,
        Instant::now() + LIFE,
        128 * 1024,
    )?;
    let slot = home.admit(grant)?;
    let (revoke, cancel) = oneshot::channel();
    let task = tokio::spawn(slot.run(cancel));
    let start = Instant::now();
    let (a, b) = tokio::try_join!(
        a.connect_loopback(home.id(), addr.clone(), ids[1]),
        b.connect_loopback(home.id(), addr.clone(), ids[0]),
    )?;
    eprintln!(
        "two direct legs and encrypted session {:?}",
        start.elapsed()
    );
    for session in [&a, &b] {
        assert!(direct(&session.leg));
        let paths = session.inner.paths();
        assert!(paths.iter().any(|p| p.is_selected()));
        assert!(
            paths
                .iter()
                .all(|p| matches!(p.remote_addr(), TransportAddr::Custom(_)))
        );
    }
    Ok(Call { a, b, revoke, task })
}

#[tokio::test]
async fn independent_grants_on_one_listener() -> Result<()> {
    let (home, addr) = home().await?;
    let (first, second) = tokio::try_join!(establish(&home, &addr, 1), establish(&home, &addr, 2))?;
    let mut times = Vec::new();
    for seq in 0..100 {
        let mut packet = [seq; 192];
        packet[..CANARY.len()].copy_from_slice(CANARY);
        let start = Instant::now();
        first.a.send(&packet)?;
        let received = first.b.recv().await?;
        assert_eq!(received, packet);
        first.b.send(&received)?;
        assert_eq!(first.a.recv().await?, packet);
        times.push(start.elapsed());
    }
    times.sort_unstable();
    eprintln!("100 RTT p50 {:?} p95 {:?}", times[49], times[94]);
    let _ = first.revoke.send(());
    assert_eq!(first.task.await.unwrap()?, Stop::Cancelled);
    assert!(
        timeout(Duration::from_secs(2), first.b.recv())
            .await
            .unwrap()
            .is_err()
    );
    home.endpoint.network_change().await;
    assert!(home.endpoint.home_relay_status().get().is_empty());
    second.a.send(&[9; MAX_FRAME])?;
    assert_eq!(second.b.recv().await?, [9; MAX_FRAME]);
    second.a.close().await;
    assert_eq!(second.task.await.unwrap()?, Stop::Lost);
    home.close().await;
    Ok(())
}

#[tokio::test]
async fn no_fallback_to_mixed_or_unpinned_addresses_and_no_double_grants() -> Result<()> {
    let (home, addr) = home().await?;
    let [a, b] = devices(1)?;
    let ids = [a.ids(), b.ids()];
    let expires = Instant::now() + LIFE;
    let mixed = addr
        .clone()
        .with_relay_url("http://127.0.0.1:1".parse().unwrap());
    assert!(
        matches!(a.connect_loopback(home.id(),mixed,ids[1]).await,Err(e) if e.kind()==ErrorKind::InvalidInput)
    );
    assert!(
        matches!(b.connect_loopback(ids[0].leg,addr.clone(),ids[0]).await,Err(e) if e.kind()==ErrorKind::InvalidInput)
    );
    assert!(Grant::new(home.id(), CALL, 1, ids, Instant::now(), 1000).is_err());
    assert!(
        home.admit(Grant::new(
            home.id(),
            CALL,
            1,
            [ids[0], ids[0]],
            expires,
            1000
        )?)
        .is_err()
    );
    let foreign = Grant::new(SecretKey::generate().public(), CALL, 1, ids, expires, 1000)?;
    assert!(matches!(home.admit(foreign),Err(e) if e.kind()==ErrorKind::PermissionDenied));
    let slot = home.admit(Grant::new(home.id(), CALL, 1, ids, expires, 1000)?)?;
    assert!(
        home.admit(Grant::new(home.id(), CALL, 2, ids, expires, 1000)?)
            .is_err()
    );
    // Even a legitimate ordinary voice endpoint cannot use the home ALPN.
    let ordinary = crate::voice::VoiceEndpoint::bind_loopback(CALL, 1, LIFE).await?;
    assert!(
        timeout(
            Duration::from_secs(2),
            ordinary.connect(Role::Caller, home.id(), addr.clone()),
        )
        .await
        .unwrap()
        .is_err()
    );
    let outsider = endpoint(SecretKey::generate(), Some(([127, 0, 0, 1], 0).into())).await?;
    if let Ok(conn) = outsider.connect(addr, OUTER).await {
        timeout(Duration::from_secs(1), conn.closed())
            .await
            .unwrap();
    }
    let (revoke, cancel) = oneshot::channel();
    drop(revoke);
    assert_eq!(slot.run(cancel).await?, Stop::Cancelled);
    Ok(())
}

#[tokio::test]
async fn wrong_binding_and_wrong_end_to_end_key_fail_closed() -> Result<()> {
    let (home, addr) = home().await?;
    for generation in [1, 2] {
        let [a, b] = devices(generation)?;
        let mut peer = b.ids();
        let wrong_call = generation == 1;
        let grant = Grant::new(
            home.id(),
            CALL,
            2,
            [a.ids(), peer],
            Instant::now() + LIFE,
            128 * 1024,
        )?;
        let slot = home.admit(grant)?;
        let (_revoke, cancel) = oneshot::channel();
        let task = tokio::spawn(slot.run(cancel));
        let caller = a.ids();
        if !wrong_call {
            peer.media = SecretKey::generate().public();
        }
        let (x, y) = tokio::join!(
            a.connect_loopback(home.id(), addr.clone(), peer),
            b.connect_loopback(home.id(), addr.clone(), caller),
        );
        assert!(x.is_err() && y.is_err());
        if wrong_call {
            assert_eq!(
                task.await.unwrap().unwrap_err().kind(),
                ErrorKind::PermissionDenied
            );
        } else {
            assert_ne!(x.err().unwrap().kind(), ErrorKind::TimedOut);
            assert_eq!(
                timeout(Duration::from_secs(2), task)
                    .await
                    .unwrap()
                    .unwrap()?,
                Stop::Lost
            );
        }
    }
    Ok(())
}

#[tokio::test]
async fn idle_grant_expires_and_over_quota_route_cannot_start() -> Result<()> {
    let (home, addr) = home().await?;
    let [a, b] = devices(1)?;
    let ids = [a.ids(), b.ids()];
    let (_keep, cancel) = oneshot::channel();
    let slot = home.admit(Grant::new(
        home.id(),
        CALL,
        1,
        ids,
        Instant::now() + Duration::from_millis(50),
        128 * 1024,
    )?)?;
    assert_eq!(slot.run(cancel).await?, Stop::Expired);
    let (_keep, cancel) = oneshot::channel();
    let slot = home.admit(Grant::new(
        home.id(),
        CALL,
        1,
        ids,
        Instant::now() + LIFE,
        100,
    )?)?;
    let (reason, x, y) = tokio::join!(
        slot.run(cancel),
        a.connect_loopback(home.id(), addr.clone(), ids[1]),
        b.connect_loopback(home.id(), addr.clone(), ids[0])
    );
    assert_eq!(reason?, Stop::Quota);
    assert!(x.is_err() && y.is_err());
    Ok(())
}

#[tokio::test]
async fn insufficient_outer_mtu_stays_ineligible() -> Result<()> {
    let (home, addr) = home().await?;
    let [a, b] = devices(1)?;
    let slot = home.admit(Grant::new(
        home.id(),
        CALL,
        1,
        [a.ids(), b.ids()],
        Instant::now() + LIFE,
        128 * 1024,
    )?)?;
    let small = Endpoint::builder(presets::Minimal)
        .secret_key(a.leg)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .relay_mode(RelayMode::Disabled)
        .transport_config(
            config()
                .initial_mtu(1200)
                .mtu_discovery_config(None)
                .build(),
        )
        .bind()
        .await
        .unwrap();
    let leg = small.connect(addr, OUTER).await.unwrap();
    assert!(leg.max_datagram_size().unwrap() < INNER_MTU);
    assert!(
        timeout(Duration::from_millis(80), ready(&leg))
            .await
            .is_err()
    );
    drop(slot);
    Ok(())
}
