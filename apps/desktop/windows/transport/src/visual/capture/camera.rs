//! A single outstanding asynchronous read keeps cancellation independent of
//! a stalled or unplugged camera. No COM pointers cross the callback boundary.
use super::*;
use std::{
    ptr,
    sync::{
        Arc, OnceLock,
        mpsc::{self, RecvTimeoutError, SyncSender},
    },
};
use windows::{
    Win32::{Media::MediaFoundation::*, System::Com::CoTaskMemFree},
    core::{HRESULT, Ref, implement},
};

const STREAM: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

fn attributes() -> Result<IMFAttributes> {
    let mut attrs = None;
    unsafe {
        MFCreateAttributes(&mut attrs, 4)?;
    }
    attrs.ok_or_else(|| E_FAIL.into())
}

// Enumerating activation objects does not start a media source. The
// eligibility path returns only presence, without reading any attribute.
pub(super) fn present() -> bool {
    let Ok(_mf) = super::super::Foundation::start() else {
        return false;
    };
    enumerate(false).is_ok_and(|(count, _)| count > 0)
}

fn enumerate(select: bool) -> Result<(u32, Option<IMFActivate>)> {
    let attrs = attributes()?;
    unsafe {
        attrs.SetGUID(
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
        )?;
        let mut list = ptr::null_mut();
        let mut count = 0;
        MFEnumDeviceSources(&attrs, &mut list, &mut count)?;
        if list.is_null() {
            return Err(E_FAIL.into());
        }
        // This entire array of owned COM references is allocated by MF.
        let devices = std::slice::from_raw_parts_mut(list, count as usize);
        let first = if select {
            devices.first_mut().and_then(Option::take)
        } else {
            None
        };
        ptr::drop_in_place(devices);
        CoTaskMemFree(Some(list.cast()));
        Ok((count, first))
    }
}

struct Camera(IMFMediaSource);
impl Drop for Camera {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Shutdown();
        }
    }
}

struct Reader(IMFSourceReader);
impl Drop for Reader {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Flush(STREAM);
        }
    }
}

struct Format {
    size: Size,
    rotation: u32,
    stride: usize,
}

fn dimensions(t: &IMFMediaType) -> Result<Size> {
    let packed = unsafe { t.GetUINT64(&MF_MT_FRAME_SIZE)? };
    let size = Size {
        width: (packed >> 32) as u32,
        height: packed as u32,
    };
    require(
        size.valid() && size.width.max(size.height) <= 1280 && size.width.min(size.height) <= 720,
    )?;
    Ok(size)
}

fn configure(reader: &IMFSourceReader, live: &dyn Fn() -> bool) -> Result<Format> {
    unsafe {
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
        reader.SetStreamSelection(STREAM, true)?;
        let mut choices = Vec::new();
        for i in 0..256 {
            if !live() {
                return Err(E_ABORT.into());
            }
            let Ok(t) = reader.GetNativeMediaType(STREAM, i) else {
                break;
            };
            let Ok(size) = dimensions(&t) else { continue };
            let rate = t.GetUINT64(&MF_MT_FRAME_RATE).unwrap_or_default();
            let Some(fps) = (rate >> 32)
                .checked_mul(1000)
                .and_then(|v| v.checked_div(rate & 0xffffffff))
            else {
                continue;
            };
            if !(10_000..=60_000).contains(&fps) {
                continue;
            }
            let subtype = t.GetGUID(&MF_MT_SUBTYPE)?;
            if ![MFVideoFormat_NV12, MFVideoFormat_YUY2, MFVideoFormat_MJPG].contains(&subtype) {
                continue;
            }
            let score = (
                fps.abs_diff(30000) < 1000,
                size.width * size.height,
                subtype == MFVideoFormat_NV12,
            );
            choices.push((score, t));
        }
        choices.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
        for (_, t) in choices {
            if !live() {
                return Err(E_ABORT.into());
            }
            if reader.SetCurrentMediaType(STREAM, None, &t).is_err() {
                continue;
            }
            if t.GetGUID(&MF_MT_SUBTYPE)? != MFVideoFormat_NV12 {
                let out = MFCreateMediaType()?;
                out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
                out.SetUINT64(&MF_MT_FRAME_SIZE, t.GetUINT64(&MF_MT_FRAME_SIZE)?)?;
                out.SetUINT64(&MF_MT_FRAME_RATE, t.GetUINT64(&MF_MT_FRAME_RATE)?)?;
                if reader.SetCurrentMediaType(STREAM, None, &out).is_err() {
                    continue;
                }
            }
            let actual = reader.GetCurrentMediaType(STREAM)?;
            require(actual.GetGUID(&MF_MT_SUBTYPE)? == MFVideoFormat_NV12)?;
            let size = dimensions(&actual)?;
            let rotation = actual
                .GetUINT32(&MF_MT_VIDEO_ROTATION)
                .or_else(|_| t.GetUINT32(&MF_MT_VIDEO_ROTATION))
                .unwrap_or(0);
            require(matches!(rotation, 0 | 90 | 180 | 270))?;
            let stride = actual
                .GetUINT32(&MF_MT_DEFAULT_STRIDE)
                .unwrap_or(size.width) as usize;
            require((size.width as usize..=32768).contains(&stride))?;
            return Ok(Format {
                size,
                rotation,
                stride,
            });
        }
    }
    Err(E_FAIL.into())
}

