//! A normal, independently playable AVC movie followed by one declared
//! top-level uuid box. Offsets in either movie are relative to its own start.
use super::{Denied, Kind, MAX_EXTENDED_VIDEO, MAX_MEDIA, Visual, media_ranges};
use anyhow::{Result, ensure};
use mp4io::{Codec, CodecConfig, ColourInfo, Limits, Mp4, SampleEntry, Strictness, TrackKind};

const ID: &[u8; 16] = &0x7b49453e_797b4704_89184562_ac3e31f0u128.to_be_bytes();
const HEADER: usize = 24;
const MAX_SECONDS: u64 = 600;
const TOLERANCE: f64 = 0.100; // Encoder priming, edit rounding and the final partial frame.

pub(super) fn validate(bytes: &[u8], hdr_size: usize, width: u16, height: u16) -> Result<()> {
    ensure!(
        bytes.len() <= MAX_EXTENDED_VIDEO
            && hdr_size > 0
            && hdr_size < bytes.len().saturating_sub(HEADER),
        Denied::Invalid
    );
    let size = hdr_size + HEADER;
    let (base, extension) = bytes.split_at(bytes.len() - size);
    ensure!(
        extension[..4] == (size as u32).to_be_bytes()
            && &extension[4..8] == b"uuid"
            && &extension[8..HEADER] == ID,
        Denied::Invalid
    );
    let expected = Visual {
        kind: Some(Kind::Video),
        ..Visual::still(width, height)
    };
    let sdr = Visual::validate_clip(Some(expected), base)?;
    let hdr_bytes = &extension[HEADER..];
    let hdr = Mp4::parse_with_limits(
        hdr_bytes,
        Strictness::Strict,
        Limits::default().with_max_index_bytes(MAX_MEDIA),
    )
    .map_err(|_| Denied::Invalid)?;
    ensure!(
        sdr.tracks().len() == hdr.tracks().len()
            && (sdr.duration_secs() - hdr.duration_secs()).abs() <= TOLERANCE,
        Denied::Invalid
    );
    check_movie(&sdr, base, Some((width, height)), false)?;
    check_movie(&hdr, hdr_bytes, Some((width, height)), true)
}

// Check actual box boundaries, never search compressed samples for a magic string.
// Only a standalone movie may let its final box extend to EOF.
fn boxes(
    mut bytes: &[u8],
    standalone: bool,
    mut visit: impl FnMut(&[u8], &[u8]) -> Result<()>,
) -> Result<()> {
    while !bytes.is_empty() {
        ensure!(bytes.len() >= 8, Denied::Invalid);
        let (start, size) = match u32::from_be_bytes(bytes[..4].try_into()?) {
            0 if standalone => (8, bytes.len()),
            1 if bytes.len() >= 16 => (
                16,
                usize::try_from(u64::from_be_bytes(bytes[8..16].try_into()?))
                    .map_err(|_| Denied::Invalid)?,
            ),
            n => (8, n as usize),
        };
        ensure!(size >= start && size <= bytes.len(), Denied::Invalid);
        visit(&bytes[4..8], &bytes[start..size])?;
        bytes = &bytes[size..];
    }
    Ok(())
}

pub(super) fn check_plain(bytes: &[u8]) -> Result<()> {
    boxes(bytes, true, |kind, payload| {
        ensure!(kind != b"uuid" || !payload.starts_with(ID), Denied::Invalid);
        Ok(())
    })
}

