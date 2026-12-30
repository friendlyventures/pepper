//! NV12 has a full-size luma plane followed by interleaved 2x2 chroma.
//! Never rotate individual chroma bytes or include decoder row padding.
use super::Size;

pub(super) fn screen_size(w: u32, h: u32) -> Option<Size> {
    if w.min(h) < 16 || w.max(h) > 8192 || w * h > 33_554_432 {
        return None;
    }
    let scale = (w.max(h) as f64 / 1920.)
        .max(w.min(h) as f64 / 1080.)
        .max(1.);
    let size = Size {
        width: ((w as f64 / scale).round() as u32) & !1,
        height: ((h as f64 / scale).round() as u32) & !1,
    };
    size.valid().then_some(size)
}

pub(super) fn pack(input: &[u8], stride: usize, size: Size, out: &mut Vec<u8>) -> Option<()> {
    let width = size.width as usize;
    if !size.valid()
        || stride < width
        || stride > 32768
        || input.len() < stride * (size.height as usize * 3 / 2)
    {
        return None;
    }
    out.clear();
    out.reserve(size.nv12());
    for row in input
        .chunks_exact(stride)
        .take(size.height as usize * 3 / 2)
    {
        out.extend_from_slice(&row[..width]);
    }
    Some(())
}

// MF_MT_VIDEO_ROTATION describes how far the content is turned
// counterclockwise. Undo it clockwise to deliver upright samples.
pub(super) fn upright(input: &[u8], size: Size, degrees: u32, out: &mut Vec<u8>) -> Option<Size> {
    if !size.valid() || input.len() != size.nv12() || !matches!(degrees, 90 | 180 | 270) {
        return None;
    }
    let dst = if degrees == 180 {
        size
    } else {
        Size {
            width: size.height,
            height: size.width,
        }
    };
    let (w, h) = (size.width as usize, size.height as usize);
    out.resize(input.len(), 0);
    for (base, step) in [(0, 1), (w * h, 2)] {
        let (cols, rows) = (w / step, h / step);
        for y in 0..rows {
            for x in 0..cols {
                let src = base + (y * cols + x) * step;
                let i = match degrees {
                    90 => x * rows + rows - 1 - y,
                    180 => (rows - 1 - y) * cols + cols - 1 - x,
                    _ => (cols - 1 - x) * rows + y,
                };
                let target = base + i * step;
                out[target] = input[src];
                if step == 2 {
                    out[target + 1] = input[src + 1];
                }
            }
        }
    }
    Some(dst)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotation_preserves_nv12_chroma_and_skips_padding() {
        let size = Size {
            width: 20,
            height: 16,
        };
        let mut padded = vec![255; 32 * 24];
        for (i, row) in padded.as_chunks_mut::<32>().0.iter_mut().enumerate() {
            for (j, b) in row[..20].iter_mut().enumerate() {
                *b = (i * 7 + j) as u8;
            }
        }
        let mut pixels = Vec::new();
        assert!(pack(&padded[1..], 32, size, &mut pixels).is_none());
        pack(&padded, 32, size, &mut pixels).unwrap();
        assert!(!pixels.contains(&255));
        let mut rotated = Vec::new();
        let portrait = upright(&pixels, size, 90, &mut rotated).unwrap();
        assert_eq!(portrait.width, 16);
        assert_eq!(rotated[15], pixels[0]);
        assert_eq!(rotated[334..336], pixels[320..322]);
        let mut restored = Vec::new();
        upright(&rotated, portrait, 270, &mut restored).unwrap();
        assert_eq!(restored, pixels);
        upright(&pixels, size, 180, &mut rotated).unwrap();
        assert_eq!(rotated[0], pixels[319]);
        assert_eq!(rotated[478..480], pixels[320..322]);
    }
    #[test]
    fn odd_and_portrait_windows_fit_codec_limits() {
        assert_eq!(
            screen_size(2160, 3840),
            Some(Size {
                width: 1080,
                height: 1920
            })
        );
        assert_eq!(
            screen_size(625, 431),
            Some(Size {
                width: 624,
                height: 430
            })
        );
        for (w, h) in [(0, 100), (8192, 8192), (u32::MAX, 16)] {
            assert!(screen_size(w, h).is_none());
        }
    }
}
