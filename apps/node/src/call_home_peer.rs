//! Typed allocation control only. No free-form payload, address supplied
//! by a caller, third-party target, or request forwarding on ingress.
use super::*;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Reply {
    Available(EndpointId),
    Offer(Option<Keys>),
    Pending,
    Ready {
        addresses: Vec<SocketAddr>,
        ttl_ms: u64,
    },
    Refused,
}

fn act(operator: &Operator, call: &mut Call, side: usize, op: Op) -> Result<Reply> {
    let listener = operator.listener.id();
    ensure!(
        call.parties.contains(&operator.host) && !call.parties.contains(&listener),
        Denied::CallUnavailable
    );
    if let Some(host) = op.host() {
        ensure!(host == operator.host, Denied::CallUnavailable);
    }
    if let Op::OfferHome(o) = op {
        distinct(&call.routes.proxy, o.device)?;
    }
    let trial = &mut call.routes.local;
    Ok(match op {
        Op::Homes { .. } => Reply::Available(listener),
        Op::OfferHome(o) => Reply::Offer(trial.offer(call.parties, listener, side, o)?),
        Op::Home(g) | Op::ReleaseHome(g) => {
            match trial.consent(operator, side, g, matches!(op, Op::ReleaseHome(_)))? {
                None => Reply::Pending,
                Some(ttl_ms) => Reply::Ready {
                    addresses: operator.addresses.clone(),
                    ttl_ms,
                },
            }
        }
    })
}

enum Source {
    Device(Device),
    Peer(EndpointId),
}

