//! Validate a progressive MP4 without reconstructing the movie. The chunk
//! store verifies hashes on ingest and on every read. Skip media payloads,
//! retaining only one chunk, the bounded movie header and its sample index.
use super::{
    Codec, CodecConfig, Denied, Kind, Limits, MAX_MEDIA, Mp4, SampleEntry, Strictness, TrackKind,
    Visual, large_files,
};
use anyhow::{Result, ensure};
use rusqlite::Connection;
use std::ops::Range;

const CHUNK: usize = large_files::CHUNK_BYTES as usize;
const MAX_MOOV: usize = 8 * 1024 * 1024;

pub(super) fn validate(db: &Connection, manifest: &[u8], visual: Visual) -> Result<()> {
    let size = visual.size.ok_or(Denied::Invalid)?;
    visual.check_bounds()?;
    ensure!(
        visual.kind == Some(Kind::Video) && visual.hdr_size.is_none(),
        Denied::Invalid
    );
    large_files::validate(manifest, size as u64)?;
    inspect(visual, size, |offset| {
        large_files::read_chunk(db, manifest, offset as u64, false)
    })
}

fn inspect(
    visual: Visual,
    size: usize,
    mut chunk: impl FnMut(usize) -> Result<Vec<u8>>,
) -> Result<()> {
    let mut cached = None;
    let mut read = |mut offset: usize, len: usize| -> Result<Vec<u8>> {
        ensure!(
            len <= MAX_MOOV && offset <= size && len <= size - offset,
            Denied::Invalid
        );
        let mut result = Vec::with_capacity(len);
        while result.len() < len {
            let start = offset / CHUNK * CHUNK;
            if !matches!(cached, Some((pos, _)) if start == pos) {
                let bytes = chunk(start)?;
                ensure!(bytes.len() == CHUNK.min(size - start), Denied::Invalid);
                cached = Some((start, bytes));
            }
            let (_, bytes) = cached.as_ref().ok_or(Denied::Invalid)?;
            let part = &bytes[offset - start..];
            let count = part.len().min(len - result.len());
            result.extend_from_slice(&part[..count]);
            offset += count;
        }
        Ok(result)
    };

    let mut start = 0;
    let mut ranges = Vec::new();
    let mut metadata = Vec::new();
    let mut movie = false;
    // Bound random reads even for an input made entirely of tiny free boxes.
    for _ in 0..128 {
        if start == size {
            break;
        }
        let header = read(start, 8)?;
        let (head, len) = match u32::from_be_bytes(header[..4].try_into()?) {
            0 => (8, size - start),
            1 => (
                16,
                usize::try_from(u64::from_be_bytes(read(start + 8, 8)?[..].try_into()?))
                    .map_err(|_| Denied::Invalid)?,
            ),
            n => (8, n as usize),
        };
        ensure!(len >= head && len <= size - start, Denied::Invalid);
        let kind = &header[4..8];
        ensure!(start != 0 || kind == b"ftyp", Denied::Invalid);
        match kind {
            b"ftyp" if start == 0 && (head + 8..=4096).contains(&len) => {
                metadata = read(start, len)?
            }
            b"moov" if !movie => {
                let bytes = read(start, len)?;
                ensure!(super::sanitized_movie_header(&bytes), Denied::Invalid);
                metadata.extend_from_slice(&bytes);
                movie = true;
            }
            b"mdat" if ranges.len() < 64 => {
                ranges.push((start + head) as u64..(start + len) as u64)
            }
            b"free" | b"wide" | b"skip" => (),
            _ => return Err(Denied::Invalid.into()),
        }
        start += len;
    }
    ensure!(
        start == size && movie && !ranges.is_empty(),
        Denied::Invalid
    );
    validate_index(visual, &metadata, &ranges)
}

