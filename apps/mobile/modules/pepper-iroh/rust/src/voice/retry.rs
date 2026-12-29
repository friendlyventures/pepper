//! A replacement direct socket lives on the original call, not a second
//! media worker. Generations come from accepted, authenticated signaling.
use super::*;
use pepper_relays::voice::VoiceSession;
use std::time::Instant;

const OK: &str = r#"{"ok":true}"#;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    #[serde(rename = "directPrepare")]
    Prepare { generation: u64 },
    #[serde(rename = "directProbe")]
    Probe {
        generation: u64,
        paired: String,
        home: Offer,
    },
    #[serde(rename = "directConfirm")]
    Confirm {
        generation: u64,
        paired: String,
        report: Offer,
    },
    #[serde(rename = "directAllow")]
    Allow { generation: u64, remote: Offer },
    #[serde(rename = "directRevoke")]
    Revoke { generation: u64 },
}

#[derive(Default)]
pub(super) struct Retry {
    pub(super) started: AtomicBool,
    pub(super) initial_done: AtomicBool,
    pub(super) up: AtomicBool,
    latest: Mutex<Option<Arc<Attempt>>>,
}

struct Attempt {
    generation: u64,
    offer_deadline: Instant,
    cancel: CancellationToken,
    phase: Mutex<Phase>,
}

enum Phase {
    Binding,
    Prepared(Box<Prepared>, String),
    Probing,
    Dialing,
    Connected(VoiceSession),
    Installed,
    Failed,
}

impl Attempt {
    fn revoke(&self) {
        self.cancel.cancel();
        if let Ok(mut phase) = self.phase.lock() {
            *phase = Phase::Failed;
        }
    }

    fn prepared(&self, stage: Phase) -> Option<(Box<Prepared>, String)> {
        let mut phase = self.phase.lock().ok()?;
        if Instant::now() >= self.offer_deadline || !matches!(*phase, Phase::Prepared(..)) {
            return None;
        }
        let Phase::Prepared(endpoint, offer) = std::mem::replace(&mut *phase, stage) else {
            unreachable!()
        };
        Some((endpoint, offer))
    }

    fn finish(&self, phase: Phase) -> Option<()> {
        let mut slot = self.phase.lock().ok()?;
        if self.cancel.is_cancelled() {
            return None;
        }
        *slot = phase;
        Some(())
    }
}

impl Retry {
    pub(super) fn stop(&self) {
        if let Ok(mut latest) = self.latest.lock()
            && let Some(attempt) = latest.take()
        {
            attempt.revoke();
        }
    }

    pub(super) fn status(&self) -> &'static str {
        if !self.started.load(SeqCst) || !self.initial_done.load(SeqCst) {
            return "pending";
        }
        if let Ok(slot) = self.latest.lock()
            && let Some(attempt) = slot.as_ref()
            && let Ok(phase) = attempt.phase.lock()
            && !matches!(*phase, Phase::Failed | Phase::Installed)
        {
            return "pending";
        }
        if self.up.load(SeqCst) { "up" } else { "lost" }
    }

    // The codec only polls for handoff on a tick. Never wait on a control
    // worker or drop the previous direct path before the new one authenticates.
    pub(super) fn take(&self, now: Instant) -> Option<(VoiceSession, CancellationToken, u64)> {
        let slot = self.latest.try_lock().ok()?;
        let retry = slot.as_ref()?;
        let mut phase = retry.phase.try_lock().ok()?;
        // An older client may never answer. Limit the lifetime of the
        // pending socket even while a healthy home keeps this call alive.
        // Once dialing, the transport owns its own setup deadline.
        if now >= retry.offer_deadline
            && matches!(
                *phase,
                Phase::Binding | Phase::Prepared(..) | Phase::Probing
            )
        {
            retry.cancel.cancel();
            *phase = Phase::Failed;
        }
        if retry.cancel.is_cancelled() || !matches!(*phase, Phase::Connected(_)) {
            return None;
        }
        let Phase::Connected(session) = std::mem::replace(&mut *phase, Phase::Installed) else {
            unreachable!()
        };
        Some((session, retry.cancel.clone(), retry.generation))
    }

    fn get(&self, generation: u64) -> Option<Arc<Attempt>> {
        self.latest
            .lock()
            .ok()?
            .as_ref()
            .filter(|r| r.generation == generation && !r.cancel.is_cancelled())
            .cloned()
    }
}

