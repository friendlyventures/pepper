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

// Webcam YUY2 is packed Y0 U Y1 V. Keep both luma rows and vertically
// average each pair of chroma samples for the encoder's 4:2:0 NV12.
pub(super) fn yuy2(input: &[u8], stride: usize, size: Size) -> Option<Vec<u8>> {
    let (w, h) = (size.width as usize, size.height as usize);
    if !size.valid() || !(2 * w..=32768).contains(&stride) || input.len() != stride * h {
        return None;
    }
    let mut pixels = vec![0; size.nv12()];
    let (y, uv) = pixels.split_at_mut(w * h);
    for (row, pair) in input.chunks_exact(2 * stride).enumerate() {
        let (top, bottom) = pair.split_at(stride);
        for x in 0..w {
            y[2 * row * w + x] = top[2 * x];
            y[(2 * row + 1) * w + x] = bottom[2 * x];
            uv[row * w + x] =
                (u16::from(top[2 * x + 1]) + u16::from(bottom[2 * x + 1])).div_ceil(2) as u8;
        }
    }
    Some(pixels)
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
    fn yuy2_keeps_luma_and_chroma_order_across_padded_scanlines() {
        let size = Size {
            width: 16,
            height: 16,
        };
        let mut input = vec![255; 40 * 16];
        for (row, bytes) in input.as_chunks_mut::<40>().0.iter_mut().enumerate() {
            bytes[..32]
                .copy_from_slice(&[row as u8, 60 + row as u8, 200, 190 - row as u8].repeat(8));
        }
        let pixels = yuy2(&input, 40, size).unwrap();
        assert_eq!(&pixels[240..256], [15, 200].repeat(8));
        assert_eq!(&pixels[256..272], [61, 190].repeat(8));
        assert_eq!(&pixels[368..], [75, 176].repeat(8));
        assert!(yuy2(&input[1..], 40, size).is_none());
        assert!(yuy2(&input, 31, size).is_none());
    }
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
