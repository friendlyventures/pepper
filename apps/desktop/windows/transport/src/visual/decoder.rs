use super::*;

/// Tightly packed NV12. No padding or pixels outside of the visible picture.
pub struct Frame {
    pub timestamp_us: u64,
    pub nv12: Vec<u8>,
}

#[derive(Clone, Copy)]
struct Layout {
    stride: usize,
    rows: usize,
}

impl Layout {
    fn negotiate(mft: &IMFTransform, size: Size) -> Result<Self> {
        unsafe {
            for i in 0..16 {
                let raw = mft.GetOutputAvailableType(0, i)?;
                if raw.GetGUID(&MF_MT_SUBTYPE)? != MFVideoFormat_NV12 {
                    continue;
                }
                let dimensions = raw.GetUINT64(&MF_MT_FRAME_SIZE)?;
                let w = (dimensions >> 32) as u32;
                let h = dimensions as u32;
                // SPS validation already checked the visible crop and origin.
                // The inbox decoder may expose a macroblock-padded texture.
                require(
                    (w == size.width || w == size.width.next_multiple_of(16))
                        && (h == size.height || h == size.height.next_multiple_of(16)),
                )?;
                let stride = raw.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(w);
                require((w..=4096).contains(&stride) && stride % 2 == 0)?;
                mft.SetOutputType(0, &raw, 0)?;
                return Ok(Self {
                    stride: stride as usize,
                    rows: h as usize,
                });
            }
        }
        Err(E_INVALIDARG.into())
    }

    fn tight(self, bytes: Vec<u8>, size: Size) -> Result<Vec<u8>> {
        let (width, height) = (size.width as usize, size.height as usize);
        require(bytes.len() == self.stride * self.rows * 3 / 2)?;
        if width == self.stride && height == self.rows {
            return Ok(bytes);
        }
        let mut result = Vec::with_capacity(size.nv12());
        let (y, uv) = bytes.split_at(self.stride * self.rows);
        for plane in [&y[..self.stride * height], &uv[..self.stride * height / 2]] {
            for row in plane.chunks_exact(self.stride) {
                result.extend_from_slice(&row[..width]);
            }
        }
        Ok(result)
    }
}

pub struct Decoder<'a> {
    _runtime: &'a Foundation,
    mft: IMFTransform,
    size: Size,
    layout: Layout,
    last: Option<u64>,
}

impl<'a> Decoder<'a> {
    pub fn new(runtime: &'a Foundation, size: Size) -> Result<Self> {
        let stream = media_type(&MFVideoFormat_H264, size)?;
        unsafe {
            let mft: IMFTransform =
                CoCreateInstance(&CLSID_MSH264DecoderMFT, None, CLSCTX_INPROC_SERVER)?;
            // Microsoft's H.264 decoder takes VT_UI4; its encoder takes VT_BOOL.
            let api: ICodecAPI = mft.cast()?;
            api.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(1u32))?;
            mft.SetInputType(0, &stream, 0)?;
            let layout = Layout::negotiate(&mft, size)?;
            start(&mft)?;
            Ok(Self {
                _runtime: runtime,
                mft,
                size,
                layout,
                last: None,
            })
        }
    }

    /// Lock out deltas after loss until a new self-contained IDR arrives.
    pub fn reset(&mut self) -> Result<()> {
        self.last = None;
        unsafe {
            self.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0)?;
            self.mft
                .ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
        }
    }

    pub fn push(&mut self, picture: &Picture) -> Result<Vec<Frame>> {
        require(
            self.last
                .map_or(picture.keyframe, |prev| prev < picture.timestamp_us)
                && validate(&picture.annex_b, self.size, picture.keyframe),
        )?;
        let sample = input(&picture.annex_b, picture.timestamp_us)?;
        unsafe {
            if picture.keyframe {
                sample.SetUINT32(&MFSampleExtension_CleanPoint, 1)?;
            }
            if self.last.is_none() {
                sample.SetUINT32(&MFSampleExtension_Discontinuity, 1)?;
            }
            self.mft.ProcessInput(0, &sample, 0)?;
        }
        self.last = Some(picture.timestamp_us);
        self.read()
    }

    pub fn finish(mut self) -> Result<Vec<Frame>> {
        drain(&self.mft)?;
        self.read()
    }

    fn read(&mut self) -> Result<Vec<Frame>> {
        let mut frames = Vec::new();
        let layout = std::cell::Cell::new(self.layout);
        outputs(
            &self.mft,
            || {
                layout.set(Layout::negotiate(&self.mft, self.size)?);
                Ok(())
            },
            |timestamp_us, sample| {
                let current = layout.get();
                let bytes = copy_bytes(&sample, current.stride * current.rows * 3 / 2)?;
                let nv12 = current.tight(bytes, self.size)?;
                frames.push(Frame { timestamp_us, nv12 });
                Ok(())
            },
        )?;
        self.layout = layout.get();
        Ok(frames)
    }
}
