//! In-memory jobs only. An unanswered invitation cannot survive a restart.
use super::*;

#[derive(Clone)]
pub(in crate::store::calls) enum Sender {
    Gateway(reqwest::Client),
    #[cfg(test)]
    Synthetic(tokio::sync::mpsc::UnboundedSender<Value>, u16, Duration),
}

pub(super) struct Target {
    pub(super) route: Route,
    pub(super) event: Uuid,
    pub(super) resolved: bool,
    video: bool,
    pub(super) deferred: bool,
}

#[derive(Default)]
pub(in crate::store::calls) struct Rings {
    pub(super) targets: Vec<Target>,
    pub(super) native: bool,
    // Aggregate evidence of presentation. No per-device receipts or history.
    pub(in crate::store::calls) ringing: bool,
}

impl Rings {
    pub(in crate::store::calls) fn new(member: &Member, mode: Mode, time: i64) -> Result<Self> {
        if member.ringer.is_none() {
            return Ok(Self::default());
        }
        let targets = member
            .with(|s| s.ring_routes(time))?
            .into_iter()
            .filter(|route| mode == Mode::Voice || route.video)
            .map(|route| Target {
                // Give the in-app audio/video choice priority on a live phone.
                // A lease alone cannot prove the app is still in front.
                deferred: mode == Mode::Video
                    && member
                        .leases
                        .get(&route.device)
                        .is_some_and(|lease| lease.supports(mode, time)),
                video: mode == Mode::Video,
                route,
                event: Uuid::new_v4(),
                resolved: false,
            })
            .collect();
        Ok(Self {
            targets,
            ..Self::default()
        })
    }

    pub(in crate::store::calls) fn start(&self, member: &Member, expires: i64) {
        for t in &self.targets {
            t.dispatch(member, expires, false);
        }
    }

    pub(in crate::store::calls) fn event(&self, device: Device) -> Option<Uuid> {
        self.targets
            .iter()
            .find(|t| !t.deferred && t.route.device == device)
            .map(|t| t.event)
    }

    pub(in crate::store::calls) fn foreground_presented(&mut self, device: Device) {
        self.targets
            .retain(|t| !t.deferred || t.route.device != device);
    }

    pub(in crate::store::calls) fn stop_except(
        &mut self,
        member: &Member,
        keep: Option<Device>,
        expires: i64,
    ) {
        self.targets.retain(|t| {
            if Some(t.route.device) == keep {
                return true;
            }
            t.dispatch(member, expires, true);
            false
        });
    }

    // Return false if a native winner lost its device or registration.
    pub(in crate::store::calls) fn refresh(
        &mut self,
        member: &Member,
        time: i64,
        expires: i64,
    ) -> Result<bool> {
        if self.targets.is_empty() {
            return Ok(!self.native);
        }
        let routes = member.with(|s| s.ring_routes(time))?;
        let prior = self.targets.len();
        self.targets.retain(|t| {
            if routes
                .iter()
                .any(|r| r.same_registration(&t.route) && (self.native || !t.video || r.video))
            {
                return true;
            }
            t.dispatch(member, expires, true);
            false
        });
        if self.targets.len() != prior && !self.native {
            // A foreground sibling may now need to display the ordinary ring.
            member.wake();
        }
        Ok(!self.native || !self.targets.is_empty())
    }
    pub(in crate::store::calls) fn pending(&self) -> bool {
        !self.targets.is_empty()
    }
}

impl Target {
    fn dispatch(&self, m: &Member, expires: i64, stop: bool) {
        let (Some(sender), Some(db)) = (m.ringer.clone(), m.db.upgrade()) else {
            return;
        };
        if expires <= now() || (stop && self.deferred) {
            return;
        }
        let route = self.route.clone();
        let event = self.event;
        let deferred = self.deferred;
        tokio::spawn(async move {
            if deferred {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            let body = json!({"route":route.route,"callRoute":route.call_route,"event":event,
                "action":if stop {"stop"}else{"ring"},"expires":expires});
            // Cross both the 5s federation clock allowance and the gateway's
            // 8s in-flight lease after an ambiguous send. Reuse the exact
            // event and deadline so the gateway can deduplicate each try.
            let started = std::time::Instant::now();
            for delay in [0, 350, 1200, 3500, 4000] {
                if delay > 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                if now() >= expires {
                    return;
                }
                if !stop {
                    let owner = db.clone();
                    let device = route.device;
                    let allowed = db
                        .with_calls(move |hub| {
                            let me = owner.store.lock().map_err(|_| Denied::Closed)?.account.id;
                            hub.expire_for(me, now())?;
                            Ok(hub.position(me).is_some_and(|i| {
                                let call = &mut hub.live[i];
                                if call.answered.is_some() {
                                    return false;
                                }
                                if let Some(t) = call.rings.targets.iter_mut().find(|t| {
                                    t.deferred && t.event == event && t.route.device == device
                                }) {
                                    t.deferred = false;
                                    hub.members[&me].wake();
                                }
                                call.rings.event(device) == Some(event)
                            }))
                        })
                        .await;
                    if !matches!(allowed, Ok(true)) {
                        return;
                    }
                }
                let remaining = expires - now();
                if remaining <= 0 {
                    return;
                }
                let status = match &sender {
                    #[cfg(test)]
                    Sender::Synthetic(tx, initial, unavailable) => {
                        let _ = tx.send(body.clone());
                        if !stop && (delay == 0 || started.elapsed() < *unavailable) {
                            *initial
                        } else {
                            204
                        }
                    }
                    Sender::Gateway(client) => client
                        .post(format!("{}/call-send", push::GATEWAY))
                        .bearer_auth(&route.trigger)
                        .json(&body)
                        .timeout(Duration::from_millis(remaining.min(4500) as u64))
                        .send()
                        .await
                        .map(|r| r.status().as_u16())
                        .unwrap_or(0),
                };
                match status {
                    410 => {
                        let _ = db.with_store(move |s| s.reject_ring_route(&route)).await;
                        return;
                    }
                    // Older gateways use 400 when a fresh deadline looks
                    // more than 30s away. Never extend or rewrite it.
                    400 if started.elapsed() < Duration::from_secs(5)
                        && expires - now() > RING_MS - 5000 =>
                    {
                        continue;
                    }
                    0 | 429 | 500..=599 => continue,
                    _ => return,
                }
            }
        });
    }
}
