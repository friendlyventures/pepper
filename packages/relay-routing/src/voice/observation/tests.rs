use super::*;
use iroh::Watcher;
use tokio::time::timeout;

const CALL: &str = "123456781234423481230123456789ab";

async fn observer() -> Endpoint {
    Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .unwrap()
        .relay_mode(RelayMode::Disabled)
        .alpns(vec![PROTOCOL.to_vec()])
        .bind()
        .await
        .unwrap()
}

async fn device() -> Result<VoiceEndpoint> {
    VoiceEndpoint::bind_loopback(CALL, 1, SETUP).await
}

async fn probe<'a>(
    device: &'a mut VoiceEndpoint,
    home: &Endpoint,
) -> Result<(Pending<'a>, Connection)> {
    let (pending, received) = tokio::join!(
        device.probe_home(home.id(), Some(home.addr())),
        timeout(SETUP, async { home.accept().await.unwrap().await })
    );
    Ok((pending?, received.unwrap().unwrap()))
}

#[tokio::test]
async fn approved_observation_uses_the_voice_socket_without_a_relay() -> Result<()> {
    let mut a = device().await?;
    let original = a.addr();
    let grant = Permit::new(original.id, Instant::now() + SETUP);
    let home = observer().await;
    let (request, received) = probe(&mut a, &home).await?;
    let report = grant.observe(&received)?;
    assert_eq!(report, original);
    let target = request.confirm(home.id(), CALL, 1, report)?;
    timeout(Duration::from_secs(1), received.closed())
        .await
        .unwrap();
    assert!(a.endpoint.home_relay_status().get().is_empty());
    assert!(home.home_relay_status().get().is_empty());
    let b = device().await?;
    let caller = b.addr();
    let (a, b) = tokio::try_join!(
        a.connect(Role::Answerer, caller.id, caller),
        b.connect(Role::Caller, target.id, target)
    )?;
    b.send(&[42])?;
    assert_eq!(a.recv().await?, [42]);
    assert!(a.connection.paths().iter().all(|path| path.is_ip()));
    assert_eq!(
        b.connection
            .paths()
            .iter()
            .find(|p| p.is_selected())
            .unwrap()
            .remote_addr(),
        original.addrs.first().unwrap()
    );
    tokio::join!(a.close(), b.close(), home.close());
    Ok(())
}

#[tokio::test]
async fn no_dial_for_unconfirmed_relay_or_peer_supplied_home() -> Result<()> {
    let mut a = device().await?;
    let home = observer().await;
    let wrong = device().await?.addr().id;
    let mixed = home
        .addr()
        .with_relay_url("http://127.0.0.1:1".parse().unwrap());
    assert!(
        matches!(a.probe_home(home.id(), None).await, Err(e) if e.kind() == ErrorKind::Unsupported)
    );
    for (id, addr) in [(home.id(), mixed), (wrong, home.addr())] {
        assert!(
            matches!(a.probe_home(id, Some(addr)).await, Err(e) if e.kind() == ErrorKind::InvalidInput)
        );
    }
    assert!(
        timeout(Duration::from_millis(20), home.accept())
            .await
            .is_err()
    );
    let (pending, received) = probe(&mut a, &home).await?;
    assert!(
        Permit::new(wrong, Instant::now() + SETUP)
            .observe(&received)
            .is_err()
    );
    assert!(
        Permit::new(received.remote_id(), Instant::now())
            .observe(&received)
            .is_err()
    );
    drop(pending);
    assert!(
        matches!(a.probe_home(home.id(), Some(home.addr())).await, Err(e) if e.kind() == ErrorKind::AlreadyExists)
    );
    Ok(())
}

#[tokio::test]
async fn ignores_a_report_from_another_home_call_or_device() -> Result<()> {
    let home = observer().await;
    let wrong = device().await?.addr();
    for (source, generation, wrong_device) in [
        (wrong.id, 1, false),
        (home.id(), 2, false),
        (home.id(), 1, true),
    ] {
        let mut a = device().await?;
        let original = a.addr();
        let (pending, received) = probe(&mut a, &home).await?;
        let report = Permit::new(original.id, Instant::now() + SETUP).observe(&received)?;
        let address = if wrong_device { wrong.clone() } else { report };
        assert!(
            matches!(pending.confirm(source,CALL,generation,address), Err(e) if e.kind() == ErrorKind::PermissionDenied)
        );
        assert_eq!(original, a.addr());
    }
    Ok(())
}

#[tokio::test]
async fn rejects_delayed_and_non_ip_reports() -> Result<()> {
    let home = observer().await;
    let mut a = device().await?;
    let original = a.addr();
    let (mut pending, _received) = probe(&mut a, &home).await?;
    pending.proof.deadline = Instant::now();
    assert!(
        matches!(pending.confirm(home.id(), CALL, 1, original), Err(e) if e.kind() == ErrorKind::TimedOut)
    );
    let mut b = device().await?;
    let report =
        EndpointAddr::new(b.addr().id).with_relay_url("http://127.0.0.1:1".parse().unwrap());
    let (pending, _received) = probe(&mut b, &home).await?;
    assert!(
        matches!(pending.confirm(home.id(), CALL, 1, report), Err(e) if e.kind() == ErrorKind::InvalidData)
    );
    Ok(())
}

