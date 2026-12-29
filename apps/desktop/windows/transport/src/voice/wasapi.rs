//! Each helper has one COM thread. WASAPI supplies events at the engine's
//! cadence. Limit queued output to 20 ms, irrespective of device buffer size.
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
            Com::{
                CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
            },
            Threading::{CreateEventW, WaitForMultipleObjects},
        },
    },
    core::Result,
};

pub struct Apartment;
impl Apartment {
    pub fn enter() -> Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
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
    client: IAudioClient2,
    event: Event,
    frames: Frames,
    progress: Instant,
}

impl Stream {
    fn open(devices: &IMMDeviceEnumerator, flow: EDataFlow) -> Result<Self> {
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
            let device = devices.GetDefaultAudioEndpoint(flow, eCommunications)?;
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
                client,
                event,
                frames: Frames::new(),
                progress: Instant::now(),
            })
        }
    }
}

pub struct Audio {
    capture: IAudioCaptureClient,
    render: IAudioRenderClient,
    input: Stream,
    output: Stream,
    capacity: u32,
    muted: bool,
    flush: bool,
}

impl Audio {
    pub fn start(muted: bool) -> Result<Self> {
        unsafe {
            let devices = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let output = Stream::open(&devices, eRender)?;
            let input = Stream::open(&devices, eCapture)?;
            let capacity = output.client.GetBufferSize()?.min(N as u32);
            let mut audio = Self {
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

    pub fn mute(&mut self, muted: bool) {
        self.input.frames.discard();
        self.muted = muted;
        // Drain packets already recorded by the hardware during mute.
        self.flush = !muted;
    }

    pub fn pump(&mut self, handle: u64) -> Result<()> {
        let events = [self.input.event.0, self.output.event.0];
        let ready = unsafe { WaitForMultipleObjects(&events, false, 1000) };
        if ready != WAIT_OBJECT_0 && ready.0 != WAIT_OBJECT_0.0 + 1 {
            return Err(E_FAIL.into());
        }
        self.capture_ready(handle)?;
        self.render_ready(handle)?;
        if self.input.progress.elapsed() > Duration::from_secs(2)
            || self.output.progress.elapsed() > Duration::from_secs(2)
        {
            return Err(E_FAIL.into());
        }
        Ok(())
    }

    fn capture_ready(&mut self, handle: u64) -> Result<()> {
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
                    ok = !data.is_null()
                        && data.cast::<i16>().is_aligned()
                        && self.input.frames.capture(
                            std::slice::from_raw_parts(data.cast::<i16>(), count as usize),
                            |pcm| engine::capture(handle, pcm),
                        );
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

    fn render_ready(&mut self, handle: u64) -> Result<()> {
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
                .render(&mut samples[..count as usize], || engine::playout(handle));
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
