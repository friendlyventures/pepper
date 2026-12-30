//! PulseAudio protocol (including PipeWire's PulseAudio server). Every
//! stream belongs to the call process and dies with its control pipe.
use super::{engine, tones};
use crate::frames::{Frames, N};
use std::{
    ffi::{CStr, c_char, c_int, c_uint, c_void},
    ptr::NonNull,
    thread,
    time::{Duration, Instant},
};

type Handle = *mut c_void;
unsafe extern "C" {
    fn pepper_pcm_open(mode: c_int) -> Handle;
    fn pepper_pcm_close(handle: Handle);
    fn pepper_pcm_input(handle: Handle, enabled: c_int) -> c_int;
    fn pepper_pcm_step(handle: Handle) -> c_int;
    fn pepper_pcm_read(handle: Handle, samples: *mut i16, capacity: usize) -> c_int;
    fn pepper_pcm_space(handle: Handle) -> c_int;
    fn pepper_pcm_write(handle: Handle, samples: *const i16, count: usize) -> c_int;
    fn pepper_pcm_list(handle: Handle) -> c_uint;
    fn pepper_pcm_label(handle: Handle, index: c_uint) -> *const c_char;
    fn pepper_pcm_device(handle: Handle) -> c_int;
    fn pepper_pcm_select(handle: Handle, index: c_uint) -> c_int;
    fn pepper_pcm_clear(handle: Handle);
}

// All calls happen synchronously on this thread. No PCM pointer outlives
// a call. The C side copies incoming data and asks Pulse to copy output.
pub(super) struct Stream(NonNull<c_void>);

impl Stream {
    fn open(mode: c_int) -> Result<Self, ()> {
        NonNull::new(unsafe { pepper_pcm_open(mode) })
            .map(Self)
            .ok_or(())
    }

    pub(super) fn event() -> Result<Self, ()> {
        Self::open(2)
    }

    fn raw(&self) -> Handle {
        self.0.as_ptr()
    }

    pub(super) fn step(&mut self) -> Result<(), ()> {
        if unsafe { pepper_pcm_step(self.raw()) } == 0 {
            return Err(());
        }
        Ok(())
    }

    pub(super) fn render(&mut self, fill: impl FnOnce(&mut [i16])) -> Result<(), ()> {
        let count = usize::try_from(unsafe { pepper_pcm_space(self.raw()) }).map_err(|_| ())?;
        if count != 0 {
            let mut buf = [0i16; N];
            let pcm = buf.get_mut(..count).ok_or(())?;
            fill(pcm);
            if unsafe { pepper_pcm_write(self.raw(), pcm.as_ptr(), count) } == 0 {
                return Err(());
            }
        }
        Ok(())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe { pepper_pcm_close(self.raw()) }
    }
}

pub(super) fn ready() -> bool {
    Stream::open(0).is_ok()
}

#[derive(Clone, Copy)]
pub(super) enum Source {
    Direct(u64),
    Group(u64, Instant),
}

impl Source {
    fn capture(self, frame: &crate::frames::Frame) -> bool {
        match self {
            Self::Direct(handle) => engine::capture(handle, frame),
            Self::Group(handle, until) => {
                Instant::now() < until && engine::group::capture(handle, frame)
            }
        }
    }

    fn playout(self) -> Option<crate::frames::Frame> {
        match self {
            Self::Direct(handle) => engine::playout(handle),
            Self::Group(handle, until) if Instant::now() < until => engine::group::playout(handle),
            _ => None,
        }
    }
}

pub(super) struct Audio {
    stream: Stream,
    capture: Frames,
    render: Frames,
    tone: Option<tones::Live>,
    muted: bool,
    failed: bool,
    selected: Option<String>,
    menu: Vec<String>,
}

impl Audio {
    pub fn start(muted: bool) -> Result<Self, ()> {
        let mut audio = Self {
            stream: Stream::open(1)?,
            capture: Frames::new(),
            render: Frames::new(),
            tone: None,
            muted,
            failed: false,
            selected: None,
            menu: Vec::new(),
        };
        audio.mute(muted);
        if audio.failed {
            return Err(());
        }
        Ok(audio)
    }

    pub fn reset_mix(&mut self) {
        self.render.discard();
        unsafe { pepper_pcm_clear(self.stream.raw()) };
        self.mute(self.muted);
    }

    pub fn mute(&mut self, muted: bool) {
        self.capture.discard();
        self.muted = muted;
        self.failed |= unsafe { pepper_pcm_input(self.stream.raw(), i32::from(!muted)) } == 0;
    }

    pub fn tone(&mut self, cue: &str) -> bool {
        self.tone = tones::Live::start(cue);
        cue == "stop" || self.tone.is_some()
    }

    pub fn route(&self) -> &'static str {
        match unsafe { pepper_pcm_device(self.stream.raw()) } {
            1 => "bluetooth",
            2 => "wired",
            3 => "speaker",
            _ => "other",
        }
    }

    pub fn outputs(&mut self) -> serde_json::Value {
        let handle = self.stream.raw();
        let count = unsafe { pepper_pcm_list(handle) };
        self.menu = (0..count)
            .map(|i| {
                // Index within the last snapshot. Label bytes are owned by
                // the stream and remain valid until the next enumeration.
                unsafe { CStr::from_ptr(pepper_pcm_label(handle, i)) }
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        let selected = self.selected.as_ref().map_or(Some(0), |name| {
            self.menu.iter().position(|s| s == name).map(|i| i + 1)
        });
        serde_json::json!({"names": self.menu, "selected": selected})
    }

    pub fn select(&mut self, index: usize) -> bool {
        let menu = std::mem::take(&mut self.menu);
        if index > menu.len() || unsafe { pepper_pcm_select(self.stream.raw(), index as u32) } == 0
        {
            return false;
        }
        self.selected = index.checked_sub(1).map(|i| menu[i].clone());
        true
    }

    pub fn pump(&mut self, source: Source) -> Result<(), ()> {
        if self.failed {
            return Err(());
        }
        self.stream.step()?;
        if !self.muted {
            let mut buf = [0i16; N * 3];
            for _ in 0..6 {
                match unsafe { pepper_pcm_read(self.stream.raw(), buf.as_mut_ptr(), buf.len()) } {
                    0 => break,
                    -2 => self.capture.discard(),
                    n if n > 0 => self
                        .capture
                        .capture(&buf[..n as usize], |f| source.capture(f)),
                    _ => return Err(()),
                }
            }
        }
        self.stream.render(|pcm| {
            self.render.render(pcm, || source.playout());
            if let Some(tone) = &mut self.tone
                && !tone.mix(pcm)
            {
                self.tone = None;
            }
        })?;
        thread::sleep(Duration::from_millis(2));
        Ok(())
    }
}
