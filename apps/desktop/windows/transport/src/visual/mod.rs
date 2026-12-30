//! Opt-in Windows codec stage. Synchronous inbox transforms only, owned by a
//! dedicated MTA worker. Capture and presentation are separately gated.
//! Construct fresh codecs on a source/epoch change. Discard a codec after an
//! error and restart decoding at a validated IDR.
mod annex_b;
#[cfg(feature = "visual-capture")]
pub mod capture;
mod decoder;
#[cfg(feature = "visual-present")]
pub mod present;
pub use decoder::{Decoder, Frame};
#[cfg(test)]
mod tests;
pub use annex_b::Size;
use annex_b::{MAX_UNIT, encoded, validate};
use std::{marker::PhantomData, mem::ManuallyDrop, ptr, rc::Rc};
use windows::{
    Win32::{
        Foundation::E_INVALIDARG,
        Media::MediaFoundation::*,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize,
            },
            Variant::VARIANT,
        },
    },
    core::{GUID, Interface, Result},
};

fn require(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(E_INVALIDARG.into()) }
}

impl Size {
    fn packed(self) -> u64 {
        (u64::from(self.width) << 32) | u64::from(self.height)
    }

    fn nv12(self) -> usize {
        self.width as usize * self.height as usize * 3 / 2
    }
}

// Ties both the transforms and CoUninitialize to the creating thread.
pub struct Foundation(PhantomData<Rc<()>>);

impl Foundation {
    pub fn start() -> Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) {
                CoUninitialize();
                return Err(e);
            }
        }
        Ok(Self(PhantomData))
    }
}

impl Drop for Foundation {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

fn media_type(subtype: &GUID, size: Size) -> Result<IMFMediaType> {
    require(size.valid())?;
    unsafe {
        let media = MFCreateMediaType()?;
        media.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        media.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        media.SetUINT64(&MF_MT_FRAME_SIZE, size.packed())?;
        media.SetUINT64(&MF_MT_FRAME_RATE, 30 << 32 | 1)?;
        media.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1 << 32 | 1)?;
        media.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        Ok(media)
    }
}

fn input(bytes: &[u8], timestamp_us: u64) -> Result<IMFSample> {
    let time = timestamp_us
        .checked_mul(10)
        .and_then(|v| i64::try_from(v).ok())
        .ok_or(E_INVALIDARG)?;
    // Caller has validated raw dimensions or bounded encoded access unit.
    unsafe {
        let buffer = MFCreateMemoryBuffer(bytes.len() as u32)?;
        let mut dest = ptr::null_mut();
        buffer.Lock(&mut dest, None, None)?;
        ptr::copy_nonoverlapping(bytes.as_ptr(), dest, bytes.len());
        buffer.Unlock()?;
        buffer.SetCurrentLength(bytes.len() as u32)?;
        let sample = MFCreateSample()?;
        sample.AddBuffer(&buffer)?;
        sample.SetSampleTime(time)?;
        sample.SetSampleDuration(10_000_000 / 30)?;
        Ok(sample)
    }
}

fn copy_bytes(sample: &IMFSample, max: usize) -> Result<Vec<u8>> {
    unsafe {
        let total = sample.GetTotalLength()? as usize;
        require(total > 0 && total <= max)?;
        let buffer = sample.ConvertToContiguousBuffer()?;
        let mut data = ptr::null_mut();
        let mut length = 0;
        buffer.Lock(&mut data, None, Some(&mut length))?;
        let bytes = if length as usize == total && !data.is_null() {
            // The MF pointer is borrowed only until Unlock.
            Some(std::slice::from_raw_parts(data, total).to_vec())
        } else {
            None
        };
        buffer.Unlock()?;
        bytes.ok_or_else(|| E_INVALIDARG.into())
    }
}

fn start(mft: &IMFTransform) -> Result<()> {
    unsafe {
        mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
        mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
    }
}

fn drain(mft: &IMFTransform) -> Result<()> {
    unsafe {
        mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0)?;
        mft.ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0)
    }
}

