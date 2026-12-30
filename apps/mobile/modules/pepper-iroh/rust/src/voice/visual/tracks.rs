//! Local and remote epochs, keyframe recovery and bounded picture queues
//! are independent. A caller without a track selector retains the exclusive
//! source contract even over a two-track connection.
use super::*;

#[derive(Default, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Track {
    #[default]
    #[serde(skip)]
    Preferred,
    Camera,
    Screen,
}

impl Track {
    fn kind(self) -> Option<Kind> {
        match self {
            Self::Camera => Some(Kind::Camera),
            Self::Screen => Some(Kind::Screen),
            Self::Preferred => None,
        }
    }
}

fn other(kind: Kind) -> Kind {
    match kind {
        Kind::Camera => Kind::Screen,
        Kind::Screen => Kind::Camera,
    }
}

pub(super) struct State {
    pub(super) camera: Lane,
    pub(super) screen: Lane,
    dual: bool,
    // One serial per direction so a stale callback cannot be relabeled
    // as a frame for the opposite encoder or renderer.
    local_epoch: u64,
    remote_epoch: u64,
}

impl State {
    pub(super) fn new(primary: VideoSender, screen: Option<VideoSender>) -> Self {
        let dual = screen.is_some();
        Self {
            dual,
            screen: Lane::new(
                screen.unwrap_or_else(|| primary.clone()),
                quality::Controller::screen(),
            ),
            camera: Lane::new(primary, quality::Controller::default()),
            local_epoch: 0,
            remote_epoch: 0,
        }
    }

    pub(super) fn ready(&self) -> bool {
        self.camera.ready && (!self.dual || self.screen.ready)
    }

    fn both_sending(&self) -> bool {
        matches!(self.camera.local, Source::Live(_)) && matches!(self.screen.local, Source::Live(_))
    }

    pub(super) fn lane_mut(&mut self, kind: Kind) -> &mut Lane {
        match kind {
            Kind::Camera => &mut self.camera,
            Kind::Screen => &mut self.screen,
        }
    }

    fn lane(&self, kind: Kind) -> &Lane {
        match kind {
            Kind::Camera => &self.camera,
            Kind::Screen => &self.screen,
        }
    }

    fn preferred(&self, local: bool) -> Kind {
        let (camera, screen, screen_last) = if local {
            (
                self.camera.local,
                self.screen.local,
                self.screen.epoch > self.camera.epoch,
            )
        } else {
            (
                self.camera.remote,
                self.screen.remote,
                self.screen.remote_epoch > self.camera.remote_epoch,
            )
        };
        match (camera, screen) {
            (_, Source::Live(_)) => Kind::Screen,
            (Source::Live(_), _) => Kind::Camera,
            (_, Source::Paused(_)) => Kind::Screen,
            (Source::Off, Source::Off) if screen_last => Kind::Screen,
            _ => Kind::Camera,
        }
    }

    pub(super) fn status(&self, generation: u64, track: Track) -> String {
        let local = self.lane(track.kind().unwrap_or_else(|| self.preferred(true)));
        let remote = self.lane(track.kind().unwrap_or_else(|| self.preferred(false)));
        serde_json::json!({
            "generation":generation, "ready":self.ready(), "dual":self.dual,
            "localCamera":self.camera.local==Source::Live(Kind::Camera),
            "remoteCamera":self.camera.remote==Source::Live(Kind::Camera),
            "local":label(local.local), "remote":label(remote.remote),
            "epoch":local.epoch, "remoteEpoch":remote.remote_epoch, "keyframe":local.need_idr
        })
        .to_string()
    }

    pub(super) fn receive(&mut self, wire: Kind, event: Event) {
        // With an older peer either source uses the same stream, so an
        // Off or keyframe request refers to the direction's active source.
        let kind = if self.dual {
            wire
        } else {
            match &event {
                Event::Ready => Kind::Camera,
                Event::KeyframeRequested => self.preferred(true),
                Event::Source(Source::Off) => self.preferred(false),
                Event::Source(Source::Live(k) | Source::Paused(k)) => *k,
                Event::Frame(frame) => frame.kind,
            }
        };
        if let Event::Source(source) = event {
            if matches!(source, Source::Live(k) | Source::Paused(k) if k != kind) {
                return;
            }
            if !self.dual && self.lane(other(kind)).remote != Source::Off {
                self.remote_epoch += 1;
                let epoch = self.remote_epoch;
                self.lane_mut(other(kind))
                    .receive(Event::Source(Source::Off), epoch);
            }
            self.remote_epoch += 1;
        }
        let epoch = self.remote_epoch;
        self.lane_mut(kind).receive(event, epoch);
    }

    fn set(&mut self, kind: Kind, source: Source) -> Option<()> {
        // On legacy links a scoped stop of an inactive source must never
        // interrupt the other encoder sharing this sender.
        if source == Source::Off && self.lane(kind).local == Source::Off {
            return Some(());
        }
        self.lane(kind).sender.set_source(source).ok()?;
        self.local_epoch += 1;
        let epoch = self.local_epoch;
        let lane = self.lane_mut(kind);
        lane.local = source;
        lane.policy.local_changed();
        lane.epoch = epoch;
        lane.need_idr = matches!(source, Source::Live(_));
        lane.last = None;
        let both = self.both_sending();
        self.camera.policy.sharing = both;
        self.screen.policy.sharing = both;
        Some(())
    }

