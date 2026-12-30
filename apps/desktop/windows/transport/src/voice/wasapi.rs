//! Each helper has one audio thread. WASAPI supplies events at the engine's
//! cadence. Limit queued output to 20 ms, irrespective of device buffer size.
use super::devices;
use crate::frames::{Frames, N};
use pepper_iroh_native::voice as engine;
use std::{
    ptr,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{CloseHandle, E_FAIL, HANDLE, WAIT_OBJECT_0},
        Media::Audio::*,
        System::{
            Com::CLSCTX_ALL,
            Threading::{CreateEventW, WaitForMultipleObjects},
            WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        },
    },
    core::Result,
};

pub struct Apartment;
impl Apartment {
    pub fn enter() -> Result<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}
struct Event(HANDLE);
impl Drop for Event {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct Stream {
    id: String,
    client: IAudioClient2,
    event: Event,
    frames: Frames,
    progress: Instant,
}

impl Stream {
    fn open(device: IMMDevice) -> Result<Self> {
        // Use the default communications endpoints and system effects. Do
        // not request raw/exclusive mode or assume a device provides AEC.
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 96000,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        unsafe {
            let event = Event(CreateEventW(None, false, false, None)?);
            let id = devices::id(&device)?;
            let client: IAudioClient2 = device.Activate(CLSCTX_ALL, None)?;
            client.SetClientProperties(&AudioClientProperties {
                cbSize: size_of::<AudioClientProperties>() as u32,
                eCategory: AudioCategory_Communications,
                ..Default::default()
            })?;
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                200_000,
                0,
                &format,
                None,
            )?;
            client.SetEventHandle(event.0)?;
            Ok(Self {
                id,
                client,
                event,
                frames: Frames::new(),
                progress: Instant::now(),
            })
        }
    }
}

pub struct Audio {
    tone: Option<super::tones::Live>,
    audible: Option<bool>,
    devices: IMMDeviceEnumerator,
    changes: std::sync::mpsc::Receiver<devices::Snapshot>,
    options: Vec<devices::Output>,
    menu: Vec<String>,
    automatic: bool,
    capture: IAudioCaptureClient,
    render: IAudioRenderClient,
    input: Stream,
    output: Stream,
    capacity: u32,
    muted: bool,
    flush: bool,
}

#[derive(Clone, Copy)]
pub enum Source {
    Direct(u64),
    Group(u64, Instant),
}

