use super::*;
use iroh::{
    Endpoint, RelayMode,
    endpoint::{SendStream, presets},
};
use iroh_relay::server::{RelayConfig, Server, ServerConfig};
use pepper_relays::Relays;

// Hold individual replies while both real signaling endpoints stay on loopback.
async fn endpoint(key: iroh::SecretKey, relays: &Relays, protocol: &[u8]) -> Result<Endpoint> {
    Ok(Endpoint::builder(presets::Minimal)
        .secret_key(key)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .relay_mode(RelayMode::custom([relays.urls()[0].clone()]))
        .alpns(vec![protocol.to_vec()])
        .bind()
        .await?)
}

async fn read(ep: &Endpoint) -> Result<(Frame, SendStream, Connection)> {
    timeout(Duration::from_secs(6), async {
        let conn = ep.accept().await.unwrap().await?;
        let (send, mut recv) = conn.accept_bi().await?;
        let bytes = recv.read_to_end(MAX_FRAME).await?;
        Ok((serde_json::from_slice(&bytes)?, send, conn))
    })
    .await?
}

async fn ack(mut send: SendStream, conn: Connection) -> Result<()> {
    send.write_all(&[1]).await?;
    send.finish()?;
    timeout(DEADLINE, conn.closed()).await?;
    Ok(())
}

fn sync() -> Request {
    Request::Sync {
        adopt_visual: None,
        ring_video: None,
        holding: None,
        media: None,
        after: None,
        probe: None,
    }
}

#[tokio::test]
async fn immediate_redial_waits_for_cancel_even_if_previous_ring_reply_is_stalled() -> Result<()> {
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let relays = Relays::configured(vec![
        format!("http://{}", relay.http_addr().unwrap()).parse()?,
    ])
    .unwrap();
    for protocol in [PROTOCOL, MEDIA_PROTOCOL] {
        check_legacy_redial(&relays, protocol).await?;
    }
    Ok(())
}

async fn check_legacy_redial(relays: &Relays, protocol: &'static [u8]) -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(&tmp.path().join("a"), Some("Caller"))?;
    let phone = s.test_device()?;
    let me = s.account.id;
    let key = iroh::SecretKey::generate();
    let peer = key.public();
    s.peer(peer, "Callee")?;
    let a = endpoint(s.key.clone(), relays, RINGBACK_PROTOCOL).await?;
    let b = endpoint(key, relays, protocol).await?;
    timeout(Duration::from_secs(6), async {
        tokio::join!(a.online(), b.online())
    })
    .await?;
    let home = Shared::new(s).with_federation(a.clone(), relays.clone());
    let sync_probe = Request::Sync {
        adopt_visual: None,
        ring_video: None,
        holding: None,
        media: Some(Media::default()),
        after: None,
        probe: Some(peer),
    };
    let (response, served) = tokio::join!(home.calls(phone.clone(), sync_probe), async {
        let (frame, tx, conn) = read(&b).await?;
        assert!(matches!(frame, Frame::Probe));
        assert_eq!(conn.alpn(), protocol);
        ack(tx, conn).await
    });
    served?;
    assert_eq!(response?["peers"], json!([peer]));
    let invite = |id| Request::Invite {
        id,
        peer,
        mode: Mode::Voice,
    };
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let first_reply = home.calls(phone.clone(), invite(first)).await?;
    assert!(first_reply["active"].get("ringing").is_none());
    let (ring, _held, conn) = read(&b).await?;
    assert_eq!(conn.alpn(), protocol);
    assert!(
        matches!(ring, Frame::Ring { id, media, .. } if id == first && media.is_some() == (protocol == MEDIA_PROTOCOL))
    );
    let local = home.clone();
    home.with_calls(move |hub| {
        let negotiated = if protocol == PROTOCOL {
            Protocol::Voice
        } else {
            Protocol::Media
        };
        for attempt in [negotiated, Protocol::Ringback] {
            assert!(
                hub.receive(
                    &local,
                    me,
                    peer,
                    Frame::Ringing { id: first },
                    attempt,
                    now()
                )
                .is_err()
            );
        }
        assert!(!hub.live[0].rings.ringing);
        Ok(())
    })
    .await?;
    home.calls(phone.clone(), Request::Cancel { id: first })
        .await?;
    home.calls(phone.clone(), invite(second)).await?;
    let (stop, tx, conn) = read(&b).await?;
    assert!(
        matches!(stop, Frame::Finished { id, .. } if id == first),
        "redial overtook cancellation"
    );
    // Simulate delivery taking longer than a second, still well within
    // the terminal exchange deadline. The old call is busy until then.
    assert!(
        timeout(Duration::from_millis(1200), b.accept())
            .await
            .is_err(),
        "redial raced the prior cancellation before its first round trip"
    );
    ack(tx, conn).await?;
    let (ring, tx, conn) = read(&b).await?;
    assert!(matches!(ring, Frame::Ring { id, .. } if id == second));
    ack(tx, conn).await?;
    home.calls(phone, Request::Cancel { id: second }).await?;
    let (_, tx, conn) = read(&b).await?;
    ack(tx, conn).await?;
    tokio::join!(a.close(), b.close());
    Ok(())
}

#[tokio::test]
async fn finished_before_ring_cannot_resurrect_an_invitation() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(&tmp.path().join("b"), Some("Callee"))?;
    let me = s.account.id;
    let peer = iroh::SecretKey::generate().public();
    s.peer(peer, "Caller")?;
    let token = s.test_device()?;
    let ep = Endpoint::builder(presets::Minimal)
        .secret_key(s.key.clone())
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")?
        .relay_mode(RelayMode::Disabled)
        .bind()
        .await?;
    let relays = Relays::configured(vec!["http://127.0.0.1:1".parse()?]).unwrap();
    let home = Shared::new(s).with_federation(ep.clone(), relays);
    let time = now();
    let mut hub = Hub::default();
    hub.handle(&home, &token, sync(), time)?;
    let canceled = Uuid::new_v4();
    let cancel = || Frame::Finished {
        id: canceled,
        outcome: "canceled".into(),
    };
    let ring = |id| Frame::Ring {
        id,
        started: time,
        mode: None,
        media: None,
    };
    assert!(
        hub.receive(&home, me, peer, cancel(), Protocol::Voice, time)
            .is_err()
    );
    assert!(
        hub.receive(&home, me, peer, ring(canceled), Protocol::Voice, time + 1)
            .is_err()
    );
    let page = hub.handle(&home, &token, sync(), time + 2)?;
    assert!(page["active"].is_null());
    assert_eq!(page["history"], json!([]));
    let next = Uuid::new_v4();
    assert_eq!(
        hub.receive(&home, me, peer, ring(next), Protocol::Voice, time + 3)?,
        1
    );
    assert!(
        hub.receive(&home, me, peer, cancel(), Protocol::Voice, time + 4)
            .is_err()
    );
    assert_eq!(hub.live[0].id, next);
    ep.close().await;
    Ok(())
}