// mp4io exposes coded sizes but discards the presentation matrix, track
// flags and volume. Require a simple orthogonal transform and audible AAC.
fn check_headers(bytes: &[u8], movie: &Mp4<'_>, display: (u16, u16)) -> Result<()> {
    let mut tracks = movie.tracks().iter();
    let mut mvhd = false;
    boxes(bytes, false, |kind, payload| {
        if kind != b"moov" {
            return Ok(());
        }
        boxes(payload, false, |kind, payload| {
            if kind == b"mvhd" {
                ensure!(!mvhd, Denied::Invalid);
                mvhd = true;
                let vol = version_offset(payload)? + 24;
                if movie.tracks().len() == 2 {
                    ensure!(payload.get(vol..vol + 2) == Some(&[1, 0]), Denied::Invalid);
                }
            }
            if kind != b"trak" {
                return Ok(());
            }
            let track = tracks.next().ok_or(Denied::Invalid)?;
            let mut tkhd = false;
            boxes(payload, false, |kind, data| {
                if kind != b"tkhd" {
                    return Ok(());
                }
                let vol = version_offset(data)? + 36;
                ensure!(
                    // AVAssetWriter sets track_enabled without track_in_movie.
                    !tkhd && data.len() >= vol + 48 && data[3] & 1 == 1,
                    Denied::Invalid
                );
                tkhd = true;
                if track.kind() == TrackKind::Audio {
                    ensure!(data[vol..vol + 2] == [1, 0], Denied::Invalid);
                } else {
                    let m = &data[vol + 4..vol + 40];
                    let a = |i: usize| {
                        i32::from_be_bytes(m[i..i + 4].try_into().unwrap()).unsigned_abs()
                    };
                    let size = track.coded_dimensions().ok_or(Denied::Invalid)?;
                    let unit = 1 << 16;
                    ensure!(a(8) == 0 && a(20) == 0 && a(32) == 1 << 30, Denied::Invalid);
                    let oriented = match (a(0), a(4), a(12), a(16)) {
                        (x, 0, 0, y) if x == unit && y == unit => size,
                        (0, x, y, 0) if x == unit && y == unit => (size.1, size.0),
                        _ => return Err(Denied::Invalid.into()),
                    };
                    ensure!(oriented == display, Denied::Invalid);
                }
                Ok(())
            })?;
            ensure!(tkhd, Denied::Invalid);
            Ok(())
        })
    })?;
    ensure!(mvhd && tracks.next().is_none(), Denied::Invalid);
    Ok(())
}

fn version_offset(data: &[u8]) -> Result<usize> {
    match data.first() {
        Some(0) => Ok(0),
        Some(1) => Ok(12),
        _ => Err(Denied::Invalid.into()),
    }
}

pub(super) fn check_motion(movie: &Mp4<'_>, bytes: &[u8]) -> Result<()> {
    check_movie(movie, bytes, None, false)
}

fn video_format(v: &mp4io::VideoSampleEntry, hdr: bool, motion: bool) -> Result<usize> {
    ensure!(v.protection_info.is_empty(), Denied::Invalid);
    let colour = match v.colour_info {
        Some(ColourInfo::Nclx {
            colour_primaries,
            transfer_characteristics,
            matrix_coefficients,
            ..
        }) => Some((
            colour_primaries,
            transfer_characteristics,
            matrix_coefficients,
        )),
        None => None,
        _ => return Err(Denied::Invalid.into()),
    };
    let n = match &v.config {
        CodecConfig::Avc(c) if !hdr => {
            // Motion clips can carry other SDR profiles. An HDR pair has a Rec.709 base.
            if motion {
                ensure!(!matches!(colour, Some((_, 16 | 18, _))), Denied::Invalid);
            } else {
                ensure!(matches!(colour, None | Some((1, 1, 1))), Denied::Invalid);
            }
            c.nalu_size_len
        }
        CodecConfig::Hevc(c) if hdr => {
            ensure!(
                v.codec == Codec::H265 && &v.kind.0 == b"hvc1" && colour == Some((9, 18, 9)),
                Denied::Invalid
            );
            validate_hevc(c)?;
            c.nalu_size_len
        }
        _ => return Err(Denied::Invalid.into()),
    };
    ensure!(matches!(n, 1 | 2 | 4), Denied::Invalid);
    Ok(usize::from(n))
}

