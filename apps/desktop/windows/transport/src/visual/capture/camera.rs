//! A single outstanding asynchronous read keeps cancellation independent of
//! a stalled or unplugged camera. No COM pointers cross the callback boundary.
use super::*;
use std::{
    hash::{DefaultHasher, Hash, Hasher},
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
    enumerate().is_ok_and(|devices| !devices.is_empty())
}

fn enumerate() -> Result<Vec<IMFActivate>> {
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
        let result = devices.iter_mut().filter_map(Option::take).collect();
        ptr::drop_in_place(devices);
        CoTaskMemFree(Some(list.cast()));
        Ok(result)
    }
}

fn attribute(attrs: &IMFAttributes, key: &windows::core::GUID) -> Option<Vec<u16>> {
    let mut value = vec![0; 4096];
    let mut length = 0;
    unsafe { attrs.GetString(key, &mut value, Some(&mut length)).ok()? };
    value.truncate(length as usize);
    (!value.is_empty()).then_some(value)
}

// Match across two enumerations by symbolic link, never by position or
// friendly name. The link itself stays in the helper process.
fn key(attrs: &IMFAttributes) -> Option<String> {
    let link = attribute(
        attrs,
        &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK,
    )?;
    let mut hash = DefaultHasher::new();
    link.hash(&mut hash);
    Some(format!("{:016x}", hash.finish()))
}

pub(super) fn options() -> Option<String> {
    let _mf = super::super::Foundation::start().ok()?;
    let mut choices = Vec::new();
    for device in enumerate().ok()?.iter().take(16) {
        let Some(id) = key(device) else { continue };
        let name = attribute(device, &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME)
            .map(|v| {
                String::from_utf16_lossy(&v)
                    .chars()
                    .take(80)
                    .collect::<String>()
            })
            .unwrap_or_default();
        choices.push(serde_json::json!({"id": id, "name": name}));
    }
    serde_json::to_string(&choices).ok()
}

fn select<T>(
    devices: impl IntoIterator<Item = T>,
    id: &str,
    identify: impl Fn(&T) -> Option<String>,
) -> Result<T> {
    let mut matching = devices
        .into_iter()
        .filter(|d| identify(d).as_deref() == Some(id));
    let selected = matching.next().ok_or(E_FAIL)?;
    require(matching.next().is_none())?;
    Ok(selected)
}

#[test]
fn camera_selection_survives_reordering_and_refuses_missing_or_ambiguous_sources() {
    let identify = |s: &&str| Some(s.to_string());
    assert_eq!(
        select(["second", "first"], "first", identify).unwrap(),
        "first"
    );
    assert!(select(["second"], "first", identify).is_err());
    assert!(select(["first", "first"], "first", identify).is_err());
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

#[derive(Debug, PartialEq, Eq)]
struct Format {
    size: Size,
    rotation: u32,
    stride: usize,
    yuy2: bool,
}

fn dimensions(t: &IMFMediaType) -> Result<Size> {
    let packed = unsafe { t.GetUINT64(&MF_MT_FRAME_SIZE)? };
    let size = Size {
        width: (packed >> 32) as u32,
        height: packed as u32,
    };
    require(size.valid())?;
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
                fps >= 29_000,
                size.width * size.height,
                fps >= 59_000,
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
            // Use the camera's native uncompressed format directly. A USB
            // camera need not have a working YUY2 -> NV12 transform.
            if t.GetGUID(&MF_MT_SUBTYPE)? == MFVideoFormat_MJPG {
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
            let rotation = t.GetUINT32(&MF_MT_VIDEO_ROTATION).unwrap_or(0);
            if let Ok(layout) = Format::from_type(&actual, rotation) {
                return Ok(layout);
            }
        }
    }
    Err(E_FAIL.into())
}

