//! One silent reservation, two independent direct handshakes and one audio pump.
//! The main process verifies the authenticated roster. Only an exact admission
//! opens WASAPI. No camera, presenter, home routing or credential commands here.
use super::{Command, Replies, audio};
use pepper_iroh_native::voice::group;
use serde::Deserialize;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Lease {
        ms: u64,
    },
    Offer {
        slot: u8,
        edge: String,
        caller: bool,
    },
    Connect {
        slot: u8,
        edge: String,
        offer: String,
    },
    Admit {
        first: String,
        second: String,
        muted: bool,
    },
    Alive {
        slot: u8,
        edge: String,
    },
    Revoke {
        slot: u8,
        edge: String,
    },
    Mute {
        muted: bool,
    },
}

struct Session(u64);

impl Drop for Session {
    fn drop(&mut self) {
        group::close(self.0);
    }
}

struct Job {
    sequence: u32,
    action: Action,
    cancelled: Arc<AtomicBool>,
}

fn answer(replies: &Replies, sequence: u32, result: &str) -> Option<()> {
    replies.send(serde_json::json!({"sequence":sequence,"result":result}))
}

fn negotiate(handle: u64, jobs: Receiver<Job>, replies: Replies) {
    for Job {
        sequence,
        action,
        cancelled,
    } in jobs
    {
        if cancelled.load(Ordering::Acquire) {
            if answer(&replies, sequence, "").is_none() {
                return;
            }
            continue;
        }
        let (slot, edge, result) = match action {
            Action::Offer { slot, edge, caller } => {
                let result = group::offer(handle, slot, &edge, caller).unwrap_or_default();
                (slot, edge, result)
            }
            Action::Connect { slot, edge, offer } => {
                let ok = group::connect(handle, slot, &edge, &offer);
                (slot, edge, if ok { "ok" } else { "" }.to_owned())
            }
            _ => return,
        };
        // Revoke can arrive before offer reserves its slot. Drain that race
        // before this slot's worker begins negotiating a replacement.
        let result = if cancelled.load(Ordering::Acquire) {
            group::revoke(handle, slot, &edge);
            ""
        } else {
            &result
        };
        if answer(&replies, sequence, result).is_none() {
            return;
        }
    }
}

struct Leg {
    edge: String,
    cancelled: Arc<AtomicBool>,
    admitted: bool,
}

fn index(slot: u8) -> Option<usize> {
    match slot {
        1 => Some(0),
        2 => Some(1),
        _ => None,
    }
}

pub(super) fn run(commands: Receiver<Command>, replies: Replies) -> Option<()> {
    let session = Session(group::create()?);
    let handle = session.0;
    let lanes = [1, 2].map(|_| {
        let (tx, rx) = sync_channel(1);
        let reply = Replies(replies.0.clone());
        thread::spawn(move || negotiate(handle, rx, reply));
        tx
    });
    let mut legs: [Option<Leg>; 2] = [None, None];
    let mut deadline = Instant::now() + Duration::from_secs(45);
    let mut leased = false;
    let mut preference = None;
    #[cfg(windows)]
    let mut apartment = None;
    let mut audio: Option<audio::Audio> = None;
    replies.send(true)?;
    loop {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        let command = if let Some(device) = &mut audio {
            if let Ok(command) = commands.try_recv() {
                command
            } else {
                device.pump(audio::Source::Group(handle, deadline)).ok()?;
                continue;
            }
        } else {
            commands.recv_timeout(remaining).ok()?
        };
        if Instant::now() >= deadline {
            return None;
        }
        // Output queries use the same ordered pipe as direct calls. Only
        // admission creates audio. A last-leg revoke can race a picker reply.
        let (sequence, json, received) = match command {
            Command::Route => {
                replies.send(audio.as_ref().map_or("other", audio::Audio::route))?;
                continue;
            }
            Command::Outputs => {
                let menu = audio.as_mut().map_or_else(
                    || serde_json::json!({"names": [], "selected": null}),
                    audio::Audio::outputs,
                );
                replies.send(menu)?;
                continue;
            }
            Command::Select { index } => {
                replies.send(audio.as_mut().is_some_and(|device| device.select(index)))?;
                continue;
            }
            Command::Group {
                sequence,
                json,
                received,
            } => (sequence, json, received),
            _ => return None,
        };
        let action: Action = serde_json::from_str(&json).ok()?;
        match action {
            Action::Lease { ms: ms @ 1..=45000 } => {
                deadline = received + Duration::from_millis(ms);
                if Instant::now() >= deadline {
                    return None;
                }
                leased = true;
            }
            Action::Mute { muted } => {
                if !group::mute(handle, muted) {
                    return None;
                }
                if let Some(device) = &mut audio {
                    device.mute(muted);
                }
                preference = Some(muted);
            }
            _ if !leased => return None,
            Action::Offer { slot, ref edge, .. } | Action::Connect { slot, ref edge, .. } => {
                let i = index(slot)?;
                if matches!(action, Action::Offer { .. }) {
                    if legs[i].is_some() {
                        return None;
                    }
                    legs[i] = Some(Leg {
                        edge: edge.clone(),
                        cancelled: Arc::default(),
                        admitted: false,
                    });
                }
                let leg = legs[i]
                    .as_ref()
                    .filter(|l| l.edge == *edge && !l.admitted)?;
                lanes[i]
                    .try_send(Job {
                        sequence,
                        action,
                        cancelled: leg.cancelled.clone(),
                    })
                    .ok()?;
                continue;
            }
            Action::Alive { slot, edge } => {
                if !group::alive(handle, slot, &edge) {
                    answer(&replies, sequence, "")?;
                    continue;
                }
            }
            Action::Revoke { slot, edge } => {
                let leg = legs[index(slot)?].take().filter(|l| l.edge == edge)?;
                leg.cancelled.store(true, Ordering::Release);
                // The engine also retires failed pending handshakes itself.
                let removed = group::revoke(handle, slot, &edge);
                if leg.admitted {
                    if !removed {
                        return None;
                    }
                    if legs.iter().flatten().any(|l| l.admitted) {
                        audio.as_mut()?.reset_mix();
                    } else {
                        audio = None;
                    }
                }
            }
            Action::Admit {
                first,
                second,
                muted,
            } => {
                let ids = [&first, &second].map(|id| (!id.is_empty()).then_some(id.as_str()));
                if legs
                    .each_ref()
                    .map(|l| l.as_ref().map(|leg| leg.edge.as_str()))
                    != ids
                {
                    return None;
                }
                // A queued admission must never undo an explicit mute.
                let muted = *preference.get_or_insert(muted);
                if !group::mute(handle, muted) || !group::admit(handle, ids[0], ids[1]) {
                    return None;
                }
                if let Some(device) = &mut audio {
                    device.reset_mix();
                } else {
                    #[cfg(windows)]
                    if apartment.is_none() {
                        apartment = Some(audio::Apartment::enter().ok()?);
                    }
                    if Instant::now() >= deadline {
                        return None;
                    }
                    audio = Some(audio::Audio::start(muted).ok()?);
                }
                for leg in legs.iter_mut().flatten() {
                    leg.admitted = true;
                }
            }
            _ => return None,
        }
        answer(&replies, sequence, "ok")?;
    }
}
