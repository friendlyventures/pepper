//! Local policy for an already authorized source. Advice travels only on
//! the active authenticated direct generation. It cannot start a source,
//! keep a path alive, or affect the remote user's outgoing preference.
use super::super::routes::CONTROL;
use serde::Deserialize;
use std::time::{Duration, Instant};

const FRESH: Duration = Duration::from_millis(2200);
const SAMPLE: Duration = Duration::from_millis(750);
const FPS: [u8; 5] = [15, 30, 60, 30, 60];
const RATE: [u64; 5] = [500_000, 1_800_000, 3_200_000, 3_600_000, 6_000_000];
const SCREEN_RATE: [u64; 3] = [1_500_000, 5_000_000, 9_000_000];
const ALL: u8 = 31;
const BASE: u8 = 3;
const PROBE: u8 = 4;
const REPORT: u8 = 5;
const SCREEN_PROBE: u8 = 6;
const SCREEN_REPORT: u8 = 7;

pub(super) fn kind(op: u8) -> Option<super::Kind> {
    match op {
        PROBE | REPORT => Some(super::Kind::Camera),
        SCREEN_PROBE | SCREEN_REPORT => Some(super::Kind::Screen),
        _ => None,
    }
}
// Control prefix, opcode, monotonically increasing challenge, receiver
// mask, displayed fps, distress. Legacy peers ignore this entire packet.
pub(super) type Packet = [u8; 16];

#[derive(Default, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Auto,
    Save,
    Hd,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    pub generation: u64,
    #[serde(default)]
    mode: Mode,
    send: u8,
    receive: u8,
    pressure: bool,
    presented: u32,
}

#[derive(Default)]
pub(super) struct Controller {
    pub(super) sharing: bool,
    screen: bool,
    slow: bool,
    mode: Mode,
    send: u8,
    receive: u8,
    polled: Option<Instant>,
    // Local source. Only the single outstanding challenge can qualify.
    serial: u64,
    pending: Option<Instant>,
    last_report: Option<Instant>,
    peer: u8,
    tier: usize,
    streak: u8,
    hold: Option<Instant>,
    cadence_change: Option<Instant>,
    sent: u32,
    sent_since: Option<Instant>,
    sent_fps: u8,
    // Remote source. Rebase the native cumulative counter at every source.
    displayed: Option<(Instant, u32)>,
    displayed_fps: u8,
    replied: Option<Instant>,
    stressed: Option<Instant>,
    repair: Option<Instant>,
}

fn rate(frames: u32, elapsed: Duration) -> u8 {
    ((u64::from(frames) * 1000 / elapsed.as_millis().max(1) as u64).min(90)) as u8
}

impl Controller {
    pub(super) fn screen() -> Self {
        Self {
            screen: true,
            ..Self::default()
        }
    }

    fn mask(&self) -> u8 {
        if self.screen { 7 } else { ALL }
    }