    pub(super) fn source(&mut self, track: Track, choice: Choice) -> Option<String> {
        let kind = match choice {
            Choice::Camera => Kind::Camera,
            Choice::Screen => Kind::Screen,
            _ => track.kind().unwrap_or_else(|| self.preferred(true)),
        };
        if track.kind().is_some_and(|k| k != kind) {
            return None;
        }
        let next = match choice {
            Choice::Camera | Choice::Screen => Source::Live(kind),
            Choice::Off => Source::Off,
            Choice::Paused if self.lane(kind).local == Source::Live(kind) => Source::Paused(kind),
            Choice::Paused => return None,
        };
        if track.kind().is_none() {
            self.set(other(kind), Source::Off)?;
        } else if !self.dual && next != Source::Off && self.lane(other(kind)).local != Source::Off {
            return None;
        }
        self.set(kind, next)?;
        Some(serde_json::json!({"epoch":self.lane(kind).epoch}).to_string())
    }

    pub(super) fn refresh_decoder(&mut self, track: Track) -> bool {
        let kind = track.kind().unwrap_or_else(|| self.preferred(false));
        let lane = self.lane_mut(kind);
        matches!(lane.remote, Source::Live(_)) && lane.refresh_decoder()
    }

    pub(super) fn read(&mut self) -> Option<(u64, Picture)> {
        // Keep repairing a missing static screen even while camera frames
        // arrive continuously. Drain the oldest queued frame across lanes.
        self.camera.retry_repair();
        self.screen.retry_repair();
        let camera = self.camera.pictures.front().map(|p| p.0);
        let screen = self.screen.pictures.front().map(|p| p.0);
        if screen.is_some() && (camera.is_none() || screen <= camera) {
            self.screen.read().or_else(|| self.camera.read())
        } else {
            self.camera.read().or_else(|| self.screen.read())
        }
    }
}

pub(super) struct Lane {
    pub(super) sender: VideoSender,
    pub(super) policy: quality::Controller,
    ready: bool,
    pub(super) local: Source,
    pub(super) epoch: u64,
    pub(super) need_idr: bool,
    pub(super) last: Option<(u64, u16, u16)>,
    pub(super) remote: Source,
    remote_epoch: u64,
    repair: Option<(Instant, Duration)>,
    pub(super) pictures: VecDeque<(Instant, Picture)>,
}

impl Lane {
    fn new(sender: VideoSender, policy: quality::Controller) -> Self {
        Self {
            sender,
            policy,
            ready: false,
            local: Source::Off,
            epoch: 0,
            need_idr: false,
            last: None,
            remote: Source::Off,
            remote_epoch: 0,
            repair: None,
            pictures: VecDeque::new(),
        }
    }

    pub(super) fn tick(&mut self, now: Instant, impaired: bool) -> Option<quality::Packet> {
        self.policy
            .tick(now, matches!(self.local, Source::Live(_)), impaired)
    }

    fn read(&mut self) -> Option<(u64, Picture)> {
        let (at, frame) = self.pictures.pop_front()?;
        if at.elapsed() > MAX_QUEUE_AGE || frame.width.min(frame.height) < 16 {
            self.resync();
            return None;
        }
        Some((self.remote_epoch, frame))
    }

    fn receive(&mut self, event: Event, epoch: u64) {
        match event {
            Event::Ready => self.ready = true,
            Event::Source(source) => {
                self.remote = source;
                self.policy.remote_changed();
                self.remote_epoch = epoch;
                self.pictures.clear();
                self.repair =
                    matches!(source, Source::Live(_)).then(|| (Instant::now(), REPAIR_DELAY));
            }
            Event::KeyframeRequested => {
                if let Source::Live(_) = self.local
                    && self.last.is_some()
                {
                    self.policy.repair(Instant::now());
                }
                self.need_idr = matches!(self.local, Source::Live(_));
            }
            Event::Frame(frame) => {
                if self.remote != Source::Live(frame.kind) {
                    return;
                }
                if frame.keyframe {
                    self.pictures.clear();
                    self.repair = None;
                } else if self.repair.is_some() {
                    return;
                } else if self.pictures.len() >= MAX_QUEUE_FRAMES
                    || self
                        .pictures
                        .iter()
                        .map(|(_, f)| f.data.len())
                        .sum::<usize>()
                        + frame.data.len()
                        > 2 * MAX_AU
                {
                    // The decoder fell behind. Dropping a delta breaks
                    // subsequent references, so restart at the next IDR.
                    self.resync();
                    return;
                }
                self.pictures.push_back((Instant::now(), frame));
            }
        }
    }

    // Attaching a decoder can race the first and only picture of a static
    // share. A fresh IDR is already an independent restart for this epoch.
    fn refresh_decoder(&mut self) -> bool {
        self.pictures.front().is_some_and(|(at, frame)| {
            frame.keyframe && at.elapsed() <= MAX_QUEUE_AGE && frame.width.min(frame.height) >= 16
        }) || self.resync()
    }

    // A missing IDR may never be followed by a delta on a still screen.
    // Only an active decoder pull can retry. No timer survives hide or stop.
    fn retry_repair(&mut self) {
        if let Some((sent, delay)) = self.repair
            && sent.elapsed() >= delay
        {
            self.repair = Some((Instant::now(), (delay * 2).min(Duration::from_secs(5))));
            let _ = self.sender.request_keyframe();
        }
    }

    fn resync(&mut self) -> bool {
        if let Source::Live(_) = self.remote {
            self.policy.repair(Instant::now());
        }
        self.pictures.clear();
        self.repair = Some((Instant::now(), REPAIR_DELAY));
        self.sender.request_keyframe().is_ok()
    }
}