// Standalone motion has no separate target dimensions or exact counterpart.
// Its independent frame/time limits still apply even if tkhd or mdhd lies.
fn check_movie(
    movie: &Mp4<'_>,
    bytes: &[u8],
    display: Option<(u16, u16)>,
    hdr: bool,
) -> Result<()> {
    let motion = display.is_none();
    let seconds = if motion { 4 } else { MAX_SECONDS };
    let ranges = media_ranges(bytes).ok_or(Denied::Invalid)?;
    ensure!(
        !movie.is_fragmented()
            && (1..=2).contains(&movie.tracks().len())
            && (1..=u64::from(movie.timescale()) * seconds).contains(&movie.duration()),
        Denied::Invalid
    );
    if let Some(display) = display {
        check_headers(bytes, movie, display)?;
    }
    let mut video = false;
    for track in movie.tracks() {
        let scale = u64::from(track.timescale());
        let limit = scale * seconds;
        ensure!(
            (1..=limit).contains(&track.duration())
                && track.sample_count() > 0
                && track.data_size() <= bytes.len() as u64
                && (!motion || track.sample_count() <= 1024)
                && (motion || (track.duration_secs() - movie.duration_secs()).abs() <= TOLERANCE),
            Denied::Invalid
        );
        let length = match (track.kind(), track.sample_entries()) {
            (TrackKind::Audio, [SampleEntry::Audio(a)]) => {
                ensure!(
                    a.codec == Codec::Aac
                        && a.protection_info.is_empty()
                        && matches!(&a.config, CodecConfig::Aac(c) if c.object_type_indication == 0x40 && c.object_type > 0),
                    Denied::Invalid
                );
                None
            }
            (TrackKind::Video, [SampleEntry::Video(v)]) if !video => {
                video = true;
                Some(video_format(v, hdr, motion)?)
            }
            _ => return Err(Denied::Invalid.into()),
        };
        let mut start = i64::MAX;
        let mut end = i64::MIN;
        let mut last = 0;
        for frame in track.sample_table() {
            let size = u64::from(frame.size);
            ensure!(
                size > 0
                    && frame.offset >= last
                    && frame.description_index == 1
                    && ranges
                        .iter()
                        .any(|r| r.contains(&frame.offset) && size <= r.end - frame.offset),
                Denied::Invalid
            );
            last = frame.offset + size;
            ensure!(
                frame.dts <= limit && u64::from(frame.duration) <= limit - frame.dts,
                Denied::Invalid
            );
            let cts = frame.dts as i64 + i64::from(frame.cts_offset);
            start = start.min(cts);
            end = end.max(cts + i64::from(frame.duration));
            if let Some(length) = length {
                check_frame(&bytes[frame.offset as usize..last as usize], length, hdr)?;
            }
        }
        ensure!(
            (1..=limit as i64).contains(&(end - start))
                && (motion
                    || ((end - start) as f64 / scale as f64 - movie.duration_secs()).abs()
                        <= TOLERANCE),
            Denied::Invalid
        );
        let mut remaining = movie.duration();
        for edit in track.edits() {
            ensure!(
                edit.media_rate == 1.0 && (-1..=limit as i64).contains(&edit.media_time),
                Denied::Invalid
            );
            remaining = remaining
                .checked_sub(edit.segment_duration)
                .ok_or(Denied::Invalid)?;
        }
    }
    ensure!(video, Denied::Invalid);
    Ok(())
}

fn take_nal<'a>(bytes: &mut &'a [u8], length: usize) -> Result<&'a [u8]> {
    let prefix = bytes.get(..length).ok_or(Denied::Invalid)?;
    let size = prefix
        .iter()
        .fold(0usize, |n, b| (n << 8) | usize::from(*b));
    let (nal, rest) = bytes[length..]
        .split_at_checked(size)
        .ok_or(Denied::Invalid)?;
    ensure!(nal.len() >= 2 && nal[0] & 0x80 == 0, Denied::Invalid);
    *bytes = rest;
    Ok(nal)
}