impl Hub {
    fn authorized(
        &mut self,
        me: EndpointId,
        source: Source,
        op: Op,
        charge: bool,
    ) -> Result<(usize, usize)> {
        let i = self.position(me).ok_or(Denied::CallUnavailable)?;
        let call = &self.live[i];
        ensure!(
            call.id == op.id() && call.answered.is_some(),
            Denied::CallUnavailable
        );
        let local = call.side(me);
        let side = match source {
            Source::Peer(peer) => {
                ensure!(
                    call.remote.is_some() && call.parties[1 - local] == peer,
                    Denied::Unknown
                );
                1 - local
            }
            Source::Device(key) => {
                ensure!(call.devices[local] == Some(key), Denied::CallUnavailable);
                local
            }
        };
        self.expire_at(i, now())?;
        let i = self.position(me).ok_or(Denied::CallUnavailable)?;
        if charge {
            let budget = &mut self.live[i].routes.budget[side];
            let t = Instant::now();
            budget.retain(|when| t.duration_since(*when) < Duration::from_secs(1));
            ensure!(
                budget.len()
                    < if matches!(op, Op::ReleaseHome(_)) {
                        14
                    } else {
                        12
                    },
                Denied::Capacity
            );
            budget.push(t);
        }
        Ok((i, side))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Negotiation {
    op: Op,
    pin: Option<EndpointId>,
}

pub(crate) async fn accept(db: Shared, me: EndpointId, conn: Connection) -> Result<()> {
    let peer = conn.remote_id();
    db.with_store(move |s| {
        ensure!(
            s.trusted(peer)? && !s.retired(peer)? && !s.is_bot(peer)?,
            Denied::Unknown
        );
        Ok(())
    })
    .await?;
    let (mut tx, mut rx) = conn.accept_bi().await?;
    let Negotiation { op, pin } = serde_json::from_slice(&rx.read_to_end(2048).await?)?;
    let r = db
        .with_calls(move |hub| {
            let (i, side) = hub.authorized(me, Source::Peer(peer), op, true)?;
            let operator = hub
                .operator
                .as_ref()
                .filter(|o| o.host == me)
                .ok_or(Denied::CallUnavailable)?;
            ensure!(
                pin == op.host().map(|_| operator.listener.id()),
                Denied::CallUnavailable
            );
            act(operator, &mut hub.live[i], side, op)
        })
        .await
        .unwrap_or(Reply::Refused);
    tx.write_all(&serde_json::to_vec(&r)?).await?;
    tx.finish()?;
    conn.closed().await;
    Ok(())
}

async fn exchange(db: &Shared, peer: EndpointId, op: Op, pin: Option<EndpointId>) -> Result<Reply> {
    let route = db.probe.as_ref().ok_or(Denied::CallUnavailable)?;
    let conn = connect_peer(&route.0, route.1.address(peer), &[PROTOCOL]).await?;
    ensure!(
        conn.remote_id() == peer && conn.alpn() == PROTOCOL,
        Denied::Unknown
    );
    let (mut tx, mut rx) = conn.open_bi().await?;
    tx.write_all(&serde_json::to_vec(&Negotiation { op, pin })?)
        .await?;
    tx.finish()?;
    let answer = serde_json::from_slice(&rx.read_to_end(512).await?)?;
    conn.close(0u32.into(), b"");
    Ok(answer)
}

fn homes(hub: &Hub, i: usize) -> Value {
    let call = &hub.live[i];
    let mut homes = Vec::new();
    if let Some(operator) = &hub.operator
        && call.parties.contains(&operator.host)
    {
        homes.push(json!({"host":operator.host,"listener":operator.listener.id()}));
    }
    if let Some(remote) = &call.remote
        && let Some(listener) = call.routes.remote
    {
        homes.push(json!({"host":call.parties[1-remote.local],"listener":listener}));
    }
    json!({"version":1,"homes":homes})
}

fn present(
    op: Op,
    host: EndpointId,
    listener: EndpointId,
    reply: Reply,
    elapsed: Duration,
) -> Result<Value> {
    let mut body = json!({"version":1,"host":host,"listener":listener});
    match (op, reply) {
        (Op::OfferHome(_), Reply::Offer(keys)) => body["peer"] = json!(keys),
        (Op::Home(_) | Op::ReleaseHome(_), Reply::Pending) => body["ready"] = json!(false),
        (Op::Home(_), Reply::Ready { addresses, ttl_ms }) => {
            let remaining = Duration::from_millis(ttl_ms).saturating_sub(elapsed);
            ensure!(
                valid_addresses(&addresses)
                    && ttl_ms <= LEASE.as_millis() as u64
                    && remaining.as_millis() > 0,
                Denied::CallUnavailable
            );
            body["ready"] = json!(true);
            body["addresses"] = json!(addresses);
            body["ttlMs"] = json!(remaining.as_millis() as u64);
        }
        _ => return Err(Denied::CallUnavailable.into()),
    }
    Ok(body)
}

// The same keys must never authorize concurrent trials on two homes.
fn distinct(other: &Trial, keys: Keys) -> Result<()> {
    ensure!(
        !other.used.contains(&keys.leg) && !other.used.contains(&keys.media),
        Denied::Invalid
    );
    Ok(())
}

// Mirror local device intent across asynchronous owner-to-home RPCs.
// A late response must never undo a release or a newer generation.
fn proxy(call: &mut Call, side: usize, op: Op, reply: Option<&Reply>) -> Result<EndpointId> {
    let pin = call.routes.remote.ok_or(Denied::CallUnavailable)?;
    let state = &mut call.routes.proxy;
    match op {
        Op::OfferHome(o) => {
            if reply.is_some() {
                ensure!(
                    o.generation == state.generation
                        && !state.stopped
                        && state.devices[side] == Some(o.device),
                    Denied::CallUnavailable
                );
                if let Some(Reply::Offer(Some(device))) = reply {
                    distinct(&call.routes.local, *device)?;
                    state.offer(
                        call.parties,
                        pin,
                        1 - side,
                        Offer {
                            device: *device,
                            ..o
                        },
                    )?;
                }
            } else {
                distinct(&call.routes.local, o.device)?;
                state.offer(call.parties, pin, side, o)?;
            }
        }
        Op::Home(a) => {
            state.check(pin, a)?;
            ensure!(!state.stopped, Denied::CallUnavailable);
        }
        Op::ReleaseHome(a) => {
            state.check(pin, a)?;
            state.stop();
        }
        Op::Homes { .. } => unreachable!(),
    }
    Ok(pin)
}

enum Dispatch {
    Local(Value),
    Remote(EndpointId, Option<EndpointId>),
}

pub(in crate::store::calls) async fn dispatch(db: &Shared, token: String, op: Op) -> Result<Value> {
    let owner = db.observer.as_ref().ok_or(Denied::CallUnavailable)?;
    let me = owner.id();
    let device = digest(token.as_bytes());
    db.with_store(move |s| {
        s.authorize(&token)?;
        ensure!(s.account.id == me, Denied::Unknown);
        Ok(())
    })
    .await?;
    dispatch_device(db, me, device, op, None).await
}

pub(in crate::store::calls) async fn dispatch_device(
    db: &Shared,
    me: EndpointId,
    device: Device,
    op: Op,
    access: Option<ring::Access>,
) -> Result<Value> {
    ensure!(
        db.observer.as_ref().is_some_and(|e| e.id() == me),
        Denied::CallUnavailable
    );
    let check = move |hub: &Hub, i: usize| -> Result<()> {
        if let Some(auth) = access {
            ensure!(auth.accepted(&hub.live[i]), Denied::CallUnavailable);
        }
        Ok(())
    };
    let action = db
        .with_calls(move |hub| {
            let (i, side) = hub.authorized(me, Source::Device(device), op, true)?;
            check(hub, i)?;
            let call = &mut hub.live[i];
            let remote = call.remote.as_ref().map(|r| call.parties[1 - r.local]);
            let Some(host) = op.host() else {
                if let Some(peer) = remote
                    && call.routes.remote.is_none()
                    && call.routes.attempts < 3
                    && call.routes.retry.is_none_or(|t| Instant::now() >= t)
                {
                    // Retry transient outages only on explicit discovery.
                    call.routes.attempts += 1;
                    let backoff = if call.routes.attempts == 1 { 5 } else { 15 };
                    call.routes.retry = Some(Instant::now() + Duration::from_secs(backoff));
                    return Ok(Dispatch::Remote(peer, None));
                }
                return Ok(Dispatch::Local(homes(hub, i)));
            };
            ensure!(call.parties.contains(&host), Denied::CallUnavailable);
            if Some(host) == remote {
                let pin = proxy(call, side, op, None)?;
                return Ok(Dispatch::Remote(host, Some(pin)));
            }
            let operator = hub.operator.as_ref().ok_or(Denied::CallUnavailable)?;
            let response = act(operator, call, side, op)?;
            Ok(Dispatch::Local(present(
                op,
                host,
                operator.listener.id(),
                response,
                Duration::ZERO,
            )?))
        })
        .await?;
    let (peer, pin) = match action {
        Dispatch::Local(v) => return Ok(v),
        Dispatch::Remote(peer, pin) => (peer, pin),
    };
    let sent = Instant::now();
    let reply = timeout(Duration::from_secs(3), exchange(db, peer, op, pin))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(Reply::Refused);
    db.with_calls(move |hub| {
        let (i, side) = hub.authorized(me, Source::Device(device), op, false)?;
        check(hub, i)?;
        let call = &mut hub.live[i];
        ensure!(
            call.parties[1 - side] == peer && call.remote.is_some(),
            Denied::CallUnavailable
        );
        if matches!(op, Op::Homes { .. }) {
            if let Reply::Available(pin) = reply
                && !call.parties.contains(&pin)
                && hub.operator.as_ref().is_none_or(|o| o.listener.id() != pin)
            {
                call.routes.remote = Some(pin);
            }
            return Ok(homes(hub, i));
        }
        let listener = proxy(call, side, op, Some(&reply))?;
        present(op, peer, listener, reply, sent.elapsed())
    })
    .await
}

#[cfg(test)]
#[test]
fn late_approval_cannot_escape_release_or_generation_change() -> Result<()> {
    let endpoint = || iroh::SecretKey::generate().public();
    let id = Uuid::new_v4();
    let listener = endpoint();
    let host = endpoint();
    let device = || Keys {
        leg: endpoint(),
        media: endpoint(),
    };
    let mut call = Call {
        rings: Default::default(),
        media: Default::default(),
        id,
        parties: [endpoint(), host],
        devices: [Some([1; 32]), Some([2; 32])],
        started: 1,
        answered: Some(2),
        signals: [None, None],
        observations: Default::default(),
        routes: Routes::default(),
        remote: None,
    };
    call.routes.remote = Some(listener);
    let (caller, callee) = (device(), device());
    let offer = Op::OfferHome(Offer {
        id,
        host,
        generation: 1,
        device: caller,
    });
    proxy(&mut call, 0, offer, None)?;
    proxy(&mut call, 0, offer, Some(&Reply::Offer(Some(callee))))?;
    let approval = Agreement {
        id,
        host,
        generation: 1,
        listener,
        caller,
        callee,
    };
    let ready = Reply::Ready {
        addresses: vec!["192.0.2.1:9991".parse()?],
        ttl_ms: 12000,
    };
    proxy(&mut call, 0, Op::Home(approval), None)?;
    proxy(&mut call, 0, Op::ReleaseHome(approval), None)?;
    assert!(proxy(&mut call, 0, Op::Home(approval), Some(&ready)).is_err());
    proxy(
        &mut call,
        0,
        Op::OfferHome(Offer {
            id,
            host,
            generation: 2,
            device: device(),
        }),
        None,
    )?;
    assert!(proxy(&mut call, 0, Op::Home(approval), Some(&ready)).is_err());
    assert!(proxy(&mut call, 0, offer, Some(&Reply::Offer(Some(callee)))).is_err());
    Ok(())
}
