use super::*;
#[path = "fallback.rs"]
mod fallback;
use pepper_relays::{
    Relays,
    device::{Client, DEVICE_PROTOCOL, DeviceSessions},
};
use serde_json::{Value, json};

#[cfg(test)]
pub(super) type Mock =
    tokio::sync::mpsc::UnboundedSender<(Value, tokio::sync::oneshot::Sender<Value>)>;

pub(super) struct Owner {
    paired: EndpointId,
    credential: String,
    event: String,
    client: Client,
    sessions: Arc<DeviceSessions>,
    invitation: Option<(String, EndpointId, OfferMode)>,
    accepted: bool,
    lease_limit: u64,
    #[cfg(test)]
    pub(super) mock: Option<Mock>,
}

#[cfg(test)]
fn local_relays(url: &str) -> Option<Relays> {
    let port = url
        .strip_suffix('/')
        .unwrap_or(url)
        .strip_prefix("http://127.0.0.1:")?
        .parse::<std::num::NonZeroU16>()
        .ok()?;
    Relays::configured(vec![format!("http://127.0.0.1:{port}").parse().ok()?]).ok()
}

// Offer type binds the authenticated invitation, never the answer. The
// scoped worker has no camera command and always accepts audio only.
#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum OfferMode {
    #[default]
    Voice,
    Video,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Active {
    id: String,
    peer: String,
    direction: String,
    state: String,
    ring_event: String,
    #[serde(default)]
    mode: OfferMode,
    started_at: u64,
    answered_at: Option<u64>,
    expires_at: u64,
    signal: Option<Signal>,
    // Negotiated on the scoped response envelope, never on the invitation.
    #[serde(skip)]
    ringback: bool,
}
#[derive(Deserialize)]
struct Signal {
    generation: u64,
    data: String,
}

// Bind/probe are blocking for C clients. Keep those waits off the runtime.
async fn direct(call: &Arc<Call>, request: Value) -> Option<String> {
    let call = call.clone();
    tokio::task::spawn_blocking(move || retry::control(&call, &request.to_string()))
        .await
        .ok()?
}

impl Owner {
    async fn retry_direct(
        &mut self,
        s: &Session,
        handle: u64,
        call: &Arc<Call>,
        signal: Signal,
    ) -> Option<()> {
        let generation = signal.generation;
        if Offer::parse(signal.data.as_bytes()).is_none() {
            return Some(());
        }
        let Some(local) = direct(call, json!({"op":"directPrepare","generation":generation})).await
        else {
            return Some(());
        };
        let offer = self
            .observe(handle, call, &local, generation)
            .await
            .unwrap_or(local);
        let result = self
            .update(
                s,
                json!({"action":"signal","id":call.id,"generation":generation,"data":offer}),
            )
            .await?;
        if result
            .signal
            .is_some_and(|v| v.generation == generation && v.data == signal.data)
        {
            let remote: Value = serde_json::from_str(&signal.data).ok()?;
            let _ = direct(
                call,
                json!({"op":"directAllow","generation":generation,"remote":remote}),
            )
            .await;
        } else {
            let _ = direct(call, json!({"op":"directRevoke","generation":generation})).await;
        }
        Some(())
    }

    pub(super) fn new(paired: &str, credential: &str, event: &str) -> Option<Self> {
        #[cfg(test)]
        let relays = local_relays(&std::env::var("PEPPER_TEST_RING_RELAY").ok()?)?;
        #[cfg(not(test))]
        let relays = Relays::default();
        Self::with_relays(paired, credential, event, relays)
    }

    pub(super) fn with_relays(
        paired: &str,
        credential: &str,
        event: &str,
        relays: Relays,
    ) -> Option<Self> {
        if !group::uuid(event)
            || credential.len() != 70
            || !credential
                .strip_prefix("ring1.")?
                .bytes()
                .all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
        {
            return None;
        }
        let sessions = Arc::new(DeviceSessions::new(relays));
        Some(Self {
            paired: endpoint_id(paired)?,
            credential: credential.to_owned(),
            event: event.to_owned(),
            client: sessions.wake_client(DEVICE_PROTOCOL),
            sessions,
            invitation: None,
            accepted: false,
            lease_limit: 0,
            #[cfg(test)]
            mock: None,
        })
    }