impl Format {
    fn from_type(actual: &IMFMediaType, fallback_rotation: u32) -> Result<Self> {
        unsafe {
            require(actual.GetGUID(&MF_MT_MAJOR_TYPE)? == MFMediaType_Video)?;
            let subtype = actual.GetGUID(&MF_MT_SUBTYPE)?;
            let yuy2 = subtype == MFVideoFormat_YUY2;
            require(yuy2 || subtype == MFVideoFormat_NV12)?;
            let size = dimensions(actual)?;
            let rotation = actual
                .GetUINT32(&MF_MT_VIDEO_ROTATION)
                .unwrap_or(fallback_rotation);
            require(matches!(rotation, 0 | 90 | 180 | 270))?;
            let pitch = size.width * if yuy2 { 2 } else { 1 };
            let stride = actual.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(pitch) as usize;
            require((pitch as usize..=32768).contains(&stride))?;
            Ok(Self {
                size,
                rotation,
                stride,
                yuy2,
            })
        }
    }

    fn read(&self, sample: &IMFSample) -> Result<Vec<u8>> {
        unsafe {
            let height = self.size.height as usize;
            let rows = if self.yuy2 { height } else { height * 3 / 2 };
            let pitch = self.size.width as usize * if self.yuy2 { 2 } else { 1 };
            let len = rows * pitch;
            // Some camera transforms return separate Y and UV buffers.
            // Bound their combined size before asking MF to coalesce them.
            let buffer = match sample.GetBufferCount()? {
                1 => sample.GetBufferByIndex(0)?,
                2 if !self.yuy2 => {
                    let bytes = sample.GetTotalLength()? as usize;
                    require(bytes == self.stride * rows || bytes == len)?;
                    sample.ConvertToContiguousBuffer()?
                }
                _ => return Err(E_INVALIDARG.into()),
            };
            if let Ok(plane) = buffer.cast::<IMF2DBuffer>() {
                require(plane.GetContiguousLength()? as usize == len)?;
                let mut packed = vec![0; len];
                plane.ContiguousCopyTo(&mut packed)?;
                return if self.yuy2 {
                    pixels::yuy2(&packed, pitch, self.size).ok_or_else(|| E_INVALIDARG.into())
                } else {
                    Ok(packed)
                };
            }
            let mut data = ptr::null_mut();
            let mut length = 0;
            buffer.Lock(&mut data, None, Some(&mut length))?;
            // Lock may provide tightly packed rows even when the media type
            // advertises a padded default stride. Never infer any other pitch.
            let stride = if length as usize == len {
                pitch
            } else {
                self.stride
            };
            let result = if !data.is_null() && length as usize == stride * rows {
                let bytes = std::slice::from_raw_parts(data, length as usize);
                if self.yuy2 {
                    pixels::yuy2(bytes, stride, self.size)
                } else {
                    let mut packed = Vec::new();
                    pixels::pack(bytes, stride, self.size, &mut packed).map(|_| packed)
                }
            } else {
                None
            };
            buffer.Unlock()?;
            result.ok_or_else(|| E_INVALIDARG.into())
        }
    }
}

enum Read {
    Frame(Option<Vec<u8>>),
    Recheck,
}