    fn rates(&self) -> &'static [u64] {
        if self.screen { &SCREEN_RATE } else { &RATE }
    }

    fn available(&self) -> u8 {
        self.send & self.peer
    }

    fn cap(&mut self, limit: usize) {
        self.cadence_change = None;
        let allowed = self.available();
        self.tier = (0..=limit)
            .rev()
            .find(|i| allowed & (1 << i) != 0)
            .unwrap_or(0);
        self.streak = 0;
    }

    pub(super) fn local_changed(&mut self) {
        self.peer = BASE;
        self.last_report = None;
        self.pending = None;
        self.sent_since = None;
        self.sent = 0;
        self.sent_fps = 0;
        self.repair = None;
        self.slow = false;
        self.cap(1);
    }

    pub(super) fn remote_changed(&mut self) {
        self.displayed = None;
        self.repair = None;
        self.displayed_fps = 0;
    }

    pub(super) fn accepted(&mut self) {
        self.sent = self.sent.saturating_add(1);
    }

    // Reattaching a renderer requests a fresh picture even on a clear
    // path. An isolated request should not blur a stationary document.
    pub(super) fn repair(&mut self, now: Instant) {
        self.streak = 0;
        if self
            .repair
            .replace(now)
            .is_some_and(|at| now.duration_since(at) < FRESH)
        {
            self.strain(now);
        }
    }

    pub(super) fn strain(&mut self, now: Instant) {
        self.stressed = Some(now);
        self.cap(0);
        self.hold = Some(now + Duration::from_secs(5));
    }

    fn expire(&mut self, now: Instant) {
        if self
            .last_report
            .is_some_and(|at| now.duration_since(at) > FRESH)
        {
            self.last_report = None;
            self.peer = BASE;
            self.cap(0);
        }
    }

    pub(super) fn poll(&mut self, now: Instant, input: Input) -> Option<String> {
        if input.send > self.mask()
            || input.receive > self.mask()
            || self.screen && input.mode != Mode::Auto
        {
            return None;
        }
        self.expire(now);
        let first = self.polled.is_none_or(|at| now.duration_since(at) > FRESH);
        let save = input.mode == Mode::Save;
        self.receive = if save {
            input.receive & 1
        } else {
            input.receive
        };
        self.mode = input.mode;
        let start = first || self.send == 0;
        self.send = if save {
            input.send & 1
        } else if self.sharing && !self.screen {
            input.send & BASE // 720p30 camera inset
        } else {
            input.send
        };
        if first {
            self.remote_changed();
            self.local_changed();
        } else if start {
            self.cap(1);
        } else if self.available() & (1 << self.tier) == 0 {
            self.cap(self.tier.min(1));
        }
        self.polled = Some(now);
        if input.pressure {
            self.strain(now);
        } else if self
            .stressed
            .is_some_and(|at| now.duration_since(at) < FRESH)
        {
            self.cap(0);
        }
        match self.displayed {
            Some((at, last)) if input.presented >= last => {
                let elapsed = now.duration_since(at);
                if elapsed >= SAMPLE {
                    self.displayed_fps = rate(input.presented - last, elapsed);
                    self.displayed = Some((now, input.presented));
                }
            }
            _ => {
                self.displayed = Some((now, input.presented));
                self.displayed_fps = 0;
            }
        }
        let tier = self.tier;
        Some(
            serde_json::json!({"tier":tier,"fps":FPS[tier],"bitrate":self.rates()[tier]})
                .to_string(),
        )
    }

    pub(super) fn tick(&mut self, now: Instant, live: bool, impaired: bool) -> Option<Packet> {
        if self.polled.is_none_or(|at| now.duration_since(at) > FRESH) {
            return None;
        }
        if impaired {
            self.strain(now);
        }
        self.expire(now);
        if !live || self.send == 0 {
            return None;
        }
        if self.pending.is_some() {
            self.streak = 0;
        }
        let Some(at) = self.sent_since else {
            self.sent_since = Some(now);
            self.sent = 0;
            return None;
        };
        self.sent_fps = rate(self.sent, now.duration_since(at));
        self.sent_since = Some(now);
        self.sent = 0;
        self.pending = Some(now);
        self.serial += 1;
        let mut packet = [0; 16];
        packet[..4].copy_from_slice(&CONTROL);
        packet[4] = if self.screen { SCREEN_PROBE } else { PROBE };
        packet[5..13].copy_from_slice(&self.serial.to_be_bytes());
        Some(packet)
    }

    pub(super) fn feedback(
        &mut self,
        now: Instant,
        remote_live: bool,
        bytes: &[u8],
        budget: impl FnOnce() -> u64,
    ) -> Option<Packet> {
        let mut data = Packet::try_from(bytes).ok()?;
        if data[..4] != CONTROL || self.polled.is_none_or(|at| now.duration_since(at) > FRESH) {
            return None;
        }
        let (probe, report) = if self.screen {
            (SCREEN_PROBE, SCREEN_REPORT)
        } else {
            (PROBE, REPORT)
        };
        match data[4] {
            op if op == probe
                && remote_live
                && data[13..] == [0; 3]
                && self
                    .replied
                    .is_none_or(|at| now.duration_since(at) >= SAMPLE) =>
            {
                self.replied = Some(now);
                data[4] = report;
                data[13] = self.receive;
                data[14] = self.displayed_fps;
                data[15] = u8::from(
                    self.stressed
                        .is_some_and(|at| now.duration_since(at) < FRESH),
                );
                Some(data)
            }
            op if op == report
                && data[5..13] == self.serial.to_be_bytes()
                && data[13] <= self.mask()
                && data[14] <= 90
                && data[15] <= 1 =>
            {
                let rtt = now.duration_since(self.pending.take()?);
                if rtt < SAMPLE {
                    self.last_report = Some(now);
                    self.peer = data[13];
                    self.adapt(now, rtt, budget(), data[14], data[15] == 1);
                }
                None
            }
            _ => None,
        }
    }

    fn adapt(&mut self, now: Instant, rtt: Duration, budget: u64, shown: u8, stressed: bool) {
        let fps = shown.min(self.sent_fps);
        let elapsed = rtt.as_millis();
        let rates = self.rates();
        // Both senders share one measured path and the same QUIC send
        // window. Reserve more detail for text than for the camera inset.
        let percent = if !self.sharing {
            100
        } else if self.screen {
            70
        } else {
            30
        };
        let budget = budget.saturating_mul(percent) / 100;
        let window = 128 * 1024 * 8 * 1000 * u128::from(percent) / 100;
        let safe = |i: usize| {
            // Leave two of eight in-flight frame credits and at least 25%
            // bandwidth margin for speech, IDRs and congestion variance.
            // The path can have a larger congestion window than the
            // 128 KiB visual transport can keep outstanding in one RTT.
            let needed = rates[i] * 5 / 4 + 100_000;
            elapsed * u128::from(FPS[i]) <= 6000
                && budget >= needed
                && u128::from(needed) * elapsed <= window
        };
        // Static shares and a cursor blink are not decoder trouble. Capture
        // and display windows are offset, so require two consecutive deficits.
        let missed = self.screen && self.sent_fps >= 8 && shown * 2 < self.sent_fps;
        let stalled = if self.screen {
            missed && self.slow
        } else {
            self.sent_fps > 0 && shown < FPS[self.tier] / 3
        };
        self.slow = missed;
        if stressed || elapsed > 250 || stalled {
            self.cap(0);
            self.hold = Some(now + Duration::from_secs(5));
            return;
        }
        // Before the encoder polls and a full display window arrives, the
        // first two reports may still measure the previous 15/30fps tier.
        // Only tolerate that cadence. Pressure, revoked masks, missing
        // output and the link budget above always take precedence.
        let settling = self
            .cadence_change
            .is_some_and(|at| now.duration_since(at) < FRESH)
            && fps >= FPS[self.tier] * 2 / 5;
        if self.available() & (1 << self.tier) == 0
            || (!self.screen || self.tier > 1 || self.sent_fps >= 8) && !safe(self.tier)
            || !self.screen && !settling && fps < FPS[self.tier] * 2 / 3
        {
            self.cap(self.tier.saturating_sub(1).min(1));
            self.hold = Some(now + Duration::from_secs(3));
            return;
        }
        // Prefer detail to frame rate. If the 1080p encoder is unavailable,
        // 720p60 is still useful. Never join incompatible mask bits.
        let next = match self.tier {
            0 => Some(1),
            1 if self.screen => Some(2),
            1 => Some(if self.available() & 8 != 0 { 3 } else { 2 }),
            2 | 3 if !self.screen => Some(4),
            _ => None,
        };
        if let Some(i) = next
            && self.available() & (1 << i) != 0
            && safe(i)
            && fps >= FPS[self.tier] * 4 / 5
            && self.hold.is_none_or(|until| now >= until)
        {
            self.streak += 1;
            let target = if self.mode == Mode::Hd { 3 } else { 5 };
            if self.streak >= target {
                let previous = FPS[self.tier];
                self.cap(i);
                if FPS[i] > previous {
                    self.cadence_change = Some(now);
                }
            }
        } else {
            self.streak = 0;
        }
    }
}

#[cfg(test)]
mod tests;
