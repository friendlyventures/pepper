//! Only reduce speech bandwidth on sustained evidence of a constrained uplink.
//! A high RTT, an isolated lost packet, or an incoming gap is not enough.
use iroh::endpoint::{PathId, PathStats};
use std::time::Duration;

pub(super) const NORMAL: i32 = 32_000;
const REDUCED: i32 = 20_000;

#[derive(Default)]
pub(super) struct Adapt {
    last: Option<Sample>,
    minimum: Duration,
    pressure: bool,
    stable: u8,
    reduction: i32,
}

struct Sample {
    path: PathId,
    sent: u64,
    lost: u64,
    streams: u64,
    mixed: bool,
}

impl Adapt {
    // Called every 25 Opus frames (500 ms) on the codec worker.
    pub(super) fn update(&mut self, stats: Option<(PathId, PathStats)>) -> i32 {
        let Some((path, stats)) = stats else {
            *self = Self::default();
            return NORMAL;
        };
        let mut sample = Sample {
            path,
            sent: stats.sent_packets.saturating_sub(stats.sent_plpmtud_probes),
            lost: stats.lost_packets.saturating_sub(stats.lost_plpmtud_probes),
            streams: stats.frame_tx.stream,
            mixed: false,
        };
        let Some(prev) = self.last.as_ref().filter(|p| p.path == path) else {
            *self = Self {
                last: Some(sample),
                minimum: stats.rtt,
                ..Default::default()
            };
            return NORMAL;
        };
        let sent = sample.sent.saturating_sub(prev.sent);
        let lost = sample.lost.saturating_sub(prev.lost);
        // The same QUIC path may carry a screen or camera burst. Never
        // treat losses in a mixed sample as evidence about voice packets.
        // Allow one extra sample for delayed loss declarations.
        sample.mixed = sample.streams != prev.streams;
        let voice = !sample.mixed && !prev.mixed;
        self.last = Some(sample);
        self.minimum = self.minimum.min(stats.rtt);
        let delay = stats.rtt.saturating_sub(self.minimum);
        let queued = delay >= Duration::from_millis(30);
        let pressure = voice && queued && sent >= 12 && lost >= 2 && lost >= sent.div_ceil(20);
        if pressure && self.pressure {
            // 20 kbps retains Opus onset repair with our 10% loss hint.
            self.reduction = NORMAL - REDUCED;
        }
        self.pressure = pressure;
        if self.reduction == 0 || pressure {
            self.stable = 0;
        } else {
            // Probe upward slowly, or once per second when both loss and
            // queue delay disappear. Avoid staying low when video starts.
            self.stable += 1;
            let cleared = lost == 0 && delay < Duration::from_millis(15);
            if self.stable >= 6 || (self.stable >= 2 && cleared) {
                self.reduction -= 4_000;
                self.stable = 0;
            }
        }
        NORMAL - self.reduction
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Link {
        stats: PathStats,
        adapt: Adapt,
    }

    impl Link {
        fn sample(&mut self, rtt: u64, lost: u64, video: bool) -> i32 {
            self.stats.rtt = Duration::from_millis(rtt);
            self.stats.sent_packets += 40;
            self.stats.lost_packets += lost;
            self.stats.frame_tx.stream += if video { 25 } else { 0 };
            self.adapt.update(Some((PathId::ZERO, self.stats)))
        }
    }

    #[test]
    fn keep_full_rate_for_non_congestion_loss_and_shared_video_bursts() {
        let mut link = Link::default();
        for _ in 0..5 {
            assert_eq!(link.sample(40, 5, false), NORMAL);
        }
        for _ in 0..5 {
            assert_eq!(link.sample(140, 0, false), NORMAL);
            link.stats.sent_plpmtud_probes += 3;
            link.stats.lost_plpmtud_probes += 3;
            assert_eq!(link.sample(140, 3, false), NORMAL);
        }
        for _ in 0..5 {
            assert_eq!(link.sample(140, 8, true), NORMAL);
        }
        assert_eq!(link.sample(140, 6, false), NORMAL); // delayed losses
        assert_eq!(link.sample(140, 4, false), NORMAL); // isolated burst
        assert_eq!(link.sample(40, 0, false), NORMAL);
    }

    #[test]
    fn back_off_only_on_sustained_pressure_and_recover_on_the_same_or_a_new_path() {
        let mut link = Link::default();
        assert_eq!(link.sample(40, 0, false), NORMAL);
        for rate in [NORMAL, 20_000, 20_000, 20_000] {
            assert_eq!(link.sample(110, 5, false), rate);
        }
        for rate in [24_000, 28_000, NORMAL] {
            assert_eq!(link.sample(40, 0, false), rate - 4_000);
            assert_eq!(link.sample(40, 0, false), rate);
        }
        assert_eq!(link.sample(110, 5, false), NORMAL);
        assert_eq!(link.sample(110, 5, false), 20_000);
        assert_eq!(link.adapt.update(Some((PathId::MAX, link.stats))), NORMAL);
    }
}
