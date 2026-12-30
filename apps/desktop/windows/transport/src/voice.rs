//! One disposable process owns one accepted call. The parent kills this
//! process on Close even if the worker is blocked in offer or connect.
//! Only the local control pipe is read here. No PCM crosses that pipe.
#[cfg(windows)]
mod wasapi;
#[cfg(windows)]
use wasapi as audio;
#[cfg(target_os = "linux")]
#[path = "linux/audio.rs"]
mod audio;
#[cfg(windows)]
mod devices;
mod group;
pub(super) mod tones;
#[cfg(all(windows, feature = "visual-call"))]
pub(super) mod visual;
#[cfg(all(target_os = "linux", feature = "linux-visual"))]
#[path = "linux/visual.rs"]
pub(super) mod visual;

pub(super) fn ready() -> bool {
    #[cfg(windows)]
    {
        devices::ready().is_ok()
    }
    #[cfg(target_os = "linux")]
    {
        audio::ready()
    }
}

use pepper_iroh_native::voice as engine;
use serde::Deserialize;
use std::{
    io::{self, BufRead, Read, Write},
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    GroupOpen,
    Group {
        sequence: u32,
        json: String,
        #[serde(skip, default = "Instant::now")]
        received: Instant,
    },
    Open {
        id: String,
        caller: bool,
        #[cfg(any(
            all(windows, feature = "visual-call"),
            all(target_os = "linux", feature = "linux-visual")
        ))]
        media: Option<visual::Media>,
    },
    #[cfg(any(
        all(windows, feature = "visual-call"),
        all(target_os = "linux", feature = "linux-visual")
    ))]
    Visual {
        sequence: u32,
        json: String,
    },
    Home {
        sequence: u32,
        json: String,
    },
    Retry {
        sequence: u32,
        json: String,
    },
    Probe {
        paired: String,
        home: String,
    },
    Confirm {
        paired: String,
        report: String,
    },
    Connect {
        offer: String,
        muted: bool,
    },
    ConnectObserved {
        offer: String,
        muted: bool,
    },
    Mute {
        muted: bool,
    },
    Route,
    Tone {
        cue: String,
    },
    Outputs,
    Select {
        index: usize,
    },
    Alive,
}

struct Session(u64);

impl Drop for Session {
    fn drop(&mut self) {
        engine::close(self.0);
    }
}

struct Replies(SyncSender<Vec<u8>>);

impl Replies {
    fn send(&self, value: impl serde::Serialize) -> Option<()> {
        let mut bytes = serde_json::to_vec(&value).ok()?;
        bytes.push(b'\n');
        self.0.try_send(bytes).ok()
    }
}

// Home leases must be usable while a direct dial is blocked. The dedicated
// control lane never touches WASAPI, never creates a call and serializes
// requests on the same handle. Sequenced replies can arrive out of order.
fn homes(handle: u64, requests: Receiver<(u32, String)>, replies: Replies) {
    for (sequence, json) in requests {
        let result = engine::home(handle, &json).unwrap_or_default();
        if replies
            .send(serde_json::json!({"sequence":sequence,"result":result}))
            .is_none()
        {
            break;
        }
    }
}

pub(super) fn run() {
    // Backpressure on stdout cannot stall the real-time audio loop.
    let (out, lines) = sync_channel::<Vec<u8>>(12);
    thread::spawn(move || {
        let mut output = io::stdout().lock();
        for line in lines {
            if output
                .write_all(&line)
                .and_then(|_| output.flush())
                .is_err()
            {
                std::process::exit(1);
            }
        }
    });
    let (control, requests) = sync_channel(4);
    let (retry, retries) = sync_channel(2);
    #[cfg(any(
        all(windows, feature = "visual-call"),
        all(target_os = "linux", feature = "linux-visual")
    ))]
    let (video, visuals) = sync_channel(12);
    let (tx, rx) = sync_channel(4);
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut line = Vec::new();
            if input
                .by_ref()
                .take(8193)
                .read_until(b'\n', &mut line)
                .is_err()
                || line.len() > 8192
                || !line.ends_with(b"\n")
                || serde_json::from_slice(&line)
                    .ok()
                    .is_none_or(|command| match command {
                        #[cfg(any(
                            all(windows, feature = "visual-call"),
                            all(target_os = "linux", feature = "linux-visual")
                        ))]
                        Command::Visual { sequence, json } => {
                            json.len() > 1024
                                || json.contains('\0')
                                || video.try_send((sequence, json, Instant::now())).is_err()
                        }
                        Command::Home { sequence, json } => {
                            json.len() > 4096
                                || json.contains('\0')
                                || control.try_send((sequence, json)).is_err()
                        }
                        Command::Retry { sequence, json } => {
                            json.len() > 4096
                                || json.contains('\0')
                                || retry.try_send((sequence, json)).is_err()
                        }
                        _ => line.len() > 4096 || tx.try_send(command).is_err(),
                    })
            {
                // On pipe loss or malformed input, immediately release both
                // endpoints, even if a driver or a network task is stuck.
                std::process::exit(1);
            }
        }
    });
    let _ = session(
        rx,
        requests,
        retries,
        Replies(out),
        #[cfg(any(
            all(windows, feature = "visual-call"),
            all(target_os = "linux", feature = "linux-visual")
        ))]
        visuals,
    );
}