// Bound both renegotiation and the number of queued pictures. A misbehaving
// transform cannot request unbounded buffers or spin on a format change.
fn outputs(
    mft: &IMFTransform,
    mut change: impl FnMut() -> Result<()>,
    mut consume: impl FnMut(u64, IMFSample) -> Result<()>,
) -> Result<()> {
    for _ in 0..8 {
        unsafe {
            let info = mft.GetOutputStreamInfo(0)?;
            let mut slot = MFT_OUTPUT_DATA_BUFFER::default();
            let provides =
                MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0;
            if info.dwFlags & provides as u32 == 0 {
                require(info.cbSize <= 8 * 1024 * 1024 && info.cbAlignment <= 4096)?;
                let sample = MFCreateSample()?;
                let buffer = MFCreateAlignedMemoryBuffer(
                    info.cbSize.max(1),
                    info.cbAlignment.max(16).next_power_of_two() - 1,
                )?;
                sample.AddBuffer(&buffer)?;
                slot.pSample = ManuallyDrop::new(Some(sample));
            }
            let result = mft.ProcessOutput(0, std::slice::from_mut(&mut slot), &mut 0);
            // windows-rs represents these two COM references as ManuallyDrop.
            // Release both even when the transform needs input or a new type.
            let sample = ManuallyDrop::take(&mut slot.pSample);
            drop(ManuallyDrop::take(&mut slot.pEvents));
            match result {
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(()),
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => change()?,
                Err(e) => return Err(e),
                Ok(()) => {
                    let sample = sample.ok_or(E_INVALIDARG)?;
                    let time = u64::try_from(sample.GetSampleTime()?).map_err(|_| E_INVALIDARG)?;
                    consume(time / 10, sample)?;
                }
            }
        }
    }
    Err(E_INVALIDARG.into())
}

pub struct Picture {
    pub timestamp_us: u64,
    pub keyframe: bool,
    pub annex_b: Vec<u8>,
}

pub struct Encoder<'a> {
    _runtime: &'a Foundation,
    mft: IMFTransform,
    api: ICodecAPI,
    size: Size,
    fps: u32,
    header: Vec<u8>,
    last: Option<u64>,
}

impl<'a> Encoder<'a> {
    pub fn new(runtime: &'a Foundation, size: Size, bitrate: u32) -> Result<Self> {
        Self::at_rate(runtime, size, bitrate, 30)
    }

    pub fn at_rate(runtime: &'a Foundation, size: Size, bitrate: u32, fps: u32) -> Result<Self> {
        require(matches!(fps, 15 | 30 | 60))?;
        require(size.valid() && (64_000..=20_000_000).contains(&bitrate))?;
        unsafe {
            let mft: IMFTransform =
                CoCreateInstance(&CLSID_MSH264EncoderMFT, None, CLSCTX_INPROC_SERVER)?;
            let api: ICodecAPI = mft.cast()?;
            api.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true))?;
            api.SetValue(&CODECAPI_AVEncMPVGOPSize, &VARIANT::from(120u32))?;
            let out = media_type(&MFVideoFormat_H264, size)?;
            out.SetUINT64(&MF_MT_FRAME_RATE, u64::from(fps) << 32 | 1)?;
            out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)?;
            // The inbox Baseline encoder produces zero B frames. Validate the
            // actual constraint flags from the SPS instead of assuming them.
            out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base.0 as u32)?;
            mft.SetOutputType(0, &out, 0)?;
            let raw = media_type(&MFVideoFormat_NV12, size)?;
            raw.SetUINT64(&MF_MT_FRAME_RATE, u64::from(fps) << 32 | 1)?;
            raw.SetUINT32(&MF_MT_DEFAULT_STRIDE, size.width)?;
            mft.SetInputType(0, &raw, 0)?;
            let active = mft.GetOutputCurrentType(0)?;
            let n = active
                .GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER)
                .unwrap_or_default();
            require(n <= 65536)?;
            let mut header = vec![0; n as usize];
            if n != 0 {
                active.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut header, None)?;
            }
            start(&mft)?;
            Ok(Self {
                _runtime: runtime,
                mft,
                api,
                size,
                fps,
                header,
                last: None,
            })
        }
    }

    pub fn push(
        &mut self,
        nv12: &[u8],
        timestamp_us: u64,
        force_idr: bool,
    ) -> Result<Vec<Picture>> {
        require(nv12.len() == self.size.nv12() && self.last.is_none_or(|t| timestamp_us > t))?;
        let sample = input(nv12, timestamp_us)?;
        unsafe {
            sample.SetSampleDuration(10_000_000 / i64::from(self.fps))?;
            if force_idr {
                self.api
                    .SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32))?;
            }
            self.mft.ProcessInput(0, &sample, 0)?;
        }
        self.last = Some(timestamp_us);
        self.read()
    }

    pub fn finish(self) -> Result<Vec<Picture>> {
        drain(&self.mft)?;
        self.read()
    }

    fn read(&self) -> Result<Vec<Picture>> {
        let mut frames = Vec::new();
        outputs(
            &self.mft,
            || Err(E_INVALIDARG.into()),
            |timestamp_us, sample| {
                let (annex_b, keyframe) =
                    encoded(copy_bytes(&sample, MAX_UNIT)?, self.size, &self.header)
                        .ok_or(E_INVALIDARG)?;
                frames.push(Picture {
                    timestamp_us,
                    annex_b,
                    keyframe,
                });
                Ok(())
            },
        )?;
        Ok(frames)
    }
}