#[implement(IMFSourceReaderCallback)]
struct Callback {
    format: Arc<OnceLock<Format>>,
    tx: SyncSender<Result<Read>>,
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
            // Discovery and type notifications can accompany the first
            // sample. Discard it and verify the negotiated format on the
            // reader thread before consuming another. EOF/error still stop.
            let notify = (MF_SOURCE_READERF_NEWSTREAM.0
                | MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED.0
                | MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0
                | MF_SOURCE_READERF_ALLEFFECTSREMOVED.0) as u32;
            require(flags & !(notify | MF_SOURCE_READERF_STREAMTICK.0 as u32) == 0)?;
            if flags & notify != 0 {
                return Ok(Read::Recheck);
            }
            let format = self.format.get().ok_or(E_FAIL)?;
            Ok(Read::Frame(
                sample.as_ref().map(|s| format.read(s)).transpose()?,
            ))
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

pub(super) fn run(
    id: &str,
    rates: &Rates,
    live: &dyn Fn() -> bool,
    deliver: &mut Sink<'_>,
) -> Result<()> {
    if !live() {
        return Err(E_ABORT.into());
    }
    let activation = select(enumerate()?, id, |device| key(device))?;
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
    let actual = unsafe { reader.0.GetCurrentMediaType(STREAM)? };
    let rate = unsafe { actual.GetUINT64(&MF_MT_FRAME_RATE)? };
    let fps = ((rate >> 32) * 1000)
        .checked_div(rate & 0xffffffff)
        .ok_or(E_FAIL)?;
    rates.native.store(
        if fps >= 59_000 {
            60
        } else if fps >= 29_000 {
            30
        } else {
            15
        },
        Ordering::Relaxed,
    );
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
        let raw = match data {
            Read::Frame(Some(raw)) => raw,
            Read::Frame(None) => continue,
            Read::Recheck => {
                let current = unsafe { reader.0.GetCurrentMediaType(STREAM)? };
                require(Format::from_type(&current, format.rotation)? == *format)?;
                continue;
            }
        };
        last = Instant::now();
        let period = rates.period();
        if last + period / 6 < next {
            continue;
        }
        next = (next + period).max(last + period * 5 / 6);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::visual::{Decoder, Encoder, Foundation, input, media_type};
    #[test]
    fn webcam_accepts_tight_yuy2_from_a_padded_type_and_rejects_short_samples() -> Result<()> {
        let _runtime = Foundation::start()?;
        let size = Size {
            width: 640,
            height: 480,
        };
        let actual = media_type(&MFVideoFormat_YUY2, size)?;
        unsafe {
            actual.SetUINT32(&MF_MT_DEFAULT_STRIDE, 1344)?;
        }
        let format = Format::from_type(&actual, 0)?;
        let mut bytes = [81, 90, 81, 240].repeat(640 * 480 / 2);
        let frame = format.read(&input(&bytes, 0)?)?;
        assert_eq!(frame.len(), size.nv12());
        assert!(frame[..640 * 480].iter().all(|y| *y == 81));
        assert!(
            frame[640 * 480..]
                .as_chunks::<2>()
                .0
                .iter()
                .all(|uv| *uv == [90, 240])
        );
        bytes.pop();
        assert!(format.read(&input(&bytes, 0)?).is_err());
        Ok(())
    }

    #[test]
    fn camera_callbacks_accept_first_stream_notice_and_split_nv12_through_live_codec() -> Result<()>
    {
        let runtime = Foundation::start()?;
        let size = Size {
            width: 640,
            height: 480,
        };
        let actual = media_type(&MFVideoFormat_NV12, size)?;
        let format = Arc::new(OnceLock::from(Format::from_type(&actual, 0)?));
        let (tx, rx) = mpsc::sync_channel(1);
        let cb: IMFSourceReaderCallback = Callback { format, tx }.into();
        let frame = input(&vec![86; 640 * 480], 0)?;
        let chroma = input(&vec![128; 640 * 240], 0)?;
        unsafe {
            frame.AddBuffer(&chroma.GetBufferByIndex(0)?)?;
            cb.OnReadSample(
                HRESULT(0),
                0,
                MF_SOURCE_READERF_NEWSTREAM.0 as u32,
                0,
                &frame,
            )?;
        }
        assert!(matches!(rx.try_recv().unwrap()?, Read::Recheck));
        unsafe {
            cb.OnReadSample(HRESULT(0), 0, 0, 0, &frame)?;
        }
        let Read::Frame(Some(pixels)) = rx.try_recv().unwrap()? else {
            panic!()
        };
        assert_eq!(pixels.len(), size.nv12());
        assert!(pixels[640 * 480..].iter().all(|&v| v == 128));
        let mut enc = Encoder::new(&runtime, size, 1_800_000)?;
        let mut dec = Decoder::new(&runtime, size)?;
        let mut decoded = None;
        for i in 0..16 {
            for picture in enc.push(&pixels, i * 33_333, i == 0)? {
                if let Some(frame) = dec.push(&picture)?.pop() {
                    decoded = Some(frame);
                    break;
                }
            }
            if decoded.is_some() {
                break;
            }
        }
        let shown = decoded.expect("camera produced no visible frame without draining");
        assert_eq!(shown.nv12.len(), size.nv12());
        assert!(shown.nv12[..640 * 480].iter().all(|v| v.abs_diff(86) < 6));
        unsafe {
            cb.OnReadSample(
                HRESULT(0),
                0,
                MF_SOURCE_READERF_ENDOFSTREAM.0 as u32,
                0,
                &frame,
            )?;
        }
        assert!(rx.try_recv().unwrap().is_err());
        Ok(())
    }
}