fn prepare(call: &Call, generation: u64) -> Option<String> {
    if !(2..=10000).contains(&generation) {
        return None;
    }
    let attempt = {
        let mut slot = call.retry.latest.lock().ok()?;
        if call.cancel.is_cancelled() {
            return None;
        }
        if let Some(old) = slot.as_ref() {
            if old.generation > generation {
                return None;
            }
            if old.generation == generation {
                let phase = old.phase.lock().ok()?;
                return match &*phase {
                    Phase::Prepared(_, json)
                        if !old.cancel.is_cancelled() && Instant::now() < old.offer_deadline =>
                    {
                        Some(json.clone())
                    }
                    _ => None,
                };
            }
            let installed = matches!(*old.phase.lock().ok()?, Phase::Installed);
            if !installed {
                old.revoke();
            }
        }
        let next = Arc::new(Attempt {
            generation,
            // Both sides may need serialized QAD, owner observation and signaling.
            offer_deadline: Instant::now() + Duration::from_secs(15),
            cancel: call.cancel.child_token(),
            phase: Mutex::new(Phase::Binding),
        });
        *slot = Some(next.clone());
        next
    };
    let result = RUNTIME.as_ref().ok()?.block_on(async {
        tokio::select! {
            biased;
            _=attempt.cancel.cancelled()=>None,
            result=timeout(OFFER_WAIT,call.bind(generation))=>result.ok().flatten(),
        }
    });
    let Some((socket, json)) = result else {
        attempt.revoke();
        return None;
    };
    attempt.finish(Phase::Prepared(Box::new(socket), json.clone()))?;
    Some(json)
}

pub(super) fn control(call: &Arc<Call>, json: &str) -> Option<String> {
    if call.cancel.is_cancelled() || !call.retry.started.load(SeqCst) {
        return None;
    }
    let command = serde_json::from_str::<Command>(json).ok()?;
    let retry = &call.retry;
    match command {
        Command::Prepare { generation } => prepare(call, generation),
        Command::Probe {
            generation,
            paired,
            home,
        } => {
            let attempt = retry.get(generation)?;
            let paired = endpoint_id(&paired)?;
            let (id, home) = home.address(8)?;
            if id != paired {
                return None;
            }
            let (mut endpoint, offer) = attempt.prepared(Phase::Probing)?;
            if endpoint.proof.is_some() {
                attempt.finish(Phase::Prepared(endpoint, offer))?;
                return None;
            }
            RUNTIME.as_ref().ok()?.block_on(async {
                tokio::select! {
                    biased;
                    _=attempt.cancel.cancelled()=>{},
                    _=endpoint.observe(paired,home)=>{},
                }
            });
            let ok = endpoint.proof.is_some();
            attempt.finish(Phase::Prepared(endpoint, offer))?;
            ok.then(|| OK.to_owned())
        }
        Command::Confirm {
            generation,
            paired,
            report,
        } => {
            let attempt = retry.get(generation)?;
            let mut phase = attempt.phase.lock().ok()?;
            let Phase::Prepared(endpoint, offer) = &mut *phase else {
                return None;
            };
            let proof = endpoint.proof.take()?;
            if Instant::now() >= attempt.offer_deadline {
                return None;
            }
            let (_, report) = report.address(1)?;
            let addr = proof
                .confirm(
                    &endpoint.socket,
                    endpoint_id(&paired)?,
                    &call.id,
                    generation,
                    report,
                )
                .ok()?;
            *offer = Offer::encode(&addr)?;
            Some(offer.clone())
        }
        Command::Allow { generation, remote } => {
            let attempt = retry.get(generation)?;
            let (id, addr) = remote.address(8)?;
            let (endpoint, _) = attempt.prepared(Phase::Dialing)?;
            let role = call.role;
            RUNTIME.as_ref().ok()?.spawn(async move {
                let socket = endpoint.socket;
                let result = tokio::select! {
                    biased;
                    _=attempt.cancel.cancelled()=>return,
                    session=socket.connect_observed(role,id,addr)=>session,
                };
                let _ = attempt.finish(result.map_or(Phase::Failed, Phase::Connected));
            });
            Some(OK.to_owned())
        }
        Command::Revoke { generation } => {
            retry.get(generation)?.revoke();
            Some(OK.to_owned())
        }
    }
}