fn session(
    commands: Receiver<Command>,
    requests: Receiver<(u32, String)>,
    retries: Receiver<(u32, String)>,
    replies: Replies,
    #[cfg(any(
        all(windows, feature = "visual-call"),
        all(target_os = "linux", feature = "linux-visual")
    ))]
    visuals: Receiver<(u32, String, Instant)>,
) -> Option<()> {
    let first = commands.recv_timeout(Duration::from_secs(5)).ok()?;
    if matches!(first, Command::GroupOpen) {
        return group::run(commands, replies);
    }
    let Command::Open {
        id,
        caller,
        #[cfg(any(
            all(windows, feature = "visual-call"),
            all(target_os = "linux", feature = "linux-visual")
        ))]
        media,
    } = first
    else {
        return None;
    };
    let call = Session(engine::create(&id, caller)?);
    #[cfg(any(
        all(windows, feature = "visual-call"),
        all(target_os = "linux", feature = "linux-visual")
    ))]
    let owner = match media {
        Some(media) => Some(media.enable(call.0)?),
        None => None,
    };
    let offer = engine::offer(call.0)?;
    let control = Replies(replies.0.clone());
    let handle = call.0;
    thread::spawn(move || homes(handle, requests, control));
    // Preparing a fresh socket can take seconds. Keep status, home lease
    // renewal and cancellation independent of that work and of audio.
    let redial = Replies(replies.0.clone());
    thread::spawn(move || homes(handle, retries, redial));
    replies.send(offer)?;
    // Discovery is optional, serial and single use. It never opens a device.
    // Keep the original socket and setup deadline even if observation fails.
    let setup = Instant::now();
    let next = || {
        commands
            .recv_timeout(Duration::from_secs(35).checked_sub(setup.elapsed())?)
            .ok()
    };
    let mut command = next()?;
    let mut observed = false;
    if let Command::Probe { paired, home } = command {
        let success = engine::probe(call.0, &paired, &home);
        replies.send(success)?;
        command = next()?;
        if let Command::Confirm {
            paired: owner,
            report,
        } = command
        {
            let revised = (success && owner == paired)
                .then(|| engine::confirm(call.0, &paired, &report))
                .flatten()
                .unwrap_or_default();
            observed = !revised.is_empty();
            replies.send(revised)?;
            command = next()?;
        }
    }
    let (connected, muted) = match command {
        Command::Connect { offer, muted } => (engine::connect(call.0, &offer), muted),
        Command::ConnectObserved { offer, muted } if observed => {
            (engine::connect_observed(call.0, &offer), muted)
        }
        _ => return None,
    };
    if !connected || !engine::mute(call.0, muted) {
        return None;
    }

    #[cfg(windows)]
    let _com = audio::Apartment::enter().ok()?;
    let mut audio = audio::Audio::start(muted).ok()?;
    #[cfg(all(windows, feature = "visual-call"))]
    if owner.is_some() || caller {
        let output = Replies(replies.0.clone());
        thread::spawn(move || visual::run(handle, owner, visuals, output));
    }
    #[cfg(all(target_os = "linux", feature = "linux-visual"))]
    if let Some(owner) = owner {
        let output = Replies(replies.0.clone());
        thread::spawn(move || visual::run(handle, owner, visuals, output));
    }
    replies.send(true)?;
    let mut heartbeat = Instant::now();
    while heartbeat.elapsed() < Duration::from_secs(10) {
        while let Ok(command) = commands.try_recv() {
            match command {
                Command::Mute { muted } => {
                    if !engine::mute(call.0, muted) {
                        return None;
                    }
                    audio.mute(muted);
                    replies.send(true)?;
                }
                Command::Alive => {
                    heartbeat = Instant::now();
                    replies.send(engine::alive(call.0))?;
                }
                Command::Route => replies.send(audio.route())?,
                Command::Tone { cue } => replies.send(audio.tone(&cue))?,
                Command::Outputs => replies.send(audio.outputs())?,
                Command::Select { index } => replies.send(audio.select(index))?,
                _ => return None,
            }
        }
        audio.pump(audio::Source::Direct(call.0)).ok()?;
    }
    None
}
