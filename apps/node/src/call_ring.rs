//! System alerts with audio-only answering. A push event locates an invitation but
//! conveys no authority. Only the matching scoped credential may act on it.
use super::*;
use crate::store::push;
#[path = "call_ring_delivery.rs"]
mod delivery;
pub(super) use delivery::{Rings, Sender};

const ROUTES: &str =
    "SELECT d.digest, r.secret, p.route, r.call_route, r.trigger, r.expires, r.ring_video
    FROM call_ring_routes r JOIN push_routes p ON p.device=r.device
    JOIN devices d ON d.id=p.device WHERE r.expires>?1";

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Registration {
    Register {
        route: String,
        call_route: String,
        trigger: String,
        credential: String,
        expires: i64,
    },
    Disable,
}

fn secret(token: &str) -> Result<Device> {
    ensure!(
        token.strip_prefix("ring1.").is_some_and(push::valid),
        Denied::Auth
    );
    Ok(digest(token.as_bytes()))
}

#[derive(Clone)]
struct Route {
    device: Device,
    secret: Device,
    route: String,
    call_route: String,
    trigger: String,
    expires: i64,
    video: bool,
}

impl Route {
    // Extending the same installation's expiration does not change its identity.
    fn same_registration(&self, other: &Self) -> bool {
        self.device == other.device
            && self.secret == other.secret
            && self.route == other.route
            && self.call_route == other.call_route
            && self.trigger == other.trigger
    }
}