    // Only transport errors are retryable. An authenticated negative or
    // malformed reply must never be treated as a continued grant.
    async fn exchange(&mut self, request: &Value) -> Result<Value, ()> {
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            let (tx, rx) = tokio::sync::oneshot::channel();
            mock.send((request.clone(), tx)).map_err(|_| ())?;
            return rx.await.map_err(|_| ());
        }
        let frame = json!({"path":"/v1/calls/ring","token":self.credential,"body":{"event":self.event,"request":request}});
        let bytes = self
            .client
            .exchange(self.paired, frame.to_string().as_bytes())
            .await
            .map_err(|_| ())?;
        if bytes.len() > 32 * 1024 {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_slice(&bytes).unwrap_or_default())
    }

    async fn request(&mut self, request: &Value) -> Option<Value> {
        let response = timeout(Duration::from_secs(4), self.exchange(request))
            .await
            .ok()?
            .ok()?;
        Some(response)
    }

    async fn update(&mut self, s: &Session, mut request: Value) -> Option<Active> {
        loop {
            if !s.gate.valid() {
                return None;
            }
            let now = s.gate.now();
            let action = request["action"].as_str()?;
            if action == "accept" {
                self.accepted = true;
                self.lease_limit = now + LEASE_MS;
            }
            let result = self.request(&request).await;
            if result.is_none() || (action == "accept" && result.as_ref()?["status"] == 409) {
                // An answer response may have been lost after the transaction
                // committed. Resolve ownership before proceeding to signaling.
                if action == "accept" {
                    request = json!({"action":"sync","id":request["id"]});
                }
                sleep(Duration::from_millis(200)).await;
                continue;
            }
            let mut result = result?;
            if result["status"] != 200 || result["body"]["version"] != 1 {
                return None;
            }
            let mut active: Active =
                serde_json::from_value(result["body"]["active"].take()).ok()?;
            active.ringback = result["body"]["callsRingback"] == 1;
            let peer = endpoint_id(&active.peer)?;
            let deadline = active.started_at.checked_add(RING_MS)?;
            if active.direction != "incoming"
                || peer == self.paired
                || (active.mode == OfferMode::Video && result["body"]["callsRingVideo"] != 1)
                || active.ring_event != self.event
                || !group::uuid(&active.id)
                || self.invitation.as_ref().is_some_and(|(id, p, mode)| {
                    id != &active.id || *p != peer || *mode != active.mode
                })
                || deadline != s.original
                || !s.gate.valid()
                || active.expires_at <= s.gate.now()
            {
                return None;
            }
            if self.accepted {
                if active.state != "connected"
                    || !(active.started_at..deadline).contains(&active.answered_at?)
                {
                    return None;
                }
                if action == "lease" {
                    self.lease_limit = now + LEASE_MS;
                }
                let expires = self.lease_limit.min(active.expires_at);
                if expires <= s.gate.now() {
                    return None;
                }
                s.gate.expires.store(expires, SeqCst);
            } else if active.state != "ringing"
                || active.answered_at.is_some()
                || active.expires_at != deadline
                || active.signal.is_some()
            {
                return None;
            }
            self.invitation
                .get_or_insert_with(|| (active.id.clone(), peer, active.mode));
            return Some(active);
        }
    }

    async fn observe(
        &mut self,
        handle: u64,
        call: &Arc<Call>,
        local: &str,
        generation: u64,
    ) -> Option<String> {
        let (key, _) = Offer::parse(local.as_bytes())?;
        let op = |action: &str| json!({"id":call.id,"action":action,"generation":generation,"endpoint":key.to_string()});
        // Do not cancel Call::probe from outside while it owns the socket.
        // Its own deadline restores the original socket even without proof.
        let response = timeout(Duration::from_millis(500), self.request(&op("observe")))
            .await
            .ok()??;
        let grant = &response["body"];
        if response["status"] != 200
            || grant["version"] != 1
            || grant["owner"] != self.paired.to_string()
            || !(1..=5000).contains(&grant["ttlMs"].as_u64()?)
        {
            return None;
        }
        let (_, addresses) = Offer {
            id: self.paired.to_string(),
            ips: serde_json::from_value(grant["addresses"].clone()).ok()?,
        }
        .address(8)?;
        if generation == 1 {
            call.probe(self.paired, addresses).await?;
        } else {
            let home = json!({"id":self.paired.to_string(),"ips":grant["addresses"]});
            direct(call,json!({"op":"directProbe","generation":generation,"paired":self.paired.to_string(),"home":home})).await?;
        }
        for _ in 0..3 {
            let response = timeout(Duration::from_millis(250), self.request(&op("observation")))
                .await
                .ok()??;
            let report = &response["body"];
            if response["status"] != 200
                || report["version"] != 1
                || report["owner"] != self.paired.to_string()
                || report["endpoint"] != key.to_string()
            {
                return None;
            }
            if let Some(address) = report["address"].as_str() {
                if generation != 1 {
                    let report = json!({"id":key.to_string(),"ips":[address]});
                    return direct(call,json!({"op":"directConfirm","generation":generation,"paired":self.paired.to_string(),"report":report})).await;
                }
                return confirm(
                    handle,
                    &self.paired.to_string(),
                    &json!({"id":key.to_string(),"ips":[address]}).to_string(),
                );
            }
            sleep(Duration::from_millis(40)).await;
        }
        None
    }

    async fn wait_for_answer(&mut self, s: &Session, sync: &Value) -> Option<()> {
        loop {
            match s.state.lock().ok()?.decision {
                Decision::Answer => return Some(()),
                Decision::Decline => return None,
                Decision::Wait => {}
            }
            // An Answer must interrupt both the wait and a stalled read-only
            // poll, including transport retries. Honor any ready rejection
            // first. Resolve and the authoritative Accept are never bypassed.
            let poll = async {
                sleep(Duration::from_millis(750)).await;
                self.update(s, sync.clone()).await
            };
            tokio::select! {
                biased;
                result = poll => { result?; }
                _ = s.wake.notified() => continue,
            }
        }
    }

    async fn drive(&mut self, s: &Session) -> Option<()> {
        // Only the paired node's verified response can identify a caller.
        let active = self.update(s, json!({"action":"resolve"})).await?;
        let id = active.id;
        {
            let mut state = s.state.lock().ok()?;
            state.id = Some(id.clone());
            state.peer = Some(active.peer);
            state.video = active.mode == OfferMode::Video;
            if state.decision == Decision::Wait {
                state.phase = Phase::Ringing;
            }
        }
        let sync = json!({"action":"sync","id":id});
        if active.ringback {
            // One advisory acknowledgement on an independent client. Neither
            // a stale response nor a slow transport may interrupt Sync/Answer.
            let mut lane = self.lane();
            let receipt = async {
                s.presented.notified().await;
                if s.gate.valid() && s.state.lock().ok()?.phase == Phase::Ringing {
                    lane.request(&json!({"action":"ringing","id":id})).await
                } else {
                    None
                }
            };
            let wait = self.wait_for_answer(s, &sync);
            tokio::pin!(wait);
            tokio::select! {
                biased;
                result = &mut wait => result?,
                _ = receipt => wait.await?,
            }
        } else {
            self.wait_for_answer(s, &sync).await?;
        }
        self.update(s, json!({"action":"accept","id":id})).await?;
        let (handle, call) = s.install(&id)?;
        let local = timeout(OFFER_WAIT, call.offer()).await.ok()??;
        let revised = self.observe(handle, &call, &local, 1).await;
        let observed = revised.is_some();
        let local = revised.unwrap_or(local);
        let peer = timeout(Duration::from_secs(10), async {
            let mut active = self
                .update(
                    s,
                    json!({"action":"signal","id":id,"generation":1,"data":local}),
                )
                .await?;
            loop {
                if let Some(signal) = active.signal {
                    if signal.generation != 1 {
                        return None;
                    }
                    break Some(signal.data);
                }
                sleep(Duration::from_millis(200)).await;
                active = self.update(s, sync.clone()).await?;
            }
        })
        .await
        .ok()??;
        // Keep owner liveness independent of either home trial. Dropping
        // the trial future aborts both workers, even mid-negotiation.
        let lanes = self.lane();
        let connection = self.connected(s, handle, &call, peer, observed);
        tokio::pin!(connection);
        let homes = async {
            lanes.homes(&call, s).await;
            // No listeners (or no remaining grants) is normal. Leave the
            // direct path and cancellation watchdog running independently.
            std::future::pending::<()>().await;
        };
        tokio::select! {
            biased;
            _=call.cancel.cancelled()=>None,
            result=&mut connection=>result,
            _=homes=>None,
        }
    }

    async fn connected(
        &mut self,
        s: &Session,
        handle: u64,
        call: &Arc<Call>,
        peer: String,
        observed: bool,
    ) -> Option<()> {
        let id = &call.id;
        let sync = json!({"action":"sync","id":id});
        let connect = call.connect(peer.as_bytes(), observed);
        tokio::pin!(connect);
        loop {
            tokio::select! {
                result=&mut connect=>{result?;break;}
                _=sleep(Duration::from_secs(1))=>{self.update(s,sync.clone()).await?;}
            }
        }
        let mut active = self.update(s, json!({"action":"lease","id":id})).await?;
        let mut generation = 1;
        let mut last_attempt = None;
        let mut renewed = Instant::now();
        loop {
            if call.cancel.is_cancelled() || !s.gate.valid() {
                return None;
            }
            s.state.lock().ok()?.phase = if call.alive.load(SeqCst) {
                Phase::Connected
            } else {
                Phase::Reconnecting
            };
            if let Some(signal) = active.signal
                && (2..=10000).contains(&signal.generation)
                && signal.generation > generation
                && last_attempt
                    .is_none_or(|at: Instant| at.elapsed() >= Duration::from_millis(5500))
            {
                generation = signal.generation;
                last_attempt = Some(Instant::now());
                self.retry_direct(s, handle, call, signal).await?;
            }
            tokio::select! {
                _=call.cancel.cancelled()=>return None,
                _=sleep(Duration::from_millis(1500))=>{}
            }
            if renewed.elapsed() >= Duration::from_secs(12) {
                active = self.update(s, json!({"action":"lease","id":id})).await?;
                renewed = Instant::now();
            } else {
                active = self.update(s, sync.clone()).await?;
            }
        }
    }

    async fn terminal(&mut self, s: &Session) -> Option<()> {
        let decline = s.state.lock().ok()?.decision == Decision::Decline;
        if !self.accepted && !decline {
            return None;
        }
        let id = if let Some((id, _, _)) = &self.invitation {
            id.clone()
        } else {
            // Early Decline + immediate OS dismissal still needs resolution.
            if !decline || s.gate.now() >= s.original {
                return None;
            }
            let mut result = self.request(&json!({"action":"resolve"})).await?;
            if result["status"] != 200 || result["body"]["version"] != 1 {
                return None;
            }
            let active: Active = serde_json::from_value(result["body"]["active"].take()).ok()?;
            if active.direction != "incoming"
                || (active.mode == OfferMode::Video && result["body"]["callsRingVideo"] != 1)
                || active.state != "ringing"
                || active.ring_event != self.event
                || active.started_at.checked_add(RING_MS)? != s.original
                || endpoint_id(&active.peer).is_none()
                || active.answered_at.is_some()
                || active.signal.is_some()
                || active.expires_at != s.original
                || !group::uuid(&active.id)
            {
                return None;
            }
            active.id
        };
        if decline && s.gate.now() >= s.original {
            return None;
        }
        self.request(&json!({"action":if decline{"decline"}else{"end"},"id":id}))
            .await
            .map(|_| ())
    }

    pub(super) async fn run(mut self, s: Arc<Session>) {
        let expiry = async {
            while s.gate.valid() {
                sleep(Duration::from_millis(100)).await;
            }
        };
        tokio::select! {
            biased;
            _=s.gate.stop.cancelled()=>{},
            _=expiry=>{},
            _=self.drive(&s)=>{},
        }
        s.finish();
        if let Ok(_permit) = TERMINALS.try_acquire() {
            let _ = timeout(Duration::from_secs(5), self.terminal(&s)).await;
        }
    }
}