fn check_frame(mut bytes: &[u8], length: usize, hdr: bool) -> Result<()> {
    let mut picture = false;
    while !bytes.is_empty() {
        let nal = take_nal(&mut bytes, length)?;
        if hdr {
            let kind = nal[0] >> 1;
            // hvc1 carries all decoder parameter sets in hvcC.
            ensure!(
                !(32..=34).contains(&kind) && nal[1] & 7 != 0,
                Denied::Invalid
            );
            picture |= kind <= 31;
        } else {
            picture |= matches!(nal[0] & 31, 1..=5);
        }
    }
    ensure!(picture, Denied::Invalid);
    Ok(())
}

fn validate_hevc(config: &mp4io::HevcConfig) -> Result<()> {
    // mp4io retains the raw hvcC but skips chroma format, bit depth and NAL arrays.
    let raw = &config.raw;
    ensure!(
        raw.len() >= 23
            && config.configuration_version == 1
            && config.general_profile_idc == 2
            && raw[16] & 3 == 1
            && raw[17] & 7 == 2
            && raw[18] & 7 == 2,
        Denied::Invalid
    );
    let mut arrays = &raw[23..];
    let mut sets = 0;
    for _ in 0..raw[22] {
        ensure!(arrays.len() >= 3, Denied::Invalid);
        let kind = arrays[0] & 63;
        let count = u16::from_be_bytes([arrays[1], arrays[2]]);
        arrays = &arrays[3..];
        for _ in 0..count {
            let nal = take_nal(&mut arrays, 2)?;
            ensure!(
                nal[0] >> 1 == kind && nal[1] & 7 != 0 && nal.len() > 2,
                Denied::Invalid
            );
            if (32..=34).contains(&kind) {
                sets |= 1 << (kind - 32);
            }
        }
    }
    ensure!(arrays.is_empty() && sets == 7, Denied::Invalid);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 24-frame grayscale ramp, encoded separately as Rec.709 AVC and BT.2100
    // HLG HEVC Main10. The former also plays as an ordinary standalone MP4.
    const PAIR: &[u8] = include_bytes!("../tests/fixtures/hdr.mp4");
    const HDR: usize = 1764;
    const BASE: usize = PAIR.len() - HEADER - HDR;

    #[test]
    fn requires_declared_exactly_once_at_eof() -> Result<()> {
        validate(PAIR, HDR, 160, 96)?;
        check_plain(&PAIR[..BASE])?;
        assert!(check_plain(PAIR).is_err());
        for size in [0, HDR - 1, HDR + 1, usize::MAX] {
            assert!(validate(PAIR, size, 160, 96).is_err());
        }
        let duplicate = [PAIR, &PAIR[BASE..]].concat();
        assert!(validate(&duplicate, HDR, 160, 96).is_err());
        let mut damaged = PAIR.to_vec();
        damaged[BASE + 8] ^= 1;
        assert!(validate(&damaged, HDR, 160, 96).is_err());
        damaged[..].copy_from_slice(PAIR);
        damaged[BASE + 3] ^= 1;
        assert!(validate(&damaged, HDR, 160, 96).is_err());
        Ok(())
    }

    #[test]
    fn checks_both_renditions_and_rejects_mislabeled_hdr() {
        assert!(validate(PAIR, HDR, 96, 160).is_err());
        for (movie, tag, offset) in [
            (0, b"avc1", 0),
            (0, b"nclx", 7),
            (BASE, b"hvc1", 0),
            (BASE, b"hvcC", 4 + 17),
            (BASE, b"nclx", 7),
            (BASE, b"tkhd", 7),
            (BASE, b"mvhd", 20),
            (BASE, b"mdat", 4),
        ] {
            let mut damaged = PAIR.to_vec();
            let end = if movie == 0 { BASE } else { PAIR.len() };
            let index = damaged[movie..end]
                .windows(4)
                .rposition(|s| s == tag)
                .unwrap();
            damaged[movie + index + offset] ^= 1;
            assert!(validate(&damaged, HDR, 160, 96).is_err(), "{tag:?}");
        }
    }
}