#[tokio::test]
async fn callback_proof_cannot_be_moved_to_another_socket() -> Result<()> {
    let home = observer().await;
    let mut a = device().await?;
    let b = device().await?;
    let (pending, _received) = probe(&mut a, &home).await?;
    let proof = pending.into_proof();
    assert!(
        matches!(proof.confirm(&b, home.id(), CALL, 1, b.addr()), Err(e) if e.kind()==ErrorKind::PermissionDenied)
    );
    Ok(())
}

#[tokio::test]
async fn observed_answerer_still_accepts_a_legacy_caller_refusing_the_reverse_dial() -> Result<()> {
    let home = observer().await;
    let caller = device().await?;
    let mut answerer = device().await?;
    let a = caller.addr();
    let (pending, received) = probe(&mut answerer, &home).await?;
    let report = Permit::new(received.remote_id(), Instant::now() + SETUP).observe(&received)?;
    let b = pending.confirm(home.id(), CALL, 1, report)?;
    let initiate = async {
        // Delay the canonical dial until a real reverse packet arrives.
        let incoming = timeout(Duration::from_secs(2), caller.endpoint.accept())
            .await
            .unwrap()
            .unwrap();
        incoming.refuse();
        caller.connect_observed(Role::Caller, b.id, b).await
    };
    let (a, b) = tokio::try_join!(initiate, answerer.connect_observed(Role::Answerer, a.id, a))?;
    a.send(b"caller")?;
    b.send(b"answerer")?;
    assert_eq!(a.recv().await?, b"answerer");
    assert_eq!(b.recv().await?, b"caller");
    tokio::join!(a.close(), b.close(), home.close());
    Ok(())
}

#[tokio::test]
async fn one_sided_reachability_binds_only_the_callers_choice() -> Result<()> {
    let home = observer().await;
    let mut caller = VoiceEndpoint::bind_video_loopback(CALL, 1, SETUP).await?;
    let mut answerer = VoiceEndpoint::bind_video_loopback(CALL, 1, SETUP).await?;
    let mut offers = Vec::new();
    for device in [&mut caller, &mut answerer] {
        let (pending, received) = probe(device, &home).await?;
        let report =
            Permit::new(received.remote_id(), Instant::now() + SETUP).observe(&received)?;
        offers.push(pending.confirm(home.id(), CALL, 1, report)?);
    }
    // Only the caller's address works. Simulate an unreachable mapping by
    // retaining a silent UDP socket, never contacting any external address.
    let blocked = std::net::UdpSocket::bind("127.0.0.1:0")?;
    let b = EndpointAddr::new(offers[1].id).with_ip_addr(blocked.local_addr()?);
    let a = offers.remove(0);
    let (caller, answerer) = timeout(Duration::from_secs(2), async {
        tokio::try_join!(
            caller.connect_observed(Role::Caller, b.id, b),
            answerer.connect_observed(Role::Answerer, a.id, a)
        )
    })
    .await
    .expect("no reverse route")?;
    assert_eq!(caller.connection.side(), iroh::endpoint::Side::Server);
    for (sender, receiver) in [(&caller, &answerer), (&answerer, &caller)] {
        sender.send(b"voice")?;
        assert_eq!(
            timeout(Duration::from_secs(1), receiver.recv())
                .await
                .unwrap()?,
            b"voice"
        );
    }
    let mut first = caller.start_video()?;
    let mut second = answerer.start_video()?;
    for track in [&mut first, &mut second] {
        assert_eq!(
            timeout(Duration::from_secs(2), track.recv())
                .await
                .unwrap()?,
            video::Event::Ready
        );
    }
    tokio::join!(caller.close(), answerer.close(), home.close());
    Ok(())
}

#[tokio::test]
async fn simultaneous_and_legacy_answerers_agree_on_one_media_connection() -> Result<()> {
    for legacy in [true, false] {
        let caller = device().await?;
        let answerer = device().await?;
        caller.observed_socket.set(()).unwrap();
        if !legacy {
            answerer.observed_socket.set(()).unwrap();
        }
        let (a, b) = (caller.addr(), answerer.addr());
        let (left, right) = tokio::try_join!(
            caller.connect_observed(Role::Caller, b.id, b),
            answerer.connect_observed(Role::Answerer, a.id, a),
        )?;
        assert_ne!(left.connection.side(), right.connection.side());
        if legacy {
            assert_eq!(left.connection.side(), iroh::endpoint::Side::Client);
        }
        left.send(b"one")?;
        assert_eq!(
            timeout(Duration::from_secs(1), right.recv())
                .await
                .unwrap()?,
            b"one"
        );
        tokio::join!(left.close(), right.close());
    }
    Ok(())
}