fn validate_index(visual: Visual, metadata: &[u8], ranges: &[Range<u64>]) -> Result<()> {
    // mp4io resolves progressive stco/co64 entries as absolute offsets.
    // Its sample() accessor would address our compact metadata buffer, so
    // validate the table against the *original* mdat ranges instead.
    let movie = Mp4::parse_with_limits(
        metadata,
        Strictness::Strict,
        Limits::default().with_max_index_bytes(MAX_MEDIA),
    )
    .map_err(|_| Denied::Invalid)?;
    ensure!(
        (1..=2).contains(&movie.tracks().len()) && movie.duration() > 0 && movie.timescale() > 0,
        Denied::Invalid
    );
    let mut video = false;
    let mut audio = false;
    for track in movie.tracks() {
        match (track.kind(), track.sample_entries()) {
            (TrackKind::Video, [SampleEntry::Video(entry)]) if !video => {
                let CodecConfig::Avc(avc) = &entry.config else {
                    return Err(Denied::Invalid.into());
                };
                let size = (entry.width, entry.height);
                ensure!(
                    entry.codec == Codec::H264
                        && entry.protection_info.is_empty()
                        && !avc.sps.is_empty()
                        && !avc.pps.is_empty()
                        && (size == (visual.width, visual.height)
                            || size == (visual.height, visual.width)),
                    Denied::Invalid
                );
                video = true;
            }
            (TrackKind::Audio, [SampleEntry::Audio(entry)]) if !audio => {
                ensure!(
                    entry.codec == Codec::Aac
                        && entry.protection_info.is_empty()
                        && matches!(&entry.config, CodecConfig::Aac(c) if c.object_type_indication == 0x40 && c.object_type > 0),
                    Denied::Invalid
                );
                audio = true;
            }
            _ => return Err(Denied::Invalid.into()),
        }
        ensure!(
            track.timescale() > 0 && track.duration() > 0 && track.sample_count() > 0,
            Denied::Invalid
        );
        let mut end = 0;
        for sample in track.sample_table() {
            let len = u64::from(sample.size);
            ensure!(
                sample.description_index == 1
                    && len > 0
                    && sample.offset >= end
                    && ranges
                        .iter()
                        .any(|r| r.contains(&sample.offset) && len <= r.end - sample.offset),
                Denied::Invalid
            );
            end = sample.offset + len;
        }
    }
    ensure!(video, Denied::Invalid);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const CLIP: &[u8] = include_bytes!("../tests/fixtures/clip.mp4");
    const SIZE: usize = super::super::MAX_EXTENDED_VIDEO;

    fn info() -> Visual {
        Visual {
            kind: Some(Kind::Video),
            size: Some(SIZE),
            ..Visual::still(32, 24)
        }
    }

    #[test]
    fn four_gib_virtual_movie_skips_payload_and_limits_paired_video() -> Result<()> {
        let visual = info();
        visual.check_bounds()?;
        let mut reads = Vec::new();
        inspect(visual, SIZE, |start| {
            reads.push(start);
            let mut page = vec![0; CHUNK];
            // Extend the fixture with padding ending four bytes before a page
            // boundary so that the final box header spans two distant reads.
            if start == 0 {
                page[..CLIP.len()].copy_from_slice(CLIP);
                let len = (SIZE - CHUNK - 4 - CLIP.len()) as u32;
                page[CLIP.len()..CLIP.len() + 4].copy_from_slice(&len.to_be_bytes());
                page[CLIP.len() + 4..CLIP.len() + 8].copy_from_slice(b"free");
            } else if start == SIZE - CHUNK {
                page[..4].copy_from_slice(b"free");
            }
            Ok(page)
        })?;
        assert_eq!(reads, [0, SIZE - 2 * CHUNK, SIZE - CHUNK]);
        assert!(
            Visual {
                size: Some(SIZE + 1),
                ..visual
            }
            .check_bounds()
            .is_err()
        );
        assert!(
            Visual {
                hdr_size: Some(100),
                ..visual
            }
            .check_bounds()
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn reject_invalid_media_references_and_excess_metadata() {
        let visual = info();
        let mut page = vec![0; CHUNK];
        page[..CLIP.len()].copy_from_slice(CLIP);
        page[CLIP.len() + 4..CLIP.len() + 8].copy_from_slice(b"free");
        let position = |name: &[u8]| CLIP.windows(4).position(|b| b == name).unwrap();
        let entry = position(b"stco") + 12;
        page[entry..entry + 4].copy_from_slice(&0u32.to_be_bytes());
        assert!(inspect(visual, SIZE, |_| Ok(page.clone())).is_err());
        page[..CLIP.len()].copy_from_slice(CLIP);
        let moov = position(b"moov");
        page[moov - 4..moov].copy_from_slice(&(MAX_MOOV as u32 + 1).to_be_bytes());
        assert!(
            inspect(visual, SIZE, |pos| {
                assert_eq!(pos, 0);
                Ok(page.clone())
            })
            .is_err()
        );
        assert!(inspect(visual, SIZE, |_| Ok(CLIP.to_vec())).is_err());
    }
}
