//! Mirrors callHomes on the answering device. Slots are fixed by the
//! authenticated roster (caller first). A peer offer alone grants nothing.
use super::*;

#[derive(Deserialize, Clone, Copy)]
struct Home {
    host: EndpointId,
    listener: EndpointId,
}

struct Trial {
    slot: usize,
    home: Home,
    parties: [EndpointId; 2],
    call: Arc<Call>,
    gate: Arc<Gate>,
}

impl Owner {
    // Dedicated signaling connections share one Iroh endpoint. A slow peer
    // home cannot hold up our local heartbeat or the other trial.
    pub(super) fn lane(&self) -> Self {
        Self {
            paired: self.paired,
            credential: self.credential.clone(),
            event: self.event.clone(),
            client: self.sessions.wake_client(DEVICE_PROTOCOL),
            sessions: self.sessions.clone(),
            invitation: self.invitation.clone(),
            accepted: self.accepted,
            lease_limit: self.lease_limit,
            #[cfg(test)]
            mock: self.mock.clone(),
        }
    }

    async fn route_request(&mut self, request: &Value) -> Option<Value> {
        let mut reply = self.request(request).await?;
        (reply["status"] == 200 && reply["body"]["version"] == 1).then(|| reply["body"].take())
    }

    pub(super) async fn homes(mut self, call: &Arc<Call>, s: &Session) {
        let Some((_, peer, _)) = self.invitation.as_ref() else {
            return;
        };
        let parties = [*peer, self.paired];
        if parties[0] == parties[1] {
            return;
        }
        let mut pinned = [None; 2];
        let mut trials = tokio::task::JoinSet::new();
        for delay in [0, 5100, 15100] {
            sleep(Duration::from_millis(delay)).await;
            if !s.gate.valid() {
                return;
            }
            let Some(reply) = self
                .route_request(&json!({"action":"homes","id":call.id}))
                .await
            else {
                continue;
            };
            let Some(roster) = roster(&reply, parties, pinned) else {
                break;
            };
            for (i, home) in roster.into_iter().enumerate() {
                if let Some(home) = home
                    && pinned[i].is_none()
                {
                    pinned[i] = Some(home.listener);
                    let trial = Trial {
                        slot: i + 1,
                        home,
                        parties,
                        call: call.clone(),
                        gate: s.gate.clone(),
                    };
                    let lane = self.lane();
                    trials.spawn(trial.run(lane));
                }
            }
            if pinned[0].is_some() {
                break;
            }
        }
        while trials.join_next().await.is_some() {}
    }
}

fn roster(
    reply: &Value,
    parties: [EndpointId; 2],
    pinned: [Option<EndpointId>; 2],
) -> Option<[Option<Home>; 2]> {
    let entries = reply["homes"].as_array()?;
    if entries.len() > 2 {
        return None;
    }
    let mut out: [Option<Home>; 2] = [None; 2];
    for entry in entries {
        let home: Home = serde_json::from_value(entry.clone()).ok()?;
        let i = parties.iter().position(|host| host == &home.host)?;
        if parties.contains(&home.listener)
            || out[i].is_some()
            || pinned[i].is_some_and(|id| id != home.listener)
            || pinned[1 - i] == Some(home.listener)
            || out[1 - i].is_some_and(|h| h.listener == home.listener)
        {
            return None;
        }
        out[i] = Some(home);
    }
    Some(out)
}

impl Trial {
    fn control(&self, mut cmd: Value) -> Option<Value> {
        cmd["slot"] = json!(self.slot);
        cmd["generation"] = json!(1);
        let result = home::dispatch(&self.call, &cmd.to_string())?;
        serde_json::from_str(&result).ok()
    }

    async fn request(&self, lane: &mut Owner, request: &Value, until: u64) -> Option<Value> {
        if !self.gate.valid() || self.gate.now() >= until {
            return None;
        }
        let reply = lane.route_request(request).await?;
        if !self.gate.valid()
            || self.gate.now() >= until
            || reply["host"] != self.home.host.to_string()
            || reply["listener"] != self.home.listener.to_string()
        {
            return None;
        }
        Some(reply)
    }

    async fn negotiate(&self, lane: &mut Owner, until: u64) -> Option<Value> {
        let listener = self.home.listener.to_string();
        let host = self.home.host.to_string();
        let own = self.control(json!({"op":"prepare","listener":listener}))?;
        let offer =
            json!({"action":"offerHome","id":self.call.id,"host":host,"generation":1,"device":own});
        for n in 1..=12 {
            let reply = self.request(lane, &offer, until).await?;
            let peer = reply.get("peer")?;
            if peer.is_null() {
                sleep(Duration::from_millis((120 * n).min(600))).await;
                continue;
            }
            let mut keys = vec![self.parties[0], self.parties[1], self.home.listener];
            for key in [&own["leg"], &own["media"], &peer["leg"], &peer["media"]] {
                let id = endpoint_id(key.as_str()?)?;
                if keys.contains(&id) {
                    return None;
                }
                keys.push(id);
            }
            return Some(
                json!({"action":"home","id":self.call.id,"host":host,"listener":listener,
              "caller":peer,"callee":own,"generation":1}),
            );
        }
        None
    }

    async fn renew(&self, lane: &mut Owner, trial: &Value, mut until: u64) -> Option<()> {
        let mut pending = 0;
        let mut live = false;
        loop {
            let sent = self.gate.now();
            let reply = self.request(lane, trial, until).await?;
            if !reply["ready"].as_bool()? {
                if live || pending >= 12 {
                    return None;
                }
                pending += 1;
                sleep(Duration::from_millis((120 * pending).min(600))).await;
                continue;
            }
            let ttl = reply["ttlMs"].as_u64()?;
            if !(1..=15000).contains(&ttl) {
                return None;
            }
            until = sent.checked_add(ttl)?;
            let remaining = until.checked_sub(self.gate.now())?;
            if remaining < 1000 || remaining > ttl {
                return None;
            }
            self.control(
                json!({"op":"allow","listener":trial["listener"],"peer":trial["caller"],
                "addresses":reply["addresses"],"ttlMs":remaining}),
            )?;
            live = true;
            sleep(Duration::from_millis((remaining / 2).min(5000))).await;
        }
    }

    async fn run(self, mut lane: Owner) {
        let until = self.gate.now().saturating_add(8500);
        let mut trial = self.negotiate(&mut lane, until).await;
        if let Some(request) = trial.as_ref() {
            self.renew(&mut lane, request, until).await;
        }
        self.control(json!({"op":"revoke"}));
        if let Some(request) = trial.as_mut() {
            request["action"] = json!("releaseHome");
            lane.route_request(request).await;
        }
    }
}

#[test]
fn only_distinct_pinned_participant_homes_are_eligible() {
    let [a, b, c, d, e] = [1, 2, 3, 4, 5].map(|n| iroh::SecretKey::from_bytes(&[n; 32]).public());
    let entry = |host: EndpointId, listener: EndpointId| json!({"host":host.to_string(),"listener":listener.to_string()});
    let allowed = |homes: Value| roster(&json!({"homes":homes}), [a, b], [Some(c), None]);
    let both = allowed(json!([entry(b, d), entry(a, c)])).unwrap();
    assert_eq!(both[0].unwrap().listener, c);
    assert_eq!(both[1].unwrap().listener, d);
    for invalid in [
        json!([entry(a, d)]),
        json!([entry(b, c)]),
        json!([entry(b, a)]),
        json!([entry(e, d)]),
        json!([entry(b, d), entry(b, e)]),
    ] {
        assert!(allowed(invalid).is_none());
    }
}
