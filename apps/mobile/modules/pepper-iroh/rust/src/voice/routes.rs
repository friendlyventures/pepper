//! Selection is local to each sender. Never fan out an audio packet. A receiver
//! can hear the other sender on a different approved path, on one timeline.
use super::{
    Call,
    home::{Lease, NONE},
};
use pepper_relays::voice::VoiceSession;
use std::{
    future::pending,
    io,
    sync::{Arc, atomic::Ordering::SeqCst},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

const PING: Duration = Duration::from_millis(200);
const STALE: Duration = Duration::from_millis(850);
const DIRECT_FIRST: Duration = Duration::from_millis(300);
const SWITCH_MARGIN: Duration = Duration::from_millis(20);
// This timestamp cannot occur in a call (not divisible by 960). An opcode
// and its fixed-width payload follow. These packets never enter Opus.
pub(super) const CONTROL: [u8; 4] = [255; 4];

// Only a late foreground upgrade needs this exchange. Older peers discard
// unknown control opcodes. A matching ACK on this authenticated direct link
// gates the normal video hello, so an audio-only peer never triggers a redial.
const VIDEO_PROBE: u8 = 2;
const VIDEO_ACK: u8 = 3;

#[derive(Default)]
struct Upgrade {
    reply: bool,
    acknowledged: bool,
    attempts: u8,
    sent: Option<Instant>,
    replied: Option<Instant>,
}

enum Link {
    Direct(VoiceSession, CancellationToken),
    Home(Arc<Lease>),
}

impl Link {
    fn send(&self, bytes: &[u8]) -> io::Result<()> {
        match self {
            Self::Direct(s, cancel) if !cancel.is_cancelled() => s.send(bytes),
            Self::Direct(..) => Err(io::ErrorKind::Interrupted.into()),
            Self::Home(l) => l.send(bytes),
        }
    }
    async fn recv(&self) -> io::Result<Vec<u8>> {
        match self {
            Self::Direct(s, cancel) => {
                let data = s.recv().await?;
                if cancel.is_cancelled() {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                Ok(data)
            }
            Self::Home(l) => l.recv().await,
        }
    }
}

#[derive(Default)]
struct Path {
    link: Option<Link>,
    generation: u64,
    video: Option<super::visual::TrackGuard>,
    upgrade: Upgrade,
    // Keep outstanding samples across a probe interval for high-RTT links.
    sent: [Option<(u64, Instant)>; 5],
    good: Option<Instant>,
    rtt: Option<Duration>,
    replies: u8,
    last_echo: Option<Instant>,
}

impl Path {
    fn healthy(&self, now: Instant) -> bool {
        self.link.is_some() && self.good.is_some_and(|t| now.duration_since(t) < STALE)
    }

    fn send(&mut self, data: &[u8]) -> bool {
        if self.link.as_ref().is_some_and(|l| l.send(data).is_ok()) {
            return true;
        }
        self.failed();
        false
    }

    fn failed(&mut self) {
        if let Some(Link::Home(l)) = &self.link {
            l.stop();
        }
        *self = Self::default();
    }

    async fn recv(&self) -> io::Result<Vec<u8>> {
        match &self.link {
            Some(link) => link.recv().await,
            None => pending().await,
        }
    }

    fn probe(&mut self, seq: u64, now: Instant) {
        if self.link.is_none() || self.sent[0].is_some_and(|(_, t)| now.duration_since(t) < PING) {
            return;
        }
        if !self.healthy(now) {
            self.replies = 0;
        }
        let mut data = [0u8; 13];
        data[..4].copy_from_slice(&CONTROL);
        data[5..].copy_from_slice(&seq.to_be_bytes());
        if self.send(&data) {
            self.sent.rotate_right(1);
            self.sent[0] = Some((seq, now));
        }
    }

    fn upgrade_control(&mut self, data: &[u8]) {
        if data.len() != 13 || data[5..] != self.generation.to_be_bytes() {
            return;
        }
        match data[4] {
            VIDEO_PROBE => {
                self.upgrade.reply = true;
                self.upgrade.attempts = 0;
            }
            VIDEO_ACK if self.upgrade.sent.is_some() => self.upgrade.acknowledged = true,
            _ => {}
        }
    }

    fn video_ready(&mut self, late: bool) -> bool {
        // A peer may attach after our own offer. Answer its probe even if
        // we already started our handshake. Only late owners send probes.
        let ready = !late || self.upgrade.acknowledged;
        if ready && !self.upgrade.reply {
            return true;
        }
        let Some(link @ Link::Direct(..)) = &self.link else {
            return false;
        };
        let now = Instant::now();
        let send = |op| {
            let mut data = [0; 13];
            data[..4].copy_from_slice(&CONTROL);
            data[4] = op;
            data[5..].copy_from_slice(&self.generation.to_be_bytes());
            // Advisory datagrams must never tear down healthy audio.
            let _ = link.send(&data);
        };
        let upgrade = &mut self.upgrade;
        if upgrade.reply
            && upgrade
                .replied
                .is_none_or(|t| now.duration_since(t) >= PING / 2)
        {
            send(VIDEO_ACK);
            upgrade.reply = false;
            upgrade.replied = Some(now);
        }
        if ready {
            return true;
        }
        // A peer can remain audio-only until its owner returns to the foreground.
        // Stop probing after a short burst. A peer probe reopens the exchange.
        if upgrade.attempts < 10 && upgrade.sent.is_none_or(|t| now.duration_since(t) >= PING) {
            upgrade.attempts += 1;
            send(VIDEO_PROBE);
            upgrade.sent = Some(now);
        }
        false
    }

    fn control(&mut self, mut data: Vec<u8>, now: Instant) {
        if data.len() != 13 {
            return;
        }
        match data[4] {
            0 if self
                .last_echo
                .is_none_or(|t| now.duration_since(t) >= PING / 2) =>
            {
                self.last_echo = Some(now);
                data[4] = 1;
                self.send(&data);
            }
            1 => {
                let Some(slot) = self
                    .sent
                    .iter_mut()
                    .find(|p| p.is_some_and(|(seq, _)| data[5..] == seq.to_be_bytes()))
                else {
                    return;
                };
                if let Some((_, t)) = slot.take() {
                    let sample = now.duration_since(t);
                    if sample >= STALE {
                        return;
                    }
                    self.rtt = Some(self.rtt.map_or(sample, |prev| (prev * 3 + sample) / 4));
                    self.good = Some(now);
                    self.replies = self.replies.saturating_add(1);
                }
            }
            _ => {}
        }
    }
}

pub(super) struct Routes {
    paths: [Path; 3],
    selected: Option<usize>,
    start: Instant,
    seq: u64,
    direct_pending: bool,
    negotiated: bool,
}

impl Routes {
    pub(super) fn new() -> Self {
        Self {
            paths: Default::default(),
            selected: None,
            start: Instant::now(),
            seq: 0,
            direct_pending: true,
            negotiated: false,
        }
    }

    pub(super) fn direct(&mut self, session: io::Result<VoiceSession>) {
        self.direct_pending = false;
        if let Ok(session) = session
            && self.paths[0].link.is_none()
        {
            self.paths[0] = Path {
                link: Some(Link::Direct(session, CancellationToken::new())),
                generation: 1,
                good: Some(Instant::now()),
                ..Default::default()
            };
        }
    }

    pub(super) fn selected(&self) -> Option<usize> {
        self.selected
    }

    pub(super) fn direct_stats(
        &self,
    ) -> Option<(iroh::endpoint::PathId, iroh::endpoint::PathStats)> {
        match &self.paths[self.selected?].link {
            Some(Link::Direct(session, cancel)) if !cancel.is_cancelled() => session.direct_stats(),
            _ => None,
        }
    }

    // A transport can be replaced without changing its selected slot.
    pub(super) fn selected_epoch(&self) -> Option<(usize, u64)> {
        let slot = self.selected?;
        let path = &self.paths[slot];
        let generation = match path.link.as_ref()? {
            Link::Direct(..) => path.generation,
            Link::Home(lease) => lease.generation,
        };
        Some((slot, generation))
    }

    pub(super) fn refresh(&mut self, call: &Call, now: Instant, started: bool) -> bool {
        let leases = call.homes.leases();
        self.negotiated = leases.iter().any(Option::is_some);
        for (path, lease) in self.paths[1..].iter_mut().zip(leases) {
            let ready = lease.filter(|l| l.ready());
            if let (Some(Link::Home(old)), Some(l)) = (&path.link, &ready)
                && old.generation == l.generation
            {
                continue;
            }
            *path = Path {
                link: ready.map(Link::Home),
                ..Default::default()
            };
        }
        if let Some((session, cancel, generation)) = call.retry.take(now) {
            self.paths[0] = Path {
                link: Some(Link::Direct(session, cancel)),
                generation,
                good: Some(now),
                ..Default::default()
            };
            self.direct_pending = false;
        }
        if matches!(&self.paths[0].link,Some(Link::Direct(_,cancel)) if cancel.is_cancelled()) {
            self.paths[0].failed();
        }
        if self.negotiated {
            self.seq += 1;
            for p in &mut self.paths {
                p.probe(self.seq, now);
            }
        }
        let direct = &self.paths[0];
        let up = if self.negotiated {
            direct.healthy(now)
        } else {
            direct.link.is_some()
        };
        // A visual track can end while QUIC still carries healthy voice.
        // Only the retry scheduler needs a replacement. Keep the real audio
        // route selected until a fresh, authenticated generation takes over.
        let retired = direct.video.as_ref().is_some_and(|track| track.retired());
        call.retry.up.store(up && !retired, SeqCst);
        call.retry.initial_done.store(!self.direct_pending, SeqCst);
        let next = self.choose(now);
        if !started && next.is_none() && now.duration_since(self.start) >= Duration::from_secs(10) {
            return false;
        }
        if next != self.selected {
            self.selected = next;
            call.homes
                .selected
                .store(next.map_or(NONE, |i| i as u8), SeqCst);
        }
        true
    }

    // At most one visual handshake per direct generation. A cancelled guard
    // stays retired even if audio recovers on this same path.
    pub(super) fn video(&mut self, call: &Call, live: bool, impaired: bool) {
        let Some(visual) = call.visual.get() else {
            return;
        };
        let path = &mut self.paths[0];
        if !live || self.selected != Some(0) || !visual.allowed(call) {
            path.upgrade = Upgrade::default();
            if let Some(guard) = &path.video {
                guard.stop();
            }
        } else if !path.video.as_ref().is_some_and(|track| track.retired())
            && path.video_ready(visual.late)
            && path.video.is_none()
            && let Some(Link::Direct(session, cancel)) = &path.link
        {
            path.video = Some(visual.start(session, path.generation, &call.cancel, cancel));
        }
        if let (Some(guard), Some(Link::Direct(session, _))) = (&mut path.video, &path.link) {
            guard.tick(session, impaired);
        }
    }

    fn choose(&self, now: Instant) -> Option<usize> {
        let direct = &self.paths[0];
        if !self.negotiated {
            return direct.link.as_ref().map(|_| 0);
        }
        if direct.healthy(now) && (self.selected.is_none_or(|s| s == 0) || direct.replies >= 2) {
            return Some(0);
        }
        if self.direct_pending && now.duration_since(self.start) < DIRECT_FIRST {
            return None;
        }
        let best = (1..=2)
            .filter(|&i| self.paths[i].healthy(now))
            .min_by_key(|&i| self.paths[i].rtt)?;
        if let Some(old @ 1..=2) = self.selected
            && self.paths[old].healthy(now)
            && self.paths[old].rtt? <= self.paths[best].rtt? + SWITCH_MARGIN
        {
            return Some(old);
        }
        Some(best)
    }

    pub(super) fn send(&mut self, data: &[u8]) {
        if let Some(i) = self.selected {
            self.paths[i].send(data);
        }
    }

    pub(super) async fn receive(&self) -> (usize, io::Result<Vec<u8>>) {
        if !self.negotiated {
            return (0, self.paths[0].recv().await);
        }
        tokio::select! {
            p = self.paths[0].recv() => (0, p),
            p = self.paths[1].recv() => (1, p),
            p = self.paths[2].recv() => (2, p),
        }
    }

    pub(super) fn media(&mut self, (i, packet): (usize, io::Result<Vec<u8>>)) -> Option<Vec<u8>> {
        let path = &mut self.paths[i];
        let Ok(data) = packet else {
            path.failed();
            return None;
        };
        if data.starts_with(&CONTROL) {
            if i == 0
                && self.selected == Some(0)
                && matches!(data.get(4).copied(), Some(VIDEO_PROBE | VIDEO_ACK))
            {
                path.upgrade_control(&data);
            } else if i == 0
                && self.selected == Some(0)
                && data.len() == 16
                && let (Some(guard), Some(Link::Direct(session, _))) = (&path.video, &path.link)
            {
                guard.feedback(session, &data);
            } else if self.negotiated {
                path.control(data, Instant::now());
            }
            return None;
        }
        Some(data)
    }
}
