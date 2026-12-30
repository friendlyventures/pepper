//! Before and after a call use System Sounds. During live audio use the
//! local playback queue so the cue follows the selected endpoint.
use std::time::{Duration, Instant};
#[cfg(windows)]
use std::{
    io::{self, Read},
    sync::mpsc::channel,
    thread,
};
#[cfg(windows)]
use windows::{
    UI::{
        Notifications::{ToastNotificationManager, ToastNotificationMode},
        Shell::FocusSessionManager,
    },
    Win32::{
        Media::Audio::{PlaySoundA, SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT, SND_SYSTEM},
        System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        UI::Shell::{QUNS_ACCEPTS_NOTIFICATIONS, SHQueryUserNotificationState},
    },
    core::PCSTR,
};

#[cfg(windows)]
pub(super) fn permitted() -> bool {
    // Older Windows versions lack one or both WinRT queries. Always check
    // the shell as well for locked sessions, presentations and quiet time.
    let shell = unsafe { SHQueryUserNotificationState() };
    shell.is_ok_and(|s| s == QUNS_ACCEPTS_NOTIFICATIONS)
        && !ToastNotificationManager::GetDefault()
            .and_then(|m| m.NotificationMode())
            .is_ok_and(|m| m != ToastNotificationMode::Unrestricted)
        && !FocusSessionManager::GetDefault()
            .and_then(|m| m.IsFocusActive())
            .unwrap_or(false)
}

macro_rules! wave {
    ($cue:literal) => {
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../packages/call-tones/",
            $cue,
            ".wav"
        ))
    };
}

#[cfg(windows)]
pub(crate) fn play(cue: &str) {
    let (wav, repeat): (&'static [u8], bool) = match cue {
        "incoming" => (wave!("incoming"), true),
        "connecting" => (wave!("connecting"), true),
        "ringback" => (wave!("ringback"), true),
        "busy" => (wave!("busy"), false),
        "disconnected" => (wave!("disconnected"), false),
        _ => return,
    };
    let (tx, rx) = channel();
    thread::spawn(move || {
        // Any input, including parent exit / pipe closure, cancels playback.
        let _ = io::stdin().read(&mut [0u8]);
        let _ = tx.send(());
    });
    let mut flags = SND_ASYNC | SND_MEMORY | SND_NODEFAULT | SND_SYSTEM;
    let duration = if repeat {
        flags |= SND_LOOP;
        Duration::from_secs(30)
    } else {
        // Pinned mono 16 kHz PCM16 plus a small device drain interval.
        Duration::from_millis(((wav.len() - 44) / 32) as u64 + 100)
    };
    unsafe {
        if RoInitialize(RO_INIT_MULTITHREADED).is_err() {
            return;
        }
        // SND_MEMORY consumes a RIFF image. Its static bytes outlive the
        // asynchronous playback. No name lookup or fallback system beep.
        if permitted()
            && rx.try_recv().is_err()
            && PlaySoundA(PCSTR(wav.as_ptr()), None, flags).as_bool()
        {
            println!("playing");
            let start = Instant::now();
            while let Some(left) = duration.checked_sub(start.elapsed()) {
                if rx
                    .recv_timeout(left.min(Duration::from_millis(250)))
                    .is_ok()
                    || !permitted()
                {
                    break;
                }
            }
            let _ = PlaySoundA(PCSTR::null(), None, SND_NODEFAULT);
        }
        RoUninitialize();
    }
}

// Standalone cues never open an input and use PulseAudio's event role.
#[cfg(target_os = "linux")]
pub(crate) fn play(cue: &str) {
    use std::{io::Read, sync::mpsc, thread};
    let (wav, repeat): (&'static [u8], bool) = match cue {
        "incoming" => (wave!("incoming"), true),
        "connecting" => (wave!("connecting"), true),
        "ringback" => (wave!("ringback"), true),
        "busy" => (wave!("busy"), false),
        "disconnected" => (wave!("disconnected"), false),
        _ => return,
    };
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0u8]);
        let _ = tx.send(());
    });
    let Ok(mut stream) = super::audio::Stream::event() else {
        return;
    };
    let mut tone = Live {
        repeat,
        data: &wav[44..],
        position: 0,
        until: Instant::now() + Duration::from_secs(30),
    };
    println!("playing");
    let mut active = true;
    while active && rx.try_recv().is_err() && stream.step().is_ok() {
        if stream.render(|pcm| active = tone.mix(pcm)).is_err() {
            return;
        }
        thread::sleep(Duration::from_millis(2));
    }
    // Drain the short final fragment, unless the owner has already closed.
    let until = Instant::now() + Duration::from_millis(100);
    while Instant::now() < until && rx.try_recv().is_err() && stream.step().is_ok() {
        thread::sleep(Duration::from_millis(2));
    }
}

// At 48 kHz each 16 kHz source sample spans three output samples. Retain
// the interpolation phase between arbitrary WASAPI packet boundaries.
pub(super) struct Live {
    repeat: bool,
    data: &'static [u8],
    position: usize,
    until: Instant,
}

impl Live {
    pub fn start(cue: &str) -> Option<Self> {
        let (bytes, ms): (&'static [u8], u64) = match cue {
            "connected" => (wave!("connected"), 1000),
            "reconnecting" => (wave!("reconnecting"), 30000),
            _ => return None,
        };
        Some(Self {
            repeat: cue == "reconnecting",
            data: &bytes[44..],
            position: 0,
            until: Instant::now() + Duration::from_millis(ms),
        })
    }

    pub fn mix(&mut self, out: &mut [i16]) -> bool {
        if Instant::now() >= self.until {
            return false;
        }
        let sample = |i| i16::from_le_bytes([self.data[i], self.data[i + 1]]) as i32;
        for pcm in out {
            let offset = self.position / 3 * 2;
            let a = sample(offset);
            let b = sample((offset + 2) % self.data.len());
            *pcm = pcm.saturating_add((a + (b - a) * (self.position % 3) as i32 / 3) as i16);
            self.position += 1;
            if self.position == self.data.len() / 2 * 3 {
                if !self.repeat {
                    return false;
                }
                self.position = 0;
            }
        }
        true
    }
}

#[cfg(test)]
#[test]
fn progress_mix_preserves_source_rate_packet_boundaries_and_end() {
    let mut connected = Live::start("connected").unwrap();
    let mut samples = vec![0i16; connected.data.len() / 2 * 3 + 50];
    assert!(connected.mix(&mut samples[..127]));
    assert!(!connected.mix(&mut samples[127..]));
    for (chunk, actual) in connected
        .data
        .as_chunks::<2>()
        .0
        .iter()
        .zip(samples.iter().step_by(3))
    {
        assert_eq!(i16::from_le_bytes(*chunk), *actual);
    }
    assert_eq!(samples[samples.len() - 50..], [0; 50]);
    let mut reconnect = Live::start("reconnecting").unwrap();
    let mut looped = vec![0i16; reconnect.data.len() / 2 * 3 * 2];
    assert!(reconnect.mix(&mut looped));
    let (a, b) = looped.split_at(looped.len() / 2);
    assert_eq!(a, b);
    assert!(a.iter().any(|s| *s != 0));
    reconnect.until = Instant::now();
    let mut remote = [55i16; 80];
    assert!(!reconnect.mix(&mut remote));
    assert_eq!(remote, [55; 80]);
}
