use super::*;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Recovery {
    NetworkChange,
    Scheduled,
    WakeAfterFailedProbe,
}

#[tokio::test]
async fn network_change_restores_direct_during_download() -> Result<()> {
    timeout(Duration::from_secs(15), recover(Recovery::NetworkChange)).await?
}

#[tokio::test]
#[ignore = "uses the real 40-second retry clock"]
async fn sustained_relay_recovers_without_a_network_event() -> Result<()> {
    timeout(Duration::from_secs(60), recover(Recovery::Scheduled)).await?
}

#[tokio::test]
#[ignore = "keeps the relay active through the 90-second warning"]
async fn failed_probe_preserves_relay_until_wake() -> Result<()> {
    timeout(
        Duration::from_secs(110),
        recover(Recovery::WakeAfterFailedProbe),
    )
    .await?
}

// Only the original socket lacks UDP. A fresh binding can go direct without
// changing host network settings, restarting the node or replacing the client.
async fn relay_only_client() -> Result<(iroh_relay::server::Server, Endpoint, DeviceSessions)> {
    let (relay, relays) = local_relay().await?;
    let mode = iroh::RelayMode::custom(relays.urls().iter().cloned());
    let node = crate::endpoint_builder()
        .relay_mode(mode.clone())
        .alpns(vec![DEVICE_PROTOCOL.to_vec()])
        .bind()
        .await?;
    node.online().await;
    let original = Endpoint::builder(iroh::endpoint::presets::Minimal)
        .clear_ip_transports()
        .relay_mode(mode)
        .bind()
        .await?;
    let sessions = DeviceSessions::new(relays);
    *sessions.requests.lock().await.endpoint.lock().await = Some(original);
    Ok((relay, node, sessions))
}

#[tokio::test]
async fn upload_claims_a_ready_control_probe_before_the_next_sync() -> Result<()> {
    timeout(Duration::from_secs(15), upload_recovery(false)).await?
}

#[tokio::test]
#[ignore = "uses the real 40-second retry clock"]
async fn long_upload_probes_while_control_is_idle_without_replaying() -> Result<()> {
    timeout(Duration::from_secs(60), upload_recovery(true)).await?
}

