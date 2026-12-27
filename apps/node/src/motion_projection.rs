//! Device reads without explicit paired-media support see just the base asset.
//! Offsets are relative to that asset, even when the stored pair spans chunks.
use super::{Denied, MAX_EXTENDED_STILL, MAX_EXTENDED_VIDEO, MAX_MEDIA};
use anyhow::{Result, ensure};

pub(super) fn read(
    total: usize,
    base: usize,
    motion_size: Option<usize>,
    offset: usize,
    length: usize,
    mut source: impl FnMut(usize, usize) -> Result<Vec<u8>>,
) -> Result<Vec<u8>> {
    ensure!(
        offset < base && (1..=base - offset).contains(&length),
        Denied::Invalid
    );
    let mut exact = |start: usize, count: usize| {
        let bytes = source(start, count)?;
        ensure!(bytes.len() == count, Denied::Invalid);
        Ok(bytes)
    };
    let Some(clip) = motion_size else {
        // The ordinary AVC movie ends immediately before the HDR uuid box.
        ensure!(
            total <= MAX_EXTENDED_VIDEO && total.saturating_sub(base) > 24,
            Denied::Invalid
        );
        return exact(offset, length);
    };

    // A validated motion photo is SOI + APP1 + JPEG body + MP4. The
    // projection keeps SOI, skips the entire XMP directory and stops at EOI.
    ensure!(
        total <= MAX_EXTENDED_STILL && base >= 4 && (1..=MAX_MEDIA).contains(&clip),
        Denied::Invalid
    );
    let header = exact(0, 6)?;
    let skip = super::motion::header_size(&header)?;
    ensure!(
        skip >= 4 && total.checked_sub(clip + skip) == Some(base),
        Denied::Invalid
    );
    if offset >= 2 {
        return exact(offset + skip, length);
    }
    let prefix = &header[offset..(offset + length).min(2)];
    let mut result = Vec::with_capacity(length);
    result.extend_from_slice(prefix);
    if length > prefix.len() {
        result.extend_from_slice(&exact(2 + skip, length - prefix.len())?);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_client_gets_identical_still_without_directory_or_clip() -> Result<()> {
        let clip = include_bytes!("../tests/fixtures/clip.mp4");
        let pair = super::super::motion::fixture(clip);
        let mut still = Vec::new();
        jpeg_encoder::Encoder::new(&mut still, 80).encode(
            &[128; 32 * 24],
            32,
            24,
            jpeg_encoder::ColorType::Luma,
        )?;
        let project = |size, offset, length| {
            read(
                pair.len(),
                size,
                Some(clip.len()),
                offset,
                length,
                |start, count| {
                    assert!(start + count <= pair.len() - clip.len());
                    Ok(pair[start..start + count].to_vec())
                },
            )
        };
        assert_eq!(project(still.len(), 0, still.len())?, still);
        for step in [1, 2, 31] {
            for (index, chunk) in still.chunks(step).enumerate() {
                assert_eq!(project(still.len(), index * step, chunk.len())?, chunk);
            }
        }
        assert!(project(still.len() + 1, 0, 1).is_err());
        assert!(project(still.len(), still.len() - 1, 2).is_err());
        Ok(())
    }

    #[test]
    fn projected_video_cannot_read_into_hdr_box() -> Result<()> {
        let base = 4 * 1024 * 1024 + 3;
        let total = base + 24 + 100;
        let tail = read(total, base, None, base - 3, 3, |start, count| {
            assert_eq!((start, count), (base - 3, 3));
            Ok(vec![1, 2, 3])
        })?;
        assert_eq!(tail, [1, 2, 3]);
        for (offset, length) in [(base, 1), (base - 1, 2), (1, usize::MAX)] {
            assert!(read(total, base, None, offset, length, |_, _| unreachable!()).is_err());
        }
        assert!(read(total, base, None, 0, 1, |_, _| Ok(vec![1, 2])).is_err());
        Ok(())
    }
}