impl Store {
    // Replace the normal second device authorization with a unique digest
    // lookup and one device-keyed route lookup. No scan of sibling routes.
    pub(super) fn authorize_ring_status(&self, device: Device, time: i64) -> Result<bool> {
        self.db.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM call_ring_routes r WHERE r.device=d.id AND r.expires>?2)
             FROM devices d WHERE d.digest=?1"
        )?.query_row(params![device,time],|r|r.get(0)).optional()?.ok_or_else(|| Denied::Auth.into())
    }

    fn reject_ring_route(&self, route: &Route) -> Result<()> {
        // A delayed 410 must not invalidate a rotated or renewed registration.
        if self.db.execute(
            "DELETE FROM call_ring_routes WHERE device=(SELECT id FROM devices WHERE digest=?)
             AND call_route=? AND trigger=? AND secret=? AND expires=?",
            params![
                route.device,
                route.call_route,
                route.trigger,
                route.secret,
                route.expires
            ],
        )? > 0
        {
            self.notify_calls();
        }
        Ok(())
    }

    pub(super) fn set_ring_video(&self, device: Device, enabled: bool, time: i64) -> Result<()> {
        self.db.execute(
            "UPDATE call_ring_routes SET ring_video=?1
             WHERE device=(SELECT id FROM devices WHERE digest=?2) AND expires>?3 AND ring_video<>?1",
            params![enabled, device, time],
        )?;
        Ok(())
    }

    pub(super) fn ring_video_seconds(&self, time: i64) -> Result<u8> {
        Ok(self
            .ring_routes(time)?
            .iter()
            .filter(|r| r.video)
            .map(|r| ((r.expires - time) / 1000).min(30) as u8)
            .max()
            .unwrap_or(0))
    }

    fn ring_routes(&self, time: i64) -> Result<Vec<Route>> {
        let mut stmt = self.db.prepare_cached(ROUTES)?;
        Ok(stmt
            .query_map([time], |r| {
                Ok(Route {
                    device: r.get(0)?,
                    secret: r.get(1)?,
                    route: r.get(2)?,
                    call_route: r.get(3)?,
                    trigger: r.get(4)?,
                    expires: r.get(5)?,
                    video: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
    fn register_ring(&self, token: &str, request: Registration, time: i64) -> Result<Value> {
        let device = digest(token.as_bytes());
        let expires = match request {
            Registration::Disable => {
                self.db.execute(
                    "DELETE FROM call_ring_routes WHERE device=(SELECT id FROM devices WHERE digest=?)",
                    [device],
                )?;
                0
            }
            Registration::Register {
                route,
                call_route,
                trigger,
                credential,
                expires,
            } => {
                ensure!(
                    push::valid(&route)
                        && push::valid(&call_route)
                        && push::valid(&trigger)
                        && route != call_route
                        && call_route != trigger
                        && expires > time
                        && expires <= time + 30 * 86_400_000,
                    Denied::Invalid
                );
                let key = secret(&credential)?;
                // Never replace another device's registration. The paired device's
                // message route is the installation binding and owns this row.
                let changed = self.db.execute(
                    "INSERT OR IGNORE INTO call_ring_routes(device,call_route,trigger,secret,expires)
                    SELECT d.id,?1,?2,?3,?4 FROM devices d JOIN push_routes p ON p.device=d.id
                    WHERE d.digest=?5 AND p.route=?6 AND p.credential<>?2
                    ON CONFLICT(device) DO UPDATE SET
                    ring_video=CASE WHEN secret=excluded.secret AND trigger=excluded.trigger
                        AND call_route=excluded.call_route AND expires>?7 THEN ring_video ELSE 0 END,
                    call_route=excluded.call_route,
                    trigger=excluded.trigger,secret=excluded.secret,expires=excluded.expires",
                    params![call_route, trigger, key, expires, device, route, time],
                )?;
                ensure!(changed == 1, Denied::CallUnavailable);
                expires
            }
        };
        Ok(json!({"version":1,"expiresAt":expires}))
    }
}

impl Shared {
    pub(crate) async fn enable_rings(&self) -> Result<()> {
        self.install_rings(Sender::Gateway(push::gateway_client()?))
            .await
    }
    async fn install_rings(&self, sender: Sender) -> Result<()> {
        let db = self.clone();
        self.with_calls(move |hub| {
            let s = db.store.lock().map_err(|_| Denied::Closed)?;
            ensure!(!s.is_deleted()?, Denied::Closed);
            let member = hub.attach_member(&db, &s, now())?;
            member.ringer = Some(sender);
            Ok(())
        })
        .await
    }
    #[cfg(test)]
    pub(crate) async fn enable_test_rings(
        &self,
    ) -> Result<tokio::sync::mpsc::UnboundedReceiver<Value>> {
        self.test_ring_gateway(204, Duration::ZERO).await
    }
    #[cfg(test)]
    pub(crate) async fn test_ring_gateway(
        &self,
        first_status: u16,
        unavailable: Duration,
    ) -> Result<tokio::sync::mpsc::UnboundedReceiver<Value>> {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        self.install_rings(Sender::Synthetic(tx, first_status, unavailable))
            .await?;
        Ok(rx)
    }
    #[cfg(test)]
    pub(crate) async fn test_ring_route(&self, token: &str, route: &str) -> Result<()> {
        let key = digest(token.as_bytes());
        let route = route.to_owned();
        self.run(move |s| {
            ensure!(
                s.db.execute(
                    "INSERT INTO push_routes(device,route,credential)
                SELECT id,?,? FROM devices WHERE digest=?",
                    params![route, Uuid::new_v4().to_string(), key]
                )? == 1,
                Denied::Auth
            );
            Ok(())
        })
        .await
    }
}

impl Member {
    pub(super) fn ring_eligible(&self, peer: EndpointId, mode: Mode, time: i64) -> Result<bool> {
        if self.ringer.is_none() {
            return Ok(false);
        }
        self.with(|s| {
            Ok(s.trusted(peer)?
                && !s.is_bot(peer)?
                && !s.retired(peer)?
                && !s.is_deleted()?
                && s.ring_routes(time)?
                    .iter()
                    .any(|r| mode == Mode::Voice || r.video))
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scoped {
    event: Uuid,
    request: Command,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Command {
    Control(Control),
    Home(home::Op),
}

// Do not deserialize this as a general owner Request. A scoped wake may
// never invite another contact, read history, or advertise foreground media.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Control {
    Resolve {},
    Sync {
        id: Uuid,
    },
    Ringing {
        id: Uuid,
    },
    Accept {
        id: Uuid,
    },
    Decline {
        id: Uuid,
    },
    End {
        id: Uuid,
    },
    Lease {
        id: Uuid,
    },
    Signal {
        id: Uuid,
        generation: i64,
        data: String,
    },
    Observe {
        id: Uuid,
        generation: i64,
        endpoint: EndpointId,
    },
    Observation {
        id: Uuid,
        generation: i64,
        endpoint: EndpointId,
    },
}

impl Shared {
    pub(crate) async fn call_ring(&self, token: String, body: Value) -> Result<Value> {
        let home = self.clone();
        if !token.starts_with("ring1.") {
            let op: Registration = serde_json::from_value(body).map_err(|_| Denied::Invalid)?;
            return self
                .with_calls(move |hub| {
                    let time = now();
                    let (me, reply) = {
                        let s = home.store.lock().map_err(|_| Denied::Closed)?;
                        s.authorize(&token)?;
                        ensure!(
                            matches!(op, Registration::Disable)
                                || hub
                                    .members
                                    .get(&s.account.id)
                                    .is_some_and(|m| m.ringer.is_some()),
                            Denied::CallUnavailable
                        );
                        (s.account.id, s.register_ring(&token, op, time)?)
                    };
                    hub.expire_for(me, time)?;
                    Ok(reply)
                })
                .await;
        }
        let key = secret(&token)?;
        let scope: Scoped = serde_json::from_value(body).map_err(|_| Denied::Invalid)?;
        ensure!(scope.event.get_version_num() == 4, Denied::Invalid);
        let (me, device) = self
            .with_store(move |s| {
                let device =
                    s.db.query_row(
                        "SELECT d.digest FROM call_ring_routes r JOIN devices d ON d.id=r.device
                WHERE r.secret=? AND r.expires>?",
                        params![key, now()],
                        |r| r.get::<_, Device>(0),
                    )
                    .optional()?
                    .ok_or(Denied::Auth)?;
                Ok((s.account.id, device))
            })
            .await?;
        let event = scope.event;
        let auth = Access { device, key, event };
        match scope.request {
            Command::Home(op) => home::dispatch_device(self, me, device, op, Some(auth)).await,
            Command::Control(op) => {
                self.with_calls(move |hub| hub.scoped_call(&home, me, auth, op, now()))
                    .await
            }
        }
    }
}

// Recheck the exact registration under the call lock, including after a
// federated home negotiation yields to another device or rotates credentials.
#[derive(Clone, Copy)]
pub(super) struct Access {
    device: Device,
    key: Device,
    event: Uuid,
}

impl Access {
    pub(super) fn accepted(self, call: &Call) -> bool {
        call.rings.native
            && call.rings.targets.iter().any(|t| {
                t.resolved
                    && t.route.device == self.device
                    && t.event == self.event
                    && t.route.secret == self.key
            })
    }
}

fn empty() -> Value {
    json!({"version":1,"active":null})
}

impl Call {
    pub(super) fn native_winner(&self, me: EndpointId, device: Device) -> bool {
        self.rings.native && self.parties[1] == me && self.devices[1] == Some(device)
    }
}

impl Hub {
    fn scoped_call(
        &mut self,
        home: &Shared,
        me: EndpointId,
        auth: Access,
        op: Control,
        time: i64,
    ) -> Result<Value> {
        use Control::*;
        let Access { device, key, event } = auth;
        self.expire_for(me, time)?;
        let Some(i) = self.position(me) else {
            return Ok(empty());
        };
        let call = &mut self.live[i];
        if call.parties[1] != me || call.devices[1].is_some_and(|d| d != device) {
            return Ok(empty());
        }
        let Some(target) = call.rings.targets.iter_mut().find(|t| {
            !t.deferred && t.route.device == device && t.event == event && t.route.secret == key
        }) else {
            return Ok(empty());
        };
        let connected = call.answered.is_some();
        if connected && !call.rings.native {
            return Ok(empty());
        }
        if matches!(op, Resolve {}) {
            if !connected {
                target.resolved = true;
            }
        } else {
            let id = match &op {
                Sync { id }
                | Ringing { id }
                | Accept { id }
                | Decline { id }
                | End { id }
                | Lease { id }
                | Signal { id, .. }
                | Observe { id, .. }
                | Observation { id, .. } => *id,
                Resolve {} => unreachable!(),
            };
            ensure!(call.id == id, Denied::CallUnavailable);
        }
        ensure!(target.resolved, Denied::CallUnavailable);
        let request = match op {
            Resolve {} | Sync { .. } => None,
            Ringing { .. } if !connected => {
                // A presentation receipt does not grant a foreground lease
                // or claim the answer on behalf of a sleeping device.
                call.presented(&self.members);
                None
            }
            Accept { .. } if connected => None,
            Accept { id } => Some(Request::Accept {
                id,
                mode: Mode::Voice,
            }),
            Decline { id } if !connected => Some(Request::Decline { id }),
            End { id } if connected => Some(Request::End { id }),
            Signal {
                id,
                generation,
                data,
            } if connected => Some(Request::Signal {
                id,
                generation,
                data,
            }),
            Observe {
                id,
                generation,
                endpoint,
            } if connected => {
                return self.observation(
                    home,
                    me,
                    device,
                    Request::Observe {
                        id,
                        generation,
                        endpoint,
                    },
                    time,
                );
            }
            Observation {
                id,
                generation,
                endpoint,
            } if connected => {
                return self.observation(
                    home,
                    me,
                    device,
                    Request::Observation {
                        id,
                        generation,
                        endpoint,
                    },
                    time,
                );
            }
            Lease { .. } if connected => {
                self.members
                    .get_mut(&me)
                    .unwrap()
                    .leases
                    .get_mut(&device)
                    .ok_or(Denied::CallUnavailable)?
                    .until = time + LEASE_MS;
                None
            }
            _ => return Err(Denied::CallUnavailable.into()),
        };
        if let Some(req) = request {
            if !connected {
                // Give only this transaction a voice lease. A failed answer or
                // decline must not make a sleeping device foreground eligible.
                let id = call.id;
                let old = self.members.get_mut(&me).unwrap().leases.insert(
                    device,
                    super::Lease {
                        holding: None,
                        until: time + LEASE_MS,
                        media: None,
                    },
                );
                let result = self.apply(home, me, device, req, time, true);
                let leases = &mut self.members.get_mut(&me).unwrap().leases;
                leases.remove(&device);
                if let Some(previous) = old {
                    leases.insert(device, previous);
                }
                result?;
                let Some(index) = self.position(me) else {
                    return Ok(empty());
                };
                self.live[index].rings.native = true;
                install_winner_lease(self.members.get_mut(&me).unwrap(), device, id, time);
            } else {
                self.apply(home, me, device, req, time, true)?;
            }
        }
        let Some(i) = self.position(me) else {
            return Ok(empty());
        };
        let call = &self.live[i];
        ensure!(
            call.rings.event(device) == Some(event),
            Denied::CallUnavailable
        );
        let mut page = json!({"version":1,"callsRingback":1,"active":call.view(1,device,self)});
        if call.media.mode == Mode::Video {
            page["callsRingVideo"] = json!(1);
        }
        Ok(page)
    }
}

fn install_winner_lease(m: &mut Member, device: Device, id: Uuid, time: i64) {
    m.group_leases.remove(&device);
    m.leases.insert(
        device,
        Lease {
            holding: Some(id),
            until: time + LEASE_MS,
            media: None,
        },
    );
}

#[cfg(test)]
#[path = "call_ring_lease_tests.rs"]
mod lease_tests;