async fn upload_recovery(long: bool) -> Result<()> {
    let (relay, node, sessions) = relay_only_client().await?;
    let mut control = sessions.requests.lock().await;
    let serve = async {
        let conn = node.accept().await.unwrap().await?;
        respond(request(&conn, b"hello").await?).await?;
        Result::Ok(conn)
    };
    let (primary, _) = tokio::try_join!(serve, control.exchange(node.id(), b"hello"))?;
    let mut lane = sessions.upload_lane().await;
    let upload = Some(Transfer::Upload {
        report: &|_| {},
        commit: &|| true,
    });
    let (_original, probe) = if long {
        let serve = async {
            let conn = node.accept().await.unwrap().await?;
            let mut tx = request(&conn, b"slow").await?;
            // Keep the exchange live across both the 30s idle threshold
            // and the first scheduled probe. No further control requests.
            let start = Instant::now();
            let incoming = loop {
                tokio::select! {
                    incoming = node.accept() => break incoming.unwrap(),
                    _ = sleep(Duration::from_secs(10)) => tx.write_all(b".").await?,
                }
            };
            assert!(start.elapsed() >= Duration::from_secs(39));
            let probe = incoming.await?;
            assert_ne!(conn.remote_id(), probe.remote_id());
            tx.write_all(b"done").await?;
            tx.finish()?;
            Result::Ok((conn, probe))
        };
        let ((original, probe), reply) = tokio::try_join!(
            serve,
            lane.client()
                .exchange_with_progress(node.id(), b"slow", upload, &|_| {})
        )?;
        assert!(reply.ends_with(b"done"));
        (Some(original), probe)
    } else {
        sessions.network_change().await;
        (None, node.accept().await.unwrap().await?)
    };
    assert_ne!(probe.remote_id(), primary.remote_id());
    timeout(Duration::from_secs(8), async {
        while !sessions.network.has_candidate() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("probe did not establish a selected IP path");
    let serve = async {
        respond(request(&probe, b"photo").await?).await?;
        Result::Ok(())
    };
    let (_, reply) = tokio::try_join!(
        serve,
        lane.client()
            .exchange_with_progress(node.id(), b"photo", upload, &|conn| {
                assert!(conn.paths().iter().any(|p| p.is_selected() && p.is_ip()));
            })
    )?;
    assert_eq!(reply, b"ok");
    // The control lane's old relay must not misreport the media path.
    assert_ne!(sessions.node_path(node.id()), Some(NodePath::Direct));
    if !long {
        // Network transitions must refresh the new shared endpoint and
        // the old pinned socket once each until control follows the upload.
        let active = sessions
            .network
            .endpoints(sessions.endpoint.lock().await.clone());
        assert_eq!(active.len(), 2);
        assert!(active.iter().any(|e| e.id() == primary.remote_id()));
        assert!(active.iter().any(|e| e.id() == probe.remote_id()));
        let next = async {
            let conn = node.accept().await.unwrap().await?;
            assert_eq!(conn.remote_id(), probe.remote_id());
            respond(request(&conn, b"sync").await?).await?;
            Result::Ok(conn)
        };
        let (_, reply) = tokio::try_join!(next, control.exchange(node.id(), b"sync"))?;
        assert_eq!(reply, b"ok");
    }
    relay.shutdown().await?;
    Ok(())
}

async fn recover(scenario: Recovery) -> Result<()> {
    let (relay, node, sessions) = relay_only_client().await?;
    let connected = Notify::new();
    let started = Notify::new();
    let start = Instant::now();
    let serve = async {
        let primary = node.accept().await.unwrap().await?;
        respond(request(&primary, b"hello").await?).await?;
        let media = node.accept().await.unwrap().await?;
        assert_eq!(media.remote_id(), primary.remote_id());
        let mut download = request(&media, b"download").await?;
        download.write_all(b"start").await?;
        started.notify_one();

        let mut candidate: Option<Connection> = None;
        let mut refused = false;
        let mut sequence = 0u32;
        loop {
            let (direct, (mut tx, mut rx)) = tokio::select! {
                Ok(stream) = primary.accept_bi() => (false, stream),
                stream = async { candidate.as_ref().unwrap().accept_bi().await }, if candidate.is_some() => (true, stream?),
                incoming = node.accept() => {
                    assert!(candidate.is_none(), "duplicate probe");
                    let incoming = incoming.unwrap();
                    if scenario != Recovery::NetworkChange {
                        assert!(start.elapsed() >= Duration::from_secs(30), "premature retry");
                    }
                    if !refused && scenario == Recovery::WakeAfterFailedProbe {
                        incoming.refuse();
                        refused = true;
                    } else {
                        let conn = incoming.await?;
                        assert_ne!(conn.remote_id(), primary.remote_id());
                        candidate = Some(conn);
                    }
                    continue;
                }
            };
            // A probe must not duplicate a write or skip one. Stream a block
            // on the original download lane for each acknowledged message.
            assert_eq!(rx.read_to_end(4).await?, sequence.to_be_bytes());
            download.write_all(&[sequence as u8; 8192]).await?;
            tx.write_all(if direct { b"direct" } else { b"relay" })
                .await?;
            tx.finish()?;
            if direct {
                download.finish()?;
                return Result::Ok((media, candidate.unwrap()));
            }
            sequence += 1;
        }
    };
    let chat = async {
        let mut device = sessions.requests.lock().await;
        assert_eq!(device.exchange(node.id(), b"hello").await?, b"ok");
        assert!(matches!(
            sessions.node_path(node.id()),
            Some(NodePath::Relay { .. })
        ));
        assert_eq!(
            sessions.node_path(device.connection.as_ref().unwrap().0.id()),
            None
        );
        connected.notify_one();
        started.notified().await;
        let mut expected = b"start".to_vec();
        let mut previous = Duration::ZERO;
        let mut woke = false;
        for sequence in 0u32.. {
            let reply = timeout(
                Duration::from_secs(3),
                device.exchange(node.id(), &sequence.to_be_bytes()),
            )
            .await
            .unwrap_or_else(|_| panic!("write {sequence} stalled after {:?}", start.elapsed()))?;
            expected.extend_from_slice(&[sequence as u8; 8192]);
            if reply == b"direct" {
                assert!(sequence > 0 && (scenario == Recovery::Scheduled || woke));
                assert_eq!(sessions.relay_age(node.id()), None);
                assert_eq!(sessions.node_path(node.id()), Some(NodePath::Direct));
                let conn = &device.connection.as_ref().unwrap().1;
                assert!(conn.paths().iter().any(|p| p.is_selected() && p.is_ip()));
                eprintln!(
                    "{scenario:?} direct after {:?}, {} writes",
                    start.elapsed(),
                    sequence + 1
                );
                return Result::Ok(expected);
            }
            assert_eq!(reply, b"relay");
            let age = sessions.relay_age(node.id()).expect("lost active relay");
            assert!(age >= previous);
            previous = age;
            let wake = match scenario {
                Recovery::NetworkChange => true,
                Recovery::Scheduled => false,
                Recovery::WakeAfterFailedProbe => age >= Duration::from_secs(90),
            };
            if !woke && wake {
                sessions.network_change().await;
                woke = true;
            }
            sleep(Duration::from_millis(250)).await;
        }
        unreachable!()
    };
    let client = async {
        connected.notified().await;
        sessions
            .download(node.id(), b"download", &|_| {}, &|_| {})
            .await
    };
    let ((_media, primary), expected, actual) = tokio::try_join!(serve, chat, client)?;
    assert!(expected == actual, "download changed across route switch");

    // Reuse the same slot immediately. The old lane must finish in place
    // but its four-second cache must not keep the next download on relay.
    let next = async {
        let conn = node.accept().await.unwrap().await?;
        assert_eq!(conn.remote_id(), primary.remote_id());
        respond(request(&conn, b"next").await?).await?;
        Result::Ok(conn)
    };
    let (_, reply) = tokio::try_join!(
        next,
        sessions.download(node.id(), b"next", &|_| {}, &|_| {})
    )?;
    assert_eq!(reply, b"ok");
    relay.shutdown().await?;
    Ok(())
}