impl Format {
    fn read(&self, sample: &IMFSample) -> Result<Vec<u8>> {
        unsafe {
            require(sample.GetBufferCount()? == 1)?;
            let buffer = sample.GetBufferByIndex(0)?;
            let len = self.size.nv12();
            if let Ok(plane) = buffer.cast::<IMF2DBuffer>() {
                require(plane.GetContiguousLength()? as usize == len)?;
                let mut packed = vec![0; len];
                plane.ContiguousCopyTo(&mut packed)?;
                return Ok(packed);
            }
            let mut data = ptr::null_mut();
            let mut length = 0;
            buffer.Lock(&mut data, None, Some(&mut length))?;
            let mut packed = Vec::new();
            let valid = !data.is_null()
                && length as usize == self.stride * self.size.height as usize * 3 / 2
                && pixels::pack(
                    std::slice::from_raw_parts(data, length as usize),
                    self.stride,
                    self.size,
                    &mut packed,
                )
                .is_some();
            buffer.Unlock()?;
            require(valid)?;
            Ok(packed)
        }
    }
}

#[implement(IMFSourceReaderCallback)]
struct Callback {
    format: Arc<OnceLock<Format>>,
    tx: SyncSender<Result<Option<Vec<u8>>>>,
}
impl IMFSourceReaderCallback_Impl for Callback_Impl {
    fn OnReadSample(
        &self,
        status: HRESULT,
        _: u32,
        flags: u32,
        _: i64,
        sample: Ref<IMFSample>,
    ) -> Result<()> {
        let result = (|| {
            status.ok()?;
            // Changed layouts, detached devices and EOF retire this source.
            require(flags & !(MF_SOURCE_READERF_STREAMTICK.0 as u32) == 0)?;
            let format = self.format.get().ok_or(E_FAIL)?;
            sample.as_ref().map(|s| format.read(s)).transpose()
        })();
        let _ = self.tx.try_send(result);
        Ok(())
    }
    fn OnFlush(&self, _: u32) -> Result<()> {
        Ok(())
    }
    fn OnEvent(&self, _: u32, _: Ref<IMFMediaEvent>) -> Result<()> {
        Ok(())
    }
}

pub(super) fn run(live: &dyn Fn() -> bool, deliver: &mut Sink<'_>) -> Result<()> {
    if !live() {
        return Err(E_ABORT.into());
    }
    let activation = enumerate(true)?.1.ok_or(E_FAIL)?;
    let attrs = attributes()?;
    let (tx, rx) = mpsc::sync_channel(1);
    let layout = Arc::new(OnceLock::new());
    let cb: IMFSourceReaderCallback = Callback {
        tx,
        format: layout.clone(),
    }
    .into();
    unsafe {
        attrs.SetUnknown(&MF_SOURCE_READER_ASYNC_CALLBACK, &cb)?;
        attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, 1)?;
        attrs.SetUINT32(&MF_LOW_LATENCY, 1)?;
        // The Camera guard owns shutdown, including partial setup failures.
        attrs.SetUINT32(&MF_SOURCE_READER_DISCONNECT_MEDIASOURCE_ON_SHUTDOWN, 1)?;
    }
    if !live() {
        return Err(E_ABORT.into());
    }
    let source = Camera(unsafe { activation.ActivateObject()? });
    if !live() {
        return Err(E_ABORT.into());
    }
    let reader = Reader(unsafe { MFCreateSourceReaderFromMediaSource(&source.0, &attrs)? });
    layout
        .set(configure(&reader.0, live)?)
        .map_err(|_| E_FAIL)?;
    let format = layout.get().ok_or(E_FAIL)?;
    let mut rotated = Vec::new();
    let mut last = Instant::now();
    let mut next = last;
    while live() {
        unsafe {
            reader.0.ReadSample(STREAM, 0, None, None, None, None)?;
        }
        let data = loop {
            if !live() {
                return Ok(());
            }
            if last.elapsed() > Duration::from_secs(5) {
                return Err(E_FAIL.into());
            }
            match rx.recv_timeout(Duration::from_millis(15)) {
                Ok(result) => break result?,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err(E_FAIL.into()),
            }
        };
        let Some(raw) = data else {
            continue;
        };
        last = Instant::now();
        if last < next {
            continue;
        }
        next = last + Duration::from_millis(30);
        let (size, data) = if format.rotation == 0 {
            (format.size, &raw)
        } else {
            let size = pixels::upright(&raw, format.size, format.rotation, &mut rotated)
                .ok_or(E_INVALIDARG)?;
            (size, &rotated)
        };
        if !deliver(size, data, false) {
            break;
        }
    }
    Ok(())
}