impl Source {
    fn capture(self, frame: &crate::frames::Frame) -> bool {
        match self {
            Self::Direct(handle) => engine::capture(handle, frame),
            Self::Group(handle, until) => Instant::now() < until && engine::group::capture(handle, frame),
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

impl Audio {
    // Neither partial packets nor queued microphone samples can cross a roster change.
    pub fn reset_mix(&mut self) {
        self.output.frames.discard();
        self.input.frames.discard();
        self.flush = true;
    }

    pub fn start(muted: bool) -> Result<Self> {
        unsafe {
            let devices = devices::enumerator()?;
            let output = Stream::open(devices::default(&devices, eRender)?)?;
            let input = Stream::open(devices::default(&devices, eCapture)?)?;
            let capacity = output.client.GetBufferSize()?.min(N as u32);
            let mut audio = Self {
                tone: None,
                audible: None,
                devices,
                changes: devices::watch(),
                options: Vec::new(),
                menu: Vec::new(),
                automatic: true,
                capture: input.client.GetService()?,
                render: output.client.GetService()?,
                input,
                output,
                capacity,
                muted,
                flush: false,
            };
            audio.output.client.Start()?;
            audio.input.client.Start()?;
            let now = Instant::now();
            audio.input.progress = now;
            audio.output.progress = now;
            Ok(audio)
        }
    }

    pub fn route(&self) -> &'static str {
        self.options
            .iter()
            .find(|d| d.id == self.output.id)
            .map_or("other", |d| d.kind)
    }

    pub fn outputs(&mut self) -> serde_json::Value {
        self.menu = self.options.iter().map(|d| d.id.clone()).collect();
        let selected = if self.automatic {
            Some(0)
        } else {
            self.menu
                .iter()
                .position(|id| id == &self.output.id)
                .map(|i| i + 1)
        };
        let names: Vec<_> = self.options.iter().map(|d| &d.name).collect();
        serde_json::json!({"names":names, "selected":selected})
    }

    pub fn select(&mut self, index: usize) -> bool {
        let menu = std::mem::take(&mut self.menu);
        let target = if index == 0 {
            devices::default(&self.devices, eRender)
        } else if let Some(id) = menu.get(index - 1) {
            devices::active(&self.devices, id)
        } else {
            return false;
        };
        let Ok(device) = target else { return false };
        if devices::id(&device).ok().as_ref() != Some(&self.output.id)
            && self.replace_output(device).is_err()
        {
            return false;
        }
        self.automatic = index == 0;
        true
    }

    fn replace_output(&mut self, device: IMMDevice) -> Result<()> {
        let mut output = Stream::open(device)?;
        unsafe {
            let capacity = output.client.GetBufferSize()?.min(N as u32);
            let render = output.client.GetService()?;
            output.client.Start()?;
            let _ = self.output.client.Stop();
            output.progress = Instant::now();
            self.render = render;
            self.output = output;
            self.capacity = capacity;
        }
        Ok(())
    }

    fn replace_input(&mut self) -> Result<()> {
        let mut input = Stream::open(devices::default(&self.devices, eCapture)?)?;
        unsafe {
            let capture = input.client.GetService()?;
            input.client.Start()?;
            let _ = self.input.client.Stop();
            input.progress = Instant::now();
            self.capture = capture;
            self.input = input;
            self.flush = true;
        }
        Ok(())
    }

    pub fn tone(&mut self, cue: &str) -> bool {
        self.tone = super::tones::Live::start(cue);
        cue == "stop" || (self.audible != Some(false) && self.tone.is_some())
    }

    pub fn mute(&mut self, muted: bool) {
        self.input.frames.discard();
        self.muted = muted;
        // Drain packets already recorded by the hardware during mute.
        self.flush = !muted;
    }

    pub fn pump(&mut self, source: Source) -> Result<()> {
        if let Ok(snapshot) = self.changes.try_recv() {
            self.audible = Some(snapshot.audible);
            self.options = snapshot.outputs;
            if snapshot.input != self.input.id {
                let _ = self.replace_input();
            }
            if self.automatic
                && snapshot.output != self.output.id
                && let Ok(device) = devices::default(&self.devices, eRender)
            {
                let _ = self.replace_output(device);
            }
        }
        let events = [self.input.event.0, self.output.event.0];
        let ready = unsafe { WaitForMultipleObjects(&events, false, 1000) };
        if ready != WAIT_OBJECT_0 && ready.0 != WAIT_OBJECT_0.0 + 1 {
            return Err(E_FAIL.into());
        }
        if matches!(source, Source::Group(_, until) if Instant::now() >= until) {
            return Err(E_FAIL.into());
        }
        let invalidated = |e: &windows::core::Error| {
            matches!(
                e.code(),
                AUDCLNT_E_DEVICE_INVALIDATED | AUDCLNT_E_RESOURCES_INVALIDATED
            )
        };
        if let Err(e) = self.capture_ready(source) {
            if !invalidated(&e) {
                return Err(e);
            }
            self.replace_input()?;
        }
        if let Err(e) = self.render_ready(source) {
            if !invalidated(&e) {
                return Err(e);
            }
            self.replace_output(devices::default(&self.devices, eRender)?)?;
            self.automatic = true;
        }
        if self.input.progress.elapsed() > Duration::from_secs(2)
            || self.output.progress.elapsed() > Duration::from_secs(2)
        {
            return Err(E_FAIL.into());
        }
        Ok(())
    }

    fn capture_ready(&mut self, source: Source) -> Result<()> {
        // A silent packet is allowed to have no data pointer. Every successful
        // nonempty GetBuffer must be paired with ReleaseBuffer on this thread.
        unsafe {
            for _ in 0..8 {
                if self.capture.GetNextPacketSize()? == 0 {
                    break;
                }
                let (mut data, mut count, mut flags) = (ptr::null_mut(), 0, 0);
                self.capture
                    .GetBuffer(&mut data, &mut count, &mut flags, None, None)?;
                if count == 0 {
                    break;
                }
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                if flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0 {
                    self.input.frames.discard();
                }
                let mut ok = true;
                if !self.muted && !self.flush && !silent {
                    ok = !data.is_null() && data.cast::<i16>().is_aligned();
                    if ok {
                        self.input.frames.capture(
                            std::slice::from_raw_parts(data.cast::<i16>(), count as usize),
                            |pcm| source.capture(pcm),
                        );
                    }
                } else {
                    self.input.frames.discard();
                }
                self.capture.ReleaseBuffer(count)?;
                if !ok {
                    return Err(E_FAIL.into());
                }
                self.input.progress = Instant::now();
                if self.flush {
                    self.flush = self.capture.GetNextPacketSize()? != 0;
                }
            }
        }
        Ok(())
    }

    fn render_ready(&mut self, source: Source) -> Result<()> {
        unsafe {
            let count = self
                .capacity
                .saturating_sub(self.output.client.GetCurrentPadding()?);
            if count == 0 {
                return Ok(());
            }
            let data = self.render.GetBuffer(count)?.cast::<i16>();
            if data.is_null() || !data.is_aligned() {
                self.render
                    .ReleaseBuffer(count, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)?;
                return Err(E_FAIL.into());
            }
            // Copy exactly the number of mono samples granted by GetBuffer.
            let mut samples = [0; N];
            self.output
                .frames
                .render(&mut samples[..count as usize], || source.playout());
            if let (Some(tone), Some(audible)) = (&mut self.tone, self.audible)
                && (!audible || !tone.mix(&mut samples[..count as usize]))
            {
                self.tone = None;
            }
            ptr::copy_nonoverlapping(samples.as_ptr(), data, count as usize);
            self.render.ReleaseBuffer(count, 0)?;
            self.output.progress = Instant::now();
        }
        Ok(())
    }
}

impl Drop for Audio {
    fn drop(&mut self) {
        unsafe {
            let _ = self.input.client.Stop();
            let _ = self.output.client.Stop();
        }
    }
}
