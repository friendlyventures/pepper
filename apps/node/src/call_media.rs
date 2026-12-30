//! Ephemeral device capabilities and capture intent. Never start a sensor
//! from a received state change. Only the initial invitation mode is archived.
use super::*;
use serde::Serialize;

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    #[default]
    Voice,
    Video,
}

impl Mode {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Voice => "voice",
            Self::Video => "video",
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Media {
    pub(super) video: bool,
    screen_send: bool,
    screen_receive: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Track {
    revision: u64,
    caps: Option<Media>,
    camera: bool,
    request: Option<u64>,
    // Only the caller's home issues decisions for the callee's request.
    decision: Option<(u64, bool)>,
}

impl Track {
    pub(super) fn validate_ring(self, mode: Mode) -> Result<()> {
        ensure!(
            self.revision > 0
                && self.request.is_none()
                && self.decision.is_none()
                && match mode {
                    Mode::Voice => !self.camera,
                    Mode::Video => self.caps.is_some_and(|m| m.video),
                },
            Denied::Invalid
        );
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Pair {
    pub(super) mode: Mode,
    pub(super) tracks: [Track; 2],
}

impl Pair {
    pub(super) fn new(mode: Mode, caps: Option<Media>) -> Self {
        let mut pair = Self {
            mode,
            ..Self::default()
        };
        pair.select(0, caps, mode);
        pair
    }

    pub(super) fn select(&mut self, side: usize, caps: Option<Media>, intent: Mode) {
        self.tracks[side] = Track {
            revision: 1,
            caps,
            camera: intent == Mode::Video && caps.is_some_and(|m| m.video),
            ..Default::default()
        };
    }

    fn can_present(&self, side: usize) -> bool {
        self.tracks[side].caps.is_some_and(|m| m.screen_send)
            && self.tracks[1 - side].caps.is_some_and(|m| m.screen_receive)
    }

    fn presenting(&self, side: usize) -> bool {
        let Some(id) = self.tracks[side].request else {
            return false;
        };
        self.can_present(side) && (side == 0 || self.tracks[0].decision == Some((id, true)))
    }

    // One ordering point even when homes receive simultaneous Start taps.
    // A refusal never becomes an implicit grant after the other party stops.
    fn arbitrate(&mut self) {
        let Some(id) = self.tracks[1].request else {
            if self.tracks[0].decision.take().is_some() {
                self.tracks[0].revision += 1;
            }
            return;
        };
        let allowed = self.can_present(1) && self.tracks[0].request.is_none();
        if let Some((old, granted)) = self.tracks[0].decision
            && old == id
            && (!granted || allowed)
        {
            return;
        }
        self.tracks[0].decision = Some((id, allowed));
        self.tracks[0].revision += 1;
    }

    pub(super) fn screen(&mut self, side: usize, enabled: bool, local_pair: bool) -> Result<()> {
        if enabled {
            ensure!(
                self.can_present(side) && !self.presenting(1 - side)
                    // After withdrawing receive support, wait for the callee to
                    // acknowledge a revocation before starting a new capture.
                    && (side != 0 || self.tracks[0].request.is_some()
                        || self.tracks[1].request.is_none()),
                Denied::CallUnavailable
            );
        }
        let track = &mut self.tracks[side];
        if track.request.is_some() != enabled {
            track.revision += 1;
            track.request = enabled.then_some(track.revision);
        }
        if local_pair {
            self.arbitrate();
        }
        Ok(())
    }

    pub(super) fn camera(&mut self, side: usize, enabled: bool) -> Result<()> {
        ensure!(
            !enabled || self.tracks.iter().all(|t| t.caps.is_some_and(|m| m.video)),
            Denied::CallUnavailable
        );
        let track = &mut self.tracks[side];
        if track.camera != enabled {
            track.camera = enabled;
            track.revision += 1;
        }
        Ok(())
    }

    pub(super) fn renew(&mut self, side: usize, caps: Option<Media>, local_pair: bool) -> bool {
        let track = &mut self.tracks[side];
        if track.caps == caps {
            return false;
        }
        track.caps = caps;
        track.revision += 1;
        if !caps.is_some_and(|m| m.video) {
            track.camera = false;
        }
        if !caps.is_some_and(|m| m.screen_send) {
            track.request = None;
        }
        if local_pair {
            self.reconcile(1 - side);
        }
        if local_pair || side == 0 {
            self.arbitrate();
        }
        true
    }

    fn reconcile(&mut self, side: usize) {
        let peer = self.tracks[1 - side];
        let local = &mut self.tracks[side];
        let old = *local;
        if !peer.caps.is_some_and(|m| m.video) {
            local.camera = false;
        }
        if !peer.caps.is_some_and(|m| m.screen_receive)
            || (side == 1
                && peer
                    .decision
                    .is_some_and(|(id, ok)| !ok && local.request == Some(id)))
        {
            local.request = None;
        }
        if old != *local {
            local.revision += 1;
        }
    }

    pub(super) fn receive(&mut self, local: usize, incoming: Track) -> Result<bool> {
        let current = self.tracks[1 - local];
        ensure!(
            incoming.revision > 0
                && incoming.decision.is_none_or(|(id, _)| local == 1
                    && id > 0
                    && id <= self.tracks[local].revision)
                && (!incoming.camera || incoming.caps.is_some_and(|m| m.video))
                && incoming.request.is_none_or(|id| id > 0
                    && id <= incoming.revision
                    && incoming.caps.is_some_and(|m| m.screen_send))
                && !(incoming.request.is_some()
                    && incoming.decision.is_some_and(|(_, granted)| granted)),
            Denied::Invalid
        );
        if incoming.revision <= current.revision {
            return Ok(false);
        }
        self.tracks[1 - local] = incoming;
        self.reconcile(local);
        if local == 0 {
            self.arbitrate();
        }
        Ok(true)
    }

    pub(super) fn has_caps(&self, side: usize) -> bool {
        self.tracks[side].caps.is_some()
    }

    pub(super) fn describe(&self, active: &mut Value, side: usize, connected: bool) {
        let local = self.tracks[side];
        let peer = self.tracks[1 - side];
        if let Some(own) = local.caps {
            active["camera"] = json!(local.camera);
            if connected && let Some(other) = peer.caps {
                active["peerMedia"] = json!(other);
                if own.video && other.video {
                    active["peerCamera"] = json!(peer.camera);
                }
                if self.can_present(side) {
                    active["screen"] = json!(self.presenting(side));
                    active["screenPending"] =
                        json!(local.request.is_some() && !self.presenting(side));
                }
                if self.can_present(1 - side) {
                    active["peerScreen"] = json!(self.presenting(1 - side));
                }
            }
        }
    }
}

#[test]
fn simultaneous_presentations_have_one_winner_and_old_grants_cannot_restart_capture() -> Result<()>
{
    let both = Some(Media {
        video: true,
        screen_send: true,
        screen_receive: true,
    });
    let pair = || {
        let mut p = Pair::new(Mode::Voice, both);
        p.select(1, both, Mode::Voice);
        p
    };
    let (mut a, mut b) = (pair(), pair());
    b.screen(1, true, false)?;
    a.screen(0, true, false)?;
    assert!(a.presenting(0) && !b.presenting(1));
    a.receive(0, b.tracks[1])?;
    b.receive(1, a.tracks[0])?;
    assert!(b.presenting(0) && !b.presenting(1));
    assert_eq!(b.tracks[1].request, None);
    a.receive(0, b.tracks[1])?;
    a.screen(0, false, false)?;
    b.receive(1, a.tracks[0])?;
    assert!(!b.presenting(1));
    b.screen(1, true, false)?;
    a.receive(0, b.tracks[1])?;
    let stale = a.tracks[0];
    b.screen(1, false, false)?;
    b.screen(1, true, false)?;
    b.receive(1, stale)?;
    assert!(!b.presenting(1));
    a.receive(0, b.tracks[1])?;
    b.receive(1, a.tracks[0])?;
    assert!(b.presenting(1) && !a.presenting(0));
    assert!(a.screen(0, true, false).is_err());
    a.renew(
        0,
        Some(Media {
            screen_receive: false,
            ..both.unwrap()
        }),
        false,
    );
    assert!(a.screen(0, true, false).is_err());
    b.receive(1, a.tracks[0])?;
    assert!(!b.presenting(1));
    a.receive(0, b.tracks[1])?;
    a.screen(0, true, false)?;
    assert!(a.presenting(0));
    Ok(())
}
