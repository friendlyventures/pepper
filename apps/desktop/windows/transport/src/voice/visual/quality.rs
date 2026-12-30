use super::{CAMERA, Session, Size, capture, engine, json};
use std::{
    sync::atomic::{AtomicBool, AtomicU8, Ordering::Relaxed},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    #[default]
    Auto,
    Save,
    Hd,
}

#[derive(Default)]
pub(super) struct Quality {
    pub rates: capture::Rates,
    send: AtomicU8,
    tier: AtomicU8,
    failed: AtomicU8,
    pressure: AtomicBool,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
pub(super) struct Plan {
    pub tier: u8,
    pub fps: u8,
    pub bitrate: u32,
}

const fn plan(tier: u8, fps: u8, bitrate: u32) -> Plan {
    Plan { tier, fps, bitrate }
}
const CAM: [Plan; 5] = [
    plan(0, 15, 500_000),
    plan(1, 30, CAMERA),
    plan(2, 60, 3_200_000),
    plan(3, 30, 3_600_000),
    plan(4, 60, 6_000_000),
];
const SCREEN: [Plan; 3] = [
    plan(0, 15, 1_500_000),
    plan(1, 30, 5_000_000),
    plan(2, 60, 9_000_000),
];

fn camera_mask(size: Size, native: u8) -> u8 {
    let (long, short) = (size.width.max(size.height), size.width.min(size.height));
    if native < 30 || (long <= 640 && short <= 480) {
        return 1;
    }
    let hd = long > 1280 || short > 720;
    match (hd, native >= 60) {
        (false, false) => 3,
        (false, true) => 7,
        (true, false) => 11,
        (true, true) => 31,
    }
}

impl Quality {
    pub fn capture(&self, size: Size) -> Plan {
        self.select(&CAM, camera_mask(size, self.rates.native.load(Relaxed)))
    }
    pub fn screen(&self) -> Plan {
        self.select(&SCREEN, 7)
    }
    fn select(&self, tiers: &[Plan], available: u8) -> Plan {
        let mask = available & !self.failed.load(Relaxed);
        self.send.store(mask, Relaxed);
        let tier = self.tier.load(Relaxed);
        let current = if mask & (1 << tier) != 0 {
            tier
        } else {
            u8::from(mask & 2 != 0)
        };
        let plan = tiers[current as usize];
        self.rates.target.store(plan.fps, Relaxed);
        plan
    }
    pub fn fail(&self, tier: u8) {
        self.failed.fetch_or(1 << tier, Relaxed);
        self.overloaded();
    }
    pub fn overloaded(&self) {
        self.pressure.store(true, Relaxed);
    }
    pub fn reset(&self, mode: Mode) {
        self.send.store(0, Relaxed);
        self.failed.store(0, Relaxed);
        let tier = u8::from(!matches!(mode, Mode::Save));
        self.tier.store(tier, Relaxed);
        self.rates.target.store(CAM[tier as usize].fps, Relaxed);
        self.pressure.store(false, Relaxed);
    }
}

impl Session {
    // Run on the control lane. Quality never renews a capture or display lease.
    fn adapt(&self, mode: Mode) {
        let Some(state) = self.status(None).filter(|s| s.ready) else {
            return;
        };
        if state.local == "screen" || state.remote == "screen" {
            let q = &self.screen_quality;
            let send = if state.local == "screen" {
                q.send.load(Relaxed)
            } else {
                0
            };
            let (presented, visible, slow) = self.presenter.screen_stats();
            let receive = if visible && state.remote == "screen" {
                if self.presenter.fast_display(true) {
                    7
                } else {
                    3
                }
            } else {
                0
            };
            let pressure = q.pressure.swap(false, Relaxed) || slow;
            let request = json!({"op":"screenQuality","generation":state.generation,
                "send":send,"receive":receive,"pressure":pressure,"presented":presented});
            let tier = engine::video(self.handle, &request.to_string())
                .and_then(|s| serde_json::from_str::<Plan>(&s).ok())
                .filter(|p| SCREEN.contains(p))
                .map_or(1, |p| p.tier);
            if send != 0 {
                q.tier.store(tier, Relaxed);
            }
        }
        if !state.local_camera && !state.remote_camera {
            return;
        }
        let q = &self.quality;
        let send = if state.local_camera {
            q.send.load(Relaxed)
        } else {
            0
        };
        let (presented, visible, slow) = self.presenter.camera_stats();
        let receive = if visible && state.remote_camera {
            if self.presenter.fast_display(false) {
                31
            } else {
                11
            }
        } else {
            0
        };
        let pressure = q.pressure.swap(false, Relaxed) || slow;
        let request = json!({"op":"quality","generation":state.generation,"mode":mode,
            "send":send,"receive":receive,"pressure":pressure,"presented":presented});
        let tier = engine::video(self.handle, &request.to_string())
            .and_then(|s| serde_json::from_str::<Plan>(&s).ok())
            .filter(|p| CAM.contains(p))
            .map_or(1, |p| p.tier);
        if send != 0 {
            q.tier
                .store(if matches!(mode, Mode::Save) { 0 } else { tier }, Relaxed);
        }
    }
}

pub(super) struct Clock {
    next: Instant,
}
impl Default for Clock {
    fn default() -> Self {
        Self {
            next: Instant::now(),
        }
    }
}
impl Clock {
    pub fn tick(&mut self, session: &Session, mode: Mode) {
        let now = Instant::now();
        if now >= self.next {
            self.next = now + Duration::from_millis(500);
            session.adapt(mode);
        }
    }
}

// Preserve native geometry when it fits. Work on pairs of chroma bytes so
// the two color channels stay aligned in both portrait and landscape.
pub(super) fn reduce<'a>(
    size: Size,
    bytes: &'a [u8],
    out: &'a mut Vec<u8>,
    limit: (usize, usize),
) -> (Size, &'a [u8]) {
    let (w, h) = (size.width as usize, size.height as usize);
    let scale = (w.max(h) as f64 / limit.0 as f64).max(w.min(h) as f64 / limit.1 as f64);
    if scale <= 1.0 {
        return (size, bytes);
    }
    let side = |n| ((n as f64 / scale).round() as usize).max(16) & !1;
    let (dw, dh) = (side(w), side(h));
    out.resize(dw * dh * 3 / 2, 0);
    for (src, dst, step) in [(0, 0, 1), (w * h, dw * dh, 2)] {
        for y in 0..dh / step {
            let sy = (y * h + dh / 2) / dh;
            let row = &bytes[src + sy * w..][..w];
            let dest = &mut out[dst + y * dw..][..dw];
            for x in 0..dw / step {
                let sx = (x * w + dw / 2) / dw;
                dest[x * step] = row[sx * step];
                if step == 2 {
                    dest[x * 2 + 1] = row[sx * 2 + 1];
                }
            }
        }
    }
    (
        Size {
            width: dw as u32,
            height: dh as u32,
        },
        out,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn screen_start_promotion_fallback_and_native_geometry() {
        let q = Quality::default();
        q.reset(Mode::Auto);
        assert_eq!(q.screen(), SCREEN[1]);
        q.tier.store(2, Relaxed);
        assert_eq!(q.screen(), SCREEN[2]);
        assert_eq!(q.rates.target.load(Relaxed), 60);
        q.fail(2);
        assert_eq!(q.screen(), SCREEN[1]);
        assert_eq!(q.send.load(Relaxed), 3);
        let mut out = vec![];
        for (w, h, expected) in [
            (160, 90, (160, 90)),
            (1080, 1920, (720, 1280)),
            (1920, 1080, (1280, 720)),
        ] {
            let bytes = vec![128; (w * h * 3 / 2) as usize];
            let (size, pixels) = reduce(
                Size {
                    width: w,
                    height: h,
                },
                &bytes,
                &mut out,
                (1280, 720),
            );
            assert_eq!((size.width, size.height), expected);
            assert_eq!(pixels.len(), (size.width * size.height * 3 / 2) as usize);
        }
    }
    #[test]
    fn camera_plan_respects_reader_limits_and_failed_transforms() {
        let q = Quality::default();
        let size = Size {
            width: 1080,
            height: 1920,
        };
        q.rates.native.store(60, Relaxed);
        q.reset(Mode::Auto);
        assert_eq!(q.capture(size), CAM[1]);
        q.tier.store(4, Relaxed);
        assert_eq!(q.capture(size), CAM[4]);
        q.fail(4);
        assert_eq!(q.capture(size), CAM[1]);
        assert_eq!(q.send.load(Relaxed), 15);
        q.rates.native.store(30, Relaxed);
        assert_eq!(q.capture(size), CAM[1]);
        assert_eq!(q.send.load(Relaxed), 11);
        q.reset(Mode::Save);
        assert_eq!(q.capture(size), CAM[0]);
        let mut output = vec![];
        let pixels = [80, 180].repeat(1080 * 1920 * 3 / 4);
        let (saved, data) = reduce(size, &pixels, &mut output, (640, 480));
        assert_eq!(
            saved,
            Size {
                width: 360,
                height: 640
            }
        );
        assert_eq!(data.len(), 360 * 640 * 3 / 2);
        assert!(
            data[360 * 640..]
                .as_chunks::<2>()
                .0
                .iter()
                .all(|c| *c == [80, 180])
        );
    }
}
