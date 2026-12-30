use super::*;

fn input(mode: Mode, presented: u32) -> Input {
    Input {
        generation: 1,
        mode,
        send: ALL,
        receive: ALL,
        pressure: false,
        presented,
    }
}

struct Pair {
    a: Controller,
    b: Controller,
    now: Instant,
    shown: u32,
    elapsed: u64,
    budget: u64,
    allowed: u8,
}

impl Pair {
    fn new() -> Self {
        let mut p = Self {
            a: Controller::default(),
            b: Controller::default(),
            now: Instant::now(),
            shown: 0,
            elapsed: 35,
            budget: 12_000_000,
            allowed: ALL,
        };
        p.a.poll(p.now, input(Mode::Hd, 0)).unwrap();
        p.b.poll(p.now, input(Mode::Auto, 0)).unwrap();
        assert!(p.a.tick(p.now, true, false).is_none());
        p
    }

    fn second(&mut self, frames: u8) -> usize {
        self.sample(frames, frames)
    }

    fn sample(&mut self, frames: u8, displayed: u8) -> usize {
        self.now += Duration::from_secs(1);
        self.shown += u32::from(displayed);
        self.b
            .poll(
                self.now,
                Input {
                    receive: self.allowed,
                    send: 0,
                    ..input(Mode::Auto, self.shown)
                },
            )
            .unwrap();
        let mode = if self.a.screen { Mode::Auto } else { Mode::Hd };
        self.a
            .poll(
                self.now,
                Input {
                    send: self.a.mask(),
                    receive: 0,
                    ..input(mode, 0)
                },
            )
            .unwrap();
        for _ in 0..frames {
            self.a.accepted();
        }
        let probe = self.a.tick(self.now, true, false).unwrap();
        let report = self
            .b
            .feedback(self.now, true, &probe, || unreachable!())
            .unwrap();
        assert!(
            self.b
                .feedback(self.now, true, &probe, || unreachable!())
                .is_none()
        );
        let received = self.now + Duration::from_millis(self.elapsed);
        self.a.feedback(received, false, &report, || self.budget);
        self.a
            .feedback(received, false, &report, || panic!("replayed feedback"));
        self.a.tier
    }
}

#[test]
fn ramp_only_when_proven_and_shed_load() {
    let mut p = Pair::new();
    assert_eq!([(); 6].map(|_| p.second(30)), [1, 1, 3, 3, 3, 4]);
    assert_eq!(p.second(60), 4);
    p.b.strain(p.now);
    assert_eq!(p.second(60), 0);
    for _ in 0..4 {
        assert_eq!(p.second(15), 0);
    }
    p.a.tick(p.now, true, true);
    assert_eq!(p.second(15), 0);
    p.a.poll(p.now + Duration::from_secs(1), input(Mode::Save, 0))
        .unwrap();
    assert_eq!(p.a.tier, 0);
}

#[test]
fn respect_nonconsecutive_capabilities_link_budget_and_presentation() {
    let mut p = Pair::new();
    p.allowed = 7;
    assert_eq!([(); 3].map(|_| p.second(30)), [1, 1, 2]);
    p.elapsed = 125;
    assert_eq!(p.second(60), 1);
    p.elapsed = 35;
    p.budget = 3_000_000;
    assert_eq!([(); 8].map(|_| p.second(30)), [1; 8]);
    p.budget = 10_000_000;
    p.allowed = BASE;
    assert_eq!([(); 5].map(|_| p.second(30)), [1; 5]);
    p.allowed = ALL;
    assert_eq!([(); 6].map(|_| p.second(30)), [1, 1, 3, 3, 3, 4]);
    p.shown = 0; // display counter reset, not a large positive delta
    assert_eq!(p.second(60), 0);
}

#[test]
fn no_promotion_from_old_unknown_or_unanswered_probes() {
    let mut p = Pair::new();
    let mut replay = None;
    for _ in 0..8 {
        p.now += Duration::from_secs(1);
        p.a.poll(p.now, input(Mode::Auto, 0)).unwrap();
        for _ in 0..30 {
            p.a.accepted();
        }
        let mut report = p.a.tick(p.now, true, false).unwrap();
        assert!(
            p.b.feedback(p.now, false, &report, || unreachable!())
                .is_none()
        );
        report[4] = REPORT;
        report[13..].copy_from_slice(&[ALL, 30, 2]);
        p.a.feedback(p.now, false, &report, || panic!("bad flag"));
        report[15] = 0;
        if let Some(old) = replay.replace(report) {
            p.a.feedback(p.now, false, &old, || panic!("old challenge"));
        }
        assert_eq!(p.a.tier, 1);
    }
    p.a.local_changed();
    p.a.feedback(p.now, false, &replay.unwrap(), || panic!("previous source"));
    assert_eq!(
        [(); 7].map(|_| {
            p.now += Duration::from_secs(1);
            p.a.poll(p.now, input(Mode::Auto, 0)).unwrap();
            p.a.tick(p.now, true, false);
            p.a.tier
        }),
        [1; 7]
    );
}

#[test]
fn static_screen_retains_detail_but_real_motion_requires_headroom() {
    let mut p = Pair::new();
    p.a = Controller::screen();
    p.b = Controller::screen();
    p.allowed = 7;
    let initial = Input {
        send: 7,
        receive: 7,
        ..input(Mode::Auto, 0)
    };
    p.a.poll(p.now, initial).unwrap();
    p.a.tick(p.now, true, false);
    p.budget = 500_000;
    p.a.repair(p.now);
    assert_eq!([(); 8].map(|_| p.second(0)), [1; 8]);
    p.budget = 8_000_000;
    assert_eq!([(); 6].map(|_| p.second(30)), [1; 6]);
    p.budget = 16_000_000;
    assert_eq!([(); 5].map(|_| p.second(30)), [1, 1, 1, 1, 2]);
    assert_eq!(p.second(60), 2);
    assert_eq!(p.second(0), 2);
    assert_eq!(p.sample(60, 0), 2);
    assert_eq!(p.sample(60, 0), 0);
}

#[test]
fn stale_advice_or_a_different_source_cannot_sustain_a_promotion() {
    let mut p = Pair::new();
    assert_eq!([(); 3].map(|_| p.second(30)), [1, 1, 3]);
    for _ in 0..3 {
        p.now += Duration::from_secs(1);
        p.a.poll(p.now, input(Mode::Hd, 0)).unwrap();
        let mut probe = p.a.tick(p.now, true, false).unwrap();
        probe[4] = SCREEN_REPORT;
        probe[13..].copy_from_slice(&[7, 30, 0]);
        p.a.feedback(p.now, false, &probe, || panic!("wrong source"));
    }
    assert_eq!(p.a.tier, 0);
}

#[test]
fn a_delayed_surface_sample_across_a_rate_change_does_not_cause_oscillation() {
    let mut p = Pair::new();
    assert_eq!([(); 6].map(|_| p.second(30)), [1, 1, 3, 3, 3, 4]);
    assert_eq!(p.sample(60, 30), 4);
    assert_eq!(p.sample(60, 57), 4);
    assert_eq!(p.sample(60, 30), 1);
}

#[test]
fn respect_stream_window_even_if_the_path_reports_more_bandwidth() {
    let mut p = Pair::new();
    p.a = Controller::screen();
    p.b = Controller::screen();
    p.allowed = 7;
    p.elapsed = 99;
    p.budget = 100_000_000;
    p.a.poll(
        p.now,
        Input {
            send: 7,
            receive: 7,
            ..input(Mode::Auto, 0)
        },
    )
    .unwrap();
    p.a.tick(p.now, true, false);
    assert_eq!([(); 6].map(|_| p.second(30)), [1; 6]);
}

#[test]
fn receiver_mask_revocation_is_immediate_then_old_cadence_can_recover() {
    let mut p = Pair::new();
    assert_eq!([(); 6].map(|_| p.second(30)), [1, 1, 3, 3, 3, 4]);
    p.allowed = 0;
    assert_eq!(p.second(60), 0);
    p.allowed = ALL;
    for _ in 0..10 {
        if p.second(15) == 1 {
            break;
        }
    }
    assert_eq!(p.a.tier, 1);
    assert_eq!(p.sample(15, 14), 1);
    assert_eq!(p.sample(30, 18), 1);
    assert_eq!(p.sample(30, 29), 1);
    p.allowed = 0;
    assert_eq!(p.second(30), 0);
}

#[test]
fn simultaneous_camera_and_share_split_one_uplink() {
    let mut pair = Pair::new();
    pair.a.sharing = true;
    pair.budget = 6_000_000;
    // 30% of the available path cannot sustain a 720p30 camera with headroom.
    assert_eq!(pair.second(30), 0);
    pair.budget = 50_000_000;
    for _ in 0..12 {
        assert!(pair.second(30) <= 1);
    }
    pair.a.sharing = false;
    for _ in 0..6 {
        pair.second(30);
    }
    assert!(pair.a.tier > 1);
}
