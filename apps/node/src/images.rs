//! Attachment bytes live beside the immutable event header, never in the sync feed.
use super::{Denied, MessageRef, Store, large_files};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::EndpointId;
use mp4io::{Codec, CodecConfig, Limits, Mp4, SampleEntry, Strictness, TrackKind};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::{Uuid, Variant};

#[path = "photo_fallback.rs"]
mod photo_fallback;
pub(super) use photo_fallback::FALLBACK_SCHEMA;

#[path = "hdr.rs"]
mod hdr;
#[path = "large_video.rs"]
mod large_video;
#[path = "motion.rs"]
mod motion;
#[path = "motion_projection.rs"]
mod motion_projection;
#[cfg(test)]
pub(super) use motion::fixture as motion_fixture;

pub(crate) const MAX_JPEG: usize = 384 * 1024;
pub(super) const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_SIDE: u16 = 1600;
const MAX_EXTENDED_SIDE: u16 = 2560;
const MAX_EXTENDED_STILL: usize = 8 * 1024 * 1024;
pub(super) const MAX_PAIRED_VIDEO: usize = 64 * 1024 * 1024;
const MAX_EXTENDED_VIDEO: usize = large_files::MAX_FILE_BYTES as usize;
pub(crate) const MAX_MEDIA: usize = 4 * 1024 * 1024;
pub(crate) const MAX_BASE64: usize = MAX_MEDIA.div_ceil(3) * 4;
// Space for one maximum-sized clip plus message metadata in a JSON envelope.
pub(crate) const MAX_MEDIA_REPLY: usize = 6 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Gif,
    Video,
}

// Dimensions rejects unknown fields, so an upload cannot supply both forms.
// Only the device request accepts references. Peers still receive the bytes.
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Upload {
    // Chosen by this node after preflight, never by a device.
    #[serde(skip)]
    JpegFallback(Box<Self>),
    Inline {
        #[serde(flatten)]
        dimensions: Dimensions,
        jpeg: String,
    },
    Existing {
        #[serde(flatten)]
        dimensions: Dimensions,
        sha256: String,
    },
    Large {
        #[serde(flatten)]
        dimensions: Dimensions,
        #[serde(rename = "uploadId")]
        upload_id: Uuid,
    },
}

// Keep legacy event and signed group post metadata byte-for-byte stable.
// Both arms reject unknown fields, including mixed visual/file metadata.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Dimensions {
    Visual(Visual),
    Attachment(Attachment),
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Visual {
    pub(super) width: u16,
    pub(super) height: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<Kind>,
    // Absent from legacy visuals, including avatars, bots and GIFs.
    // Above MAX_MEDIA the payload is a manifest, never the visual itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<usize>,
    // Byte length of the final MP4 in a Motion Photo JPEG. Both resources
    // share the authenticated content digest and lifetime of one message.
    #[serde(rename = "motionSize", skip_serializing_if = "Option::is_none")]
    motion_size: Option<usize>,
    // HDR rendition payload only. Excludes the 24-byte ISO BMFF UUID header.
    #[serde(rename = "hdrSize", skip_serializing_if = "Option::is_none")]
    hdr_size: Option<usize>,
    // Derived by the home and authenticated with the event. Sync can then
    // report exact legacy sizes without fetching media from the blob store.
    #[serde(rename = "motionHeaderSize", skip_serializing_if = "Option::is_none")]
    motion_header_size: Option<usize>,
}

// Photo sets use the UUIDv8 custom field 8a<count><index>. The remaining
// bits identify one selection. Existing peers already transport UUIDs in
// both Event and signed Post, and reject unknown fields on either wire.
pub(super) fn album_id(id: Uuid) -> bool {
    let part = id.as_bytes()[7];
    id.as_bytes()[6] == 0x8a
        && id.get_variant() == Variant::RFC4122
        && (2..=6).contains(&(part >> 4))
        && part & 0xf < part >> 4
}

impl Visual {
    fn base_size(self) -> Option<usize> {
        let size = self.size?;
        if let Some(clip) = self.motion_size {
            size.checked_sub(clip)?
                .checked_sub(self.motion_header_size?)
        } else {
            size.checked_sub(self.hdr_size?)?.checked_sub(24)
        }
    }

    pub(super) fn device_value(self) -> serde_json::Value {
        let mut value = serde_json::json!(self);
        if let Some(base) = self.base_size() {
            value["pairedSize"] = value["size"].take();
            value["size"] = base.into();
            value.as_object_mut().unwrap().remove("motionHeaderSize");
        }
        value
    }

    pub(super) fn is_still(&self) -> bool {
        self.kind.is_none()
    }
}

pub(super) fn message_id(
    sender: EndpointId,
    recipient: &str,
    submission: Uuid,
    media: Option<&Dimensions>,
) -> Uuid {
    let mut selection = submission.into_bytes();
    let part = selection[7];
    if !album_id(submission)
        || !matches!(media, Some(Dimensions::Visual(Visual { kind: None, .. })))
    {
        return Uuid::new_v4();
    }

    // Derive a public ID per author and destination. A group operation is
    // only unique within a chat, but message IDs must not alias across chats.
    selection[7] &= 0xf0;
    let hash = Sha256::new()
        .chain_update(crate::protocol::PHOTO_SET_V1)
        .chain_update(sender.as_bytes())
        .chain_update(recipient.as_bytes())
        .chain_update(selection)
        .finalize();
    let mut id = [0; 16];
    id.copy_from_slice(&hash[..16]);
    id[6] = 0x8a;
    id[7] = part;
    id[8] = (id[8] & 0x3f) | 0x80;
    Uuid::from_bytes(id)
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Attachment {
    File {
        name: String,
        size: usize,
    },
    Voice {
        size: usize,
        #[serde(rename = "durationMs")]
        duration_ms: usize,
    },
}

// The device API exposes disjoint fields so old clients won't try to
// rasterize non-visual bytes. The federation wire still uses a single slot.
#[derive(PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Media {
    Image(#[serde(serialize_with = "serialize_device_visual")] Visual),
    Attachment(Attachment),
}

fn serialize_device_visual<S: serde::Serializer>(
    v: &Visual,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    if v.motion_size.is_none() && v.hdr_size.is_none() {
        return v.serialize(serializer);
    }
    v.device_value().serialize(serializer)
}

impl From<Dimensions> for Media {
    fn from(value: Dimensions) -> Self {
        match value {
            Dimensions::Visual(v) => Self::Image(v),
            Dimensions::Attachment(a) => Self::Attachment(a),
        }
    }
}

fn media_hash(sha256: &str) -> Result<[u8; 32]> {
    ensure!(
        sha256.len() == 64
            && sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        Denied::Invalid
    );
    let mut hash = [0; 32];
    for (i, byte) in hash.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&sha256[2 * i..2 * i + 2], 16)?;
    }
    Ok(hash)
}

impl Upload {
    pub(crate) fn needs_media_check(&self) -> bool {
        self.is_paired()
            || self.is_extended()
            || self.is_attachment()
            || (self.is_photo()
                && match self {
                    Self::Inline { jpeg, .. } => jpeg.starts_with("iVBORw0KGgo"),
                    Self::Existing { .. } => true,
                    Self::Large { .. } | Self::JpegFallback(_) => false,
                })
    }

    // Probe support before committing to an ordered peer stream. Submission
    // rechecks visibility, digest and full decode under the writer lock.
    pub(crate) fn is_png_photo(&self, db: &Connection) -> Result<bool> {
        if !self.is_photo() {
            return Ok(false);
        }
        match self {
            Self::Inline { jpeg, .. } => Ok(jpeg.starts_with("iVBORw0KGgo")),
            Self::Existing { sha256, .. } => {
                let hash = media_hash(sha256)?;
                let bytes = super::media::visible(db, &hash)?.ok_or(Denied::UploadRequired)?;
                Ok(bytes.starts_with(PNG))
            }
            Self::Large { .. } | Self::JpegFallback(_) => Ok(false),
        }
    }

    pub(super) fn is_voice(&self) -> bool {
        matches!(
            self.dimensions(),
            Dimensions::Attachment(Attachment::Voice { .. })
        )
    }

    pub(super) fn is_photo(&self) -> bool {
        matches!(
            self.dimensions(),
            Dimensions::Visual(Visual {
                kind: None,
                size: None,
                motion_size: None,
                hdr_size: None,
                motion_header_size: None,
                ..
            })
        )
    }

    fn dimensions(&self) -> &Dimensions {
        match self {
            Self::JpegFallback(original) => original.dimensions(),
            Self::Inline { dimensions, .. }
            | Self::Existing { dimensions, .. }
            | Self::Large { dimensions, .. } => dimensions,
        }
    }

    pub(super) fn is_large_video(&self) -> bool {
        self.dimensions().is_large_video()
    }

    pub(super) fn is_paired(&self) -> bool {
        self.dimensions().is_paired()
    }

    pub(crate) fn is_extended(&self) -> bool {
        self.dimensions().is_extended()
    }

    pub(crate) fn is_attachment(&self) -> bool {
        matches!(self.dimensions(), Dimensions::Attachment(_))
    }

    pub(crate) fn is_large_file(&self) -> bool {
        self.dimensions().is_large_file()
    }

    // Only a completed upload can mint a reference for a device request.
    // In particular, an inline file can contain arbitrary manifest-like bytes.
    // Server-side forwarding constructs an Existing variant separately.
    pub(crate) fn check_submission(&self, submission_id: Uuid) -> Result<()> {
        match self {
            Self::Large { upload_id, .. } => {
                ensure!(
                    *upload_id == submission_id && self.is_large_file(),
                    Denied::Invalid
                );
            }
            _ => ensure!(!self.is_large_file(), Denied::Invalid),
        }
        Ok(())
    }

    // Hold the writer lock from visibility check through insertion. Another
    // handle must not remove the last visible reference between those steps.
    // This resolves a manifest. Direct and group insertions validate its
    // chunks once, after checking for an already accepted operation.
    pub(super) fn decode(self, db: &rusqlite::Transaction<'_>) -> Result<(Dimensions, Vec<u8>)> {
        let (mut dimensions, bytes) = match self {
            Self::JpegFallback(_) => return Err(Denied::Invalid.into()),
            Self::Large {
                dimensions,
                upload_id,
            } => {
                let size = dimensions.large_size().ok_or(Denied::Invalid)?;
                let manifest = large_files::finish(db, upload_id, size)?;
                (dimensions, manifest)
            }
            Self::Inline { dimensions, jpeg } => {
                ensure!(!dimensions.is_large_file(), Denied::Invalid);
                let bytes = dimensions.decode_base64(&jpeg)?;
                (dimensions, bytes)
            }
            Self::Existing { dimensions, sha256 } => {
                let hash = media_hash(&sha256)?;
                let bytes = super::media::visible(db, &hash)?.ok_or(Denied::UploadRequired)?;
                ensure!(
                    super::digest(&bytes) == hash,
                    "Stored media digest mismatch"
                );
                // The bytes may be shared by several media types. The new
                // message's dimensions, name and duration are still untrusted.
                (dimensions, bytes)
            }
        };
        let large = dimensions.is_large_file();
        if let Dimensions::Visual(v) = &mut dimensions
            && v.motion_size.is_some()
        {
            v.check_bounds()?;
            let first;
            let prefix = if large {
                first = large_files::read_chunk(db, &bytes, 0, false)?;
                &first
            } else {
                &bytes
            };
            v.motion_header_size = Some(motion::header_size(prefix)?);
        }
        dimensions.validate(&bytes)?;
        Ok((dimensions, bytes))
    }
}

pub(super) fn preview<'a>(body: &'a str, image: Option<&'a Dimensions>) -> &'a str {
    if !body.trim().is_empty() {
        return body;
    }
    match image {
        Some(Dimensions::Attachment(Attachment::File { name, .. })) => name,
        Some(Dimensions::Attachment(Attachment::Voice { .. })) => "Voice message",
        Some(Dimensions::Visual(Visual {
            kind: Some(Kind::Gif),
            ..
        })) => "GIF",
        Some(Dimensions::Visual(Visual {
            kind: Some(Kind::Video),
            ..
        })) => "Video",
        _ => "Photo",
    }
}

impl Dimensions {
    // This check belongs after retry resolution at the point of insertion.
    // Validation also runs on existing archives and must remain read-safe.
    pub(super) fn require_writable(&self) -> Result<()> {
        use crate::device::updates::MediaWrites;
        if self.is_extended() {
            let required = if self.is_large_video() {
                MediaWrites::LargeVideo
            } else if self.is_paired() {
                MediaWrites::Paired
            } else {
                MediaWrites::Extended
            };
            ensure!(MediaWrites::current() >= required, Denied::MediaUpdating);
        }
        Ok(())
    }

    pub(super) fn is_large_video(&self) -> bool {
        matches!(self, Self::Visual(Visual {kind: Some(Kind::Video), size: Some(n), ..}) if *n > MAX_PAIRED_VIDEO)
    }

    pub(super) fn is_paired(&self) -> bool {
        matches!(self, Self::Visual(v) if v.motion_size.is_some() || v.hdr_size.is_some())
    }

    pub(super) fn is_extended(&self) -> bool {
        matches!(self, Self::Visual(Visual { size: Some(_), .. }))
    }

    // The wire header can be checked before transfer. Once every chunk is
    // present, inspect the actual content before publishing or forwarding.
    pub(super) fn require_complete(&self, db: &Connection, manifest: &[u8]) -> Result<()> {
        self.complete_with_thumbnail(db, manifest, None)
    }

    pub(super) fn complete_with_thumbnail(
        &self,
        db: &Connection,
        manifest: &[u8],
        thumbnail: Option<&mut Thumbnail>,
    ) -> Result<()> {
        large_files::require_complete(db, manifest)?;
        if let Self::Visual(visual) = self {
            let size = visual.size.ok_or(Denied::Invalid)?;
            if self.is_large_video() {
                return large_video::validate(db, manifest, *visual);
            }
            large_files::validate_visual(db, manifest, size, |data| {
                visual.validate_with_thumbnail(data, thumbnail)
            })?;
        }
        Ok(())
    }

    fn large_size(&self) -> Option<u64> {
        match self {
            Self::Visual(Visual {
                size: Some(size), ..
            }) if *size > MAX_MEDIA => Some(*size as u64),
            Self::Attachment(Attachment::File { size, .. }) if *size > MAX_MEDIA => {
                Some(*size as u64)
            }
            _ => None,
        }
    }

    pub(crate) fn is_large_file(&self) -> bool {
        self.large_size().is_some()
    }

    pub(crate) fn is_clip(&self) -> bool {
        matches!(self, Self::Visual(Visual { kind: Some(_), .. }))
    }

    fn decode_base64(&self, encoded: &str) -> Result<Vec<u8>> {
        let limit = if matches!(
            self,
            Self::Visual(Visual {
                kind: None,
                size: None,
                motion_size: None,
                hdr_size: None,
                motion_header_size: None,
                ..
            })
        ) {
            MAX_JPEG / 3 * 4
        } else {
            MAX_BASE64
        };
        ensure!(encoded.len() <= limit, Denied::Invalid);
        STANDARD.decode(encoded).map_err(|_| Denied::Invalid.into())
    }

    pub(super) fn decode(&self, encoded: &str) -> Result<Vec<u8>> {
        self.decode_with_thumbnail(encoded, None)
    }

    pub(super) fn decode_with_thumbnail(
        &self,
        encoded: &str,
        thumbnail: Option<&mut Thumbnail>,
    ) -> Result<Vec<u8>> {
        let bytes = self.decode_base64(encoded)?;
        self.validate_with_thumbnail(&bytes, thumbnail)?;
        Ok(bytes)
    }

    pub(super) fn validate(&self, bytes: &[u8]) -> Result<()> {
        self.validate_with_thumbnail(bytes, None)
    }

    pub(super) fn validate_with_thumbnail(
        &self,
        bytes: &[u8],
        thumbnail: Option<&mut Thumbnail>,
    ) -> Result<()> {
        ensure!((1..=MAX_MEDIA).contains(&bytes.len()), Denied::Invalid);
        match self {
            Self::Visual(image) => {
                ensure!(
                    image.motion_size.is_some() == image.motion_header_size.is_some(),
                    Denied::Invalid
                );
                if let Some(length) = self.large_size() {
                    image.check_bounds()?;
                    large_files::validate(bytes, length)
                } else {
                    image.validate_with_thumbnail(bytes, thumbnail)
                }
            }
            Self::Attachment(Attachment::File { name, size }) => {
                ensure!(valid_filename(name), Denied::Invalid);
                if let Some(length) = self.large_size() {
                    return large_files::validate(bytes, length);
                }
                ensure!(*size == bytes.len(), Denied::Invalid);
                Ok(())
            }
            Self::Attachment(Attachment::Voice { size, duration_ms }) => {
                ensure!(
                    *size == bytes.len() && voice_duration(bytes) == Some(*duration_ms),
                    Denied::Invalid
                );
                Ok(())
            }
        }
    }
}

fn valid_filename(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 180
        || name.trim() != name
        || name.ends_with('.')
        || name.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
        || name.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{fffd}'))
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

// Only the canonical 44-byte RIFF header is accepted. No ancillary chunks,
// compressed data or duration inferred from untrusted container fields.
fn voice_duration(bytes: &[u8]) -> Option<usize> {
    const RATE: usize = 16_000;
    let data = bytes.len().checked_sub(44)?;
    if !(16..=120 * RATE * 2).contains(&data)
        || !data.is_multiple_of(2)
        || &bytes[..4] != b"RIFF"
        || bytes[4..8] != ((bytes.len() - 8) as u32).to_le_bytes()
        || &bytes[8..24] != b"WAVEfmt \x10\0\0\0\x01\0\x01\0"
        || bytes[24..28] != (RATE as u32).to_le_bytes()
        || bytes[28..32] != (2 * RATE as u32).to_le_bytes()
        || &bytes[32..40] != b"\x02\0\x10\0data"
        || bytes[40..44] != (data as u32).to_le_bytes()
    {
        return None;
    }
    Some((data + 16) / 32)
}

fn sanitized_movie_header(header: &[u8]) -> bool {
    ![
        b"\xa9xyz".as_slice(),
        b"com.apple.quicktime.location",
        b"com.apple.quicktime.make",
        b"com.apple.quicktime.model",
    ]
    .iter()
    .any(|key| header.windows(key.len()).any(|w| w == *key))
}

// mp4io accepts repeated movie headers and ignores a short trailing
// suffix. Require one complete movie and samples inside its media bytes.
fn media_ranges(clip: &[u8]) -> Option<Vec<std::ops::Range<u64>>> {
    let mut ranges = vec![];
    let mut offset = 0;
    let mut movie = false;
    while offset < clip.len() {
        let data = &clip[offset..];
        let (header, size) = match u32::from_be_bytes(data.get(..4)?.try_into().ok()?) {
            0 => (8, data.len()),
            1 => (
                16,
                usize::try_from(u64::from_be_bytes(data.get(8..16)?.try_into().ok()?)).ok()?,
            ),
            n => (8, n as usize),
        };
        if size < header || size > data.len() {
            return None;
        }
        match data.get(4..8)? {
            b"ftyp" if offset == 0 => (),
            b"moov" if !movie => {
                movie = true;
                // Never accept camera or location tags from an unsanitized
                // source. Inspect the header, not compressed frame data.
                if !sanitized_movie_header(&data[..size]) {
                    return None;
                }
            }
            b"mdat" if ranges.len() < 64 => {
                ranges.push((offset + header) as u64..(offset + size) as u64)
            }
            b"free" | b"wide" | b"skip" => (),
            _ => return None,
        }
        offset += size;
    }
    (movie && !ranges.is_empty()).then_some(ranges)
}

impl Visual {
    pub(super) fn still(width: u16, height: u16) -> Self {
        Self {
            width,
            height,
            kind: None,
            size: None,
            motion_size: None,
            hdr_size: None,
            motion_header_size: None,
        }
    }

    fn check_bounds(self) -> Result<()> {
        if let Some(skip) = self.motion_header_size {
            ensure!(
                self.motion_size.is_some()
                    && (4..=65537).contains(&skip)
                    && self.base_size().is_some_and(|n| n >= 4),
                Denied::Invalid
            );
        }
        if let Some(clip) = self.motion_size {
            ensure!(
                self.is_still()
                    && (1..=MAX_MEDIA).contains(&clip)
                    && self.size.is_some_and(|total| total > clip),
                Denied::Invalid
            );
        }
        if let Some(hdr) = self.hdr_size {
            ensure!(
                self.kind == Some(Kind::Video)
                    && (1..MAX_PAIRED_VIDEO).contains(&hdr)
                    && self
                        .size
                        .is_some_and(|total| total <= MAX_PAIRED_VIDEO && total > hdr + 24),
                Denied::Invalid
            );
        }
        let (side, limit) = match self.kind {
            Some(Kind::Gif) => {
                ensure!(self.size.is_none(), Denied::Invalid);
                (1920, MAX_MEDIA)
            }
            Some(Kind::Video) => (1920, MAX_EXTENDED_VIDEO),
            None => (
                if self.size.is_some() {
                    MAX_EXTENDED_SIDE
                } else {
                    MAX_SIDE
                },
                MAX_EXTENDED_STILL,
            ),
        };
        ensure!(
            (1..=side).contains(&self.width)
                && (1..=side).contains(&self.height)
                && self.size.is_none_or(|n| (1..=limit).contains(&n)),
            Denied::Invalid
        );
        Ok(())
    }

    // Validate the container, AVC configuration and sample ranges without
    // decoding frames. Bound the sample index independently of the file size.
    fn validate_clip(expected: Option<Self>, bytes: &[u8]) -> Result<Mp4<'_>> {
        ensure!(bytes.get(4..8) == Some(b"ftyp"), Denied::Invalid);
        hdr::check_plain(bytes)?;
        let movie = Mp4::parse_with_limits(
            bytes,
            Strictness::Strict,
            Limits::default().with_max_index_bytes(MAX_MEDIA),
        )
        .map_err(|_| Denied::Invalid)?;
        let mut video = false;
        for track in movie.tracks() {
            if track.kind() != TrackKind::Video {
                continue;
            }
            let [SampleEntry::Video(entry)] = track.sample_entries() else {
                return Err(Denied::Invalid.into());
            };
            let CodecConfig::Avc(avc) = &entry.config else {
                return Err(Denied::Invalid.into());
            };
            // A phone may write portrait video using a track transform.
            let size = (entry.width, entry.height);
            ensure!(
                !video
                    && entry.codec == Codec::H264
                    && entry.protection_info.is_empty()
                    && !avc.sps.is_empty()
                    && !avc.pps.is_empty()
                    && (1..=1920).contains(&size.0)
                    && (1..=1920).contains(&size.1)
                    && expected.is_none_or(|v| size == (v.width, v.height)
                        || (v.kind == Some(Kind::Video) && size == (v.height, v.width)))
                    && track.sample_count() > 0
                    && track.data_size() <= bytes.len() as u64,
                Denied::Invalid
            );
            for sample in track.samples() {
                let sample = sample.map_err(|_| Denied::Invalid)?;
                ensure!(
                    !sample.data.is_empty() && sample.description_index == 1,
                    Denied::Invalid
                );
            }
            video = true;
        }
        ensure!(video, Denied::Invalid);
        Ok(movie)
    }

    // Validate untrusted headers before allocating the decoded raster. A
    // matching SOF header alone doesn't mean the image is decodable.
    pub(super) fn validate(self, jpeg: &[u8]) -> Result<()> {
        self.validate_with_thumbnail(jpeg, None)
    }

    fn validate_with_thumbnail(self, jpeg: &[u8], thumbnail: Option<&mut Thumbnail>) -> Result<()> {
        self.check_bounds()?;
        match self.size {
            Some(size) => ensure!(jpeg.len() == size, Denied::Invalid),
            None if self.is_still() => ensure!(jpeg.len() <= MAX_JPEG, Denied::Invalid),
            None => ensure!(jpeg.len() <= MAX_MEDIA, Denied::Invalid),
        }
        if let Some(size) = self.hdr_size {
            return hdr::validate(jpeg, size, self.width, self.height);
        }
        if self.kind.is_some() {
            return Self::validate_clip(Some(self), jpeg).map(|_| ());
        }
        if let Some(size) = self.motion_size {
            let (primary, clip) = jpeg.split_at(jpeg.len() - size);
            motion::validate(primary, clip)?;
            if let Some(skip) = self.motion_header_size {
                ensure!(motion::header_size(primary)? == skip, Denied::Invalid);
            }
            Self::decode_jpeg(primary, Some(self), thumbnail)?;
            return Ok(());
        }
        if jpeg.starts_with(PNG) {
            Self::decode_png(jpeg, Some(self), thumbnail).map_err(|_| Denied::Invalid)?;
        } else {
            Self::decode_jpeg(jpeg, Some(self), thumbnail)?;
        }
        Ok(())
    }

    // Bot uploads have no signed dimensions. Their receipt binds the exact
    // uploaded bytes, so reject metadata instead of rewriting the image.
    pub(super) fn decode_bot_photo(bytes: &[u8], thumbnail: &mut Thumbnail) -> Result<Self> {
        ensure!(bytes.len() <= MAX_JPEG, Denied::Invalid);
        let Some(mut chunks) = bytes.strip_prefix(PNG) else {
            return Self::decode_jpeg(bytes, None, Some(thumbnail));
        };
        // Allow only image data, including palette transparency. The PNG
        // decoder below checks the actual chunk structure and image.
        while let Some((header, rest)) = chunks.split_first_chunk::<8>() {
            let length = u32::from_be_bytes(header[..4].try_into()?) as usize;
            chunks = rest
                .get(length..)
                .and_then(|crc| crc.get(4..))
                .ok_or(Denied::Invalid)?;
            match &header[4..] {
                b"IHDR" | b"PLTE" | b"tRNS" | b"IDAT" => (),
                b"IEND" if chunks.is_empty() => {
                    return Self::decode_png(bytes, None, Some(thumbnail));
                }
                _ => break,
            }
        }
        Err(Denied::Invalid.into())
    }

    fn decode_png(
        bytes: &[u8],
        expected: Option<Self>,
        thumbnail: Option<&mut Thumbnail>,
    ) -> Result<Self> {
        let bot_upload = expected.is_none();
        ensure!(bytes.ends_with(b"\x00\x00\x00\x00IEND\xaeB\x60\x82"));
        let mut decoder = png::Decoder::new_with_limits(
            std::io::Cursor::new(bytes),
            png::Limits { bytes: 1024 * 1024 },
        );
        decoder.set_ignore_text_chunk(true);
        decoder.set_ignore_iccp_chunk(true);
        // Preserve the validation limits for 16-bit PNGs. Palette and
        // transparency expansion otherwise fit the same 4-byte pixel budget.
        if bot_upload
            || (thumbnail.is_some()
                && decoder.read_header_info()?.bit_depth != png::BitDepth::Sixteen)
        {
            decoder.set_transformations(png::Transformations::EXPAND);
        }
        let mut reader = decoder.read_info()?;
        let info = reader.info();
        let visual = Self {
            size: expected.and_then(|v| v.size),
            ..Self::still(info.width.try_into()?, info.height.try_into()?)
        };
        visual.check_bounds()?;
        ensure!(expected.is_none_or(|v| v == visual), Denied::Invalid);
        ensure!(info.animation_control.is_none() && info.frame_control.is_none());
        ensure!(
            matches!(
                info.color_type,
                png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
            ) || info.trns.is_some()
        );
        let size = reader.output_buffer_size().ok_or(Denied::Invalid)?;
        ensure!(size <= usize::from(visual.width) * usize::from(visual.height) * 4);
        let mut pixels = vec![0; size];
        let frame = reader.next_frame(&mut pixels)?;
        reader.finish()?;
        if bot_upload {
            // An unused alpha channel does not qualify for photoPng.
            ensure!(frame.bit_depth == png::BitDepth::Eight);
            ensure!(matches!(
                frame.color_type,
                png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
            ));
            let channels = frame.color_type.samples();
            ensure!(
                pixels[channels - 1..]
                    .iter()
                    .step_by(channels)
                    .any(|&a| a != 255)
            );
        }
        if let Some(out) = thumbnail
            && frame.bit_depth == png::BitDepth::Eight
            && matches!(
                frame.color_type,
                png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
            )
        {
            out.sample(visual, &pixels, frame.color_type.samples());
        }
        Ok(visual)
    }

    fn decode_jpeg(
        jpeg: &[u8],
        expected: Option<Self>,
        thumbnail: Option<&mut Thumbnail>,
    ) -> Result<Self> {
        ensure!(
            jpeg.len() <= expected.and_then(|v| v.size).unwrap_or(MAX_JPEG)
                && jpeg.starts_with(&[0xff, 0xd8])
                && jpeg.ends_with(&[0xff, 0xd9]),
            Denied::Invalid
        );
        let mut unread = jpeg;
        let mut decoder = jpeg_decoder::Decoder::new(&mut unread);
        decoder.read_info().map_err(|_| Denied::Invalid)?;
        let info = decoder.info().ok_or(Denied::Invalid)?;
        let visual = Self {
            size: expected.and_then(|v| v.size),
            motion_size: expected.and_then(|v| v.motion_size),
            motion_header_size: expected.and_then(|v| v.motion_header_size),
            ..Self::still(info.width, info.height)
        };
        visual.check_bounds()?;
        ensure!(expected.is_none_or(|v| v == visual), Denied::Invalid);
        decoder
            .set_max_decoding_buffer_size(usize::from(info.width) * usize::from(info.height) * 4);
        let pixels = decoder.decode().map_err(|_| Denied::Invalid)?;
        if visual.motion_size.is_some() {
            // A second EOI after arbitrary padding cannot redefine the split.
            ensure!(decoder.exif_data().is_none(), Denied::Invalid);
            ensure!(unread.is_empty(), Denied::Invalid);
        } else {
            ensure!(
                decoder.xmp_data().is_none_or(|xmp| !xmp
                    .windows(b"MotionPhoto".len())
                    .any(|name| name == b"MotionPhoto")),
                Denied::Invalid
            );
            // A gain map can follow the SDR base image as another JPEG.
            // A movie with a forged second EOI is not a still.
            ensure!(
                unread.is_empty() || unread.starts_with(b"\xff\xd8"),
                Denied::Invalid
            );
        }
        if let Some(out) = thumbnail {
            match info.pixel_format {
                jpeg_decoder::PixelFormat::L8 => out.sample(visual, &pixels, 1),
                jpeg_decoder::PixelFormat::RGB24 => out.sample(visual, &pixels, 3),
                _ => (),
            }
        }
        Ok(visual)
    }
}

// Reuse the validation raster. Sample at most 16 points per output pixel,
// independent of upload size. No second decode, full-size copy or media read.
#[derive(Default)]
pub(super) struct Thumbnail {
    width: u16,
    height: u16,
    rgb: Vec<u8>,
}

impl Thumbnail {
    fn sample(&mut self, visual: Visual, pixels: &[u8], channels: usize) {
        let (w, h) = (visual.width as usize, visual.height as usize);
        if pixels.len() != w * h * channels {
            return;
        }
        let side = w.max(h).max(48);
        let scaled = |n: usize| ((n * 48 + side / 2) / side).max(1);
        let (width, height) = (scaled(w), scaled(h));
        self.width = width as u16;
        self.height = height as u16;
        self.rgb = Vec::with_capacity(width * height * 3);
        for y in 0..height {
            for x in 0..width {
                let mut sums = [0u32; 3];
                for dy in 0..4 {
                    let row = (8 * y + 2 * dy + 1) * h / (height * 8);
                    for dx in 0..4 {
                        let col = (8 * x + 2 * dx + 1) * w / (width * 8);
                        let pixel = &pixels[(row * w + col) * channels..];
                        // Composite transparent pixels before JPEG encoding so
                        // hidden RGB values never appear in a notification.
                        let alpha = if channels == 2 || channels == 4 {
                            pixel[channels - 1] as u32
                        } else {
                            255
                        };
                        for (c, sum) in sums.iter_mut().enumerate() {
                            let color = pixel[if channels < 3 { 0 } else { c }] as u32;
                            *sum += color * alpha + 255 * (255 - alpha);
                        }
                    }
                }
                self.rgb.extend(sums.map(|sum| (sum / (16 * 255)) as u8));
            }
        }
    }

    pub(super) fn encode(&self) -> Option<String> {
        if self.rgb.is_empty() {
            return None;
        }
        // Encode once for all eligible devices. Give noisy images a smaller
        // fallback, leaving space for the encrypted caption and inbox tags.
        let mut bytes = Vec::new();
        for (side, quality) in [(48, 52), (32, 38), (16, 30)] {
            let scaled;
            let (rgb, w, h) = if side == 48 {
                (&self.rgb, self.width, self.height)
            } else {
                let src = image::ImageBuffer::<image::Rgb<u8>, _>::from_raw(
                    self.width.into(),
                    self.height.into(),
                    self.rgb.as_slice(),
                )?;
                let w = (src.width() * side / 48).max(1);
                let h = (src.height() * side / 48).max(1);
                scaled = image::imageops::thumbnail(&src, w, h);
                (scaled.as_raw(), w as u16, h as u16)
            };
            bytes.clear();
            let mut encoder = jpeg_encoder::Encoder::new(&mut bytes, quality);
            encoder.set_optimized_huffman_tables(true);
            encoder
                .encode(rgb, w, h, jpeg_encoder::ColorType::Rgb)
                .ok()?;
            // 600 bytes become 800 base64 characters, leaving 700 for JSON.
            if bytes.len() <= 600 {
                return Some(STANDARD.encode(&bytes));
            }
        }
        None
    }
}

pub(super) fn insert(db: &Connection, sender: &str, id: &str, jpeg: &[u8]) -> Result<()> {
    let hash = super::media::intern(db, jpeg)?;
    db.execute(
        "INSERT INTO message_media(sender,id,hash) VALUES(?,?,?)",
        params![sender, id, hash],
    )?;
    Ok(())
}

// Keep upload IDs scoped to the authenticated archive. Downloads deliberately
// take a message reference, never an upload ID, hash or caller-supplied path.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Transfer {
    Probe {
        #[serde(default)]
        motion: bool,
        #[serde(default)]
        hdr: bool,
        #[serde(default, rename = "largeVideo")]
        large_video: bool,
        peer: Option<EndpointId>,
        group: Option<String>,
    },
    Status {
        id: Uuid,
        size: u64,
    },
    Put {
        id: Uuid,
        size: u64,
        offset: u64,
        data: String,
    },
    Get {
        #[serde(default)]
        paired: bool,
        group: Option<String>,
        sender: EndpointId,
        id: Uuid,
        offset: u64,
    },
}

impl super::Shared {
    pub(crate) async fn file_preview(
        &self,
        token: String,
        group: Option<String>,
        target: MessageRef,
    ) -> Result<serde_json::Value> {
        // Bound input memory before reading any bytes, including across accounts.
        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let _slot = SLOTS.acquire().await?;
        let (name, size, source, token, group) = self
            .with_store(move |store| {
                store.authorize(&token)?;
                let (metadata, source) = store.device_media(group.as_deref(), target)?;
                let Dimensions::Attachment(Attachment::File { name, size }) = metadata else {
                    return Err(Denied::NoImage.into());
                };
                Ok((name, size, source, token, group))
            })
            .await?;
        if size > crate::file_preview::MAX_INPUT || !crate::file_preview::supported(&name) {
            return Ok(serde_json::json!({}));
        }
        let bytes = if size > MAX_MEDIA {
            // Only read published, digest-checked chunks of the authorized
            // manifest. Release the account lock between chunks for sync.
            let manifest = std::sync::Arc::new(source);
            let mut bytes = Vec::with_capacity(size);
            while bytes.len() < size {
                let offset = bytes.len() as u64;
                let manifest = manifest.clone();
                let chunk = self
                    .with_store(move |s| large_files::get(&s.db, &manifest, offset))
                    .await?;
                bytes.extend_from_slice(&chunk);
            }
            bytes
        } else {
            source
        };
        let preview = crate::file_preview::preview(name, bytes).await;
        // Rendering happens without the store lock. The message may have
        // been hidden, membership lost or the device revoked in the meantime.
        self.with_store(move |store| {
            store.authorize(&token)?;
            if let Some(g) = group {
                store.group_file_metadata(&g, target)?;
            } else {
                ensure!(
                    store.db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM message_images WHERE sender=? AND id=?)",
                        params![target.sender.to_string(), target.id.to_string()],
                        |row| row.get::<_, bool>(0),
                    )?,
                    Denied::NoImage
                );
            }
            Ok(preview)
        })
        .await
    }

    // Check the *current* route without committing a message or waking
    // subscribers. Submit checks again because membership may have changed.
    pub(crate) async fn probe_extended_media(
        &self,
        token: String,
        peer: Option<EndpointId>,
        group: Option<String>,
        paired: bool,
        large_video: bool,
    ) -> Result<()> {
        let peers = self
            .with_store(move |store| {
                store.authorize(&token)?;
                match (peer, group) {
                    (None, Some(group)) => {
                        store.joined(&group)?;
                        store.group_peers(&group)
                    }
                    (Some(peer), None) if peer == store.account.id => Ok(vec![]),
                    (Some(peer), None) => {
                        ensure!(!store.has_bot_contact(peer)?, Denied::BotTextOnly);
                        ensure!(store.trusted(peer)?, Denied::Unknown);
                        Ok(vec![peer])
                    }
                    _ => Err(Denied::Invalid.into()),
                }
            })
            .await?;
        let capability = if large_video {
            super::Capability::LargeVideo
        } else if paired {
            super::Capability::PairedMedia
        } else {
            super::Capability::ExtendedMedia
        };
        self.require_send_media(peers, capability).await
    }
}

impl Store {
    pub(crate) fn transfer_file(&self, request: Transfer) -> Result<serde_json::Value> {
        use serde_json::json;
        match request {
            Transfer::Probe { .. } => Err(Denied::Invalid.into()),
            Transfer::Status { id, size } => {
                Ok(json!({"offset": large_files::status(&self.db, id, size)?}))
            }
            Transfer::Put {
                id,
                size,
                offset,
                data,
            } => {
                ensure!(
                    data.len() <= (large_files::CHUNK_BYTES as usize).div_ceil(3) * 4,
                    Denied::Invalid
                );
                let chunk = STANDARD.decode(data).map_err(|_| Denied::Invalid)?;
                Ok(json!({"offset": large_files::put(&self.db, id, size, offset, &chunk)?}))
            }
            Transfer::Get {
                group,
                sender,
                id,
                offset,
                paired,
            } => {
                let chunk = self.device_bytes(
                    group.as_deref(),
                    MessageRef { sender, id },
                    paired,
                    Some(offset),
                )?;
                Ok(json!({"data": STANDARD.encode(chunk)}))
            }
        }
    }

    pub(super) fn group_file_metadata(
        &self,
        group: &str,
        target: MessageRef,
    ) -> Result<Dimensions> {
        self.joined(group)?;
        let image: String = self.db.query_row(
            "SELECT image FROM group_messages WHERE group_id=? AND sender=? AND id=? AND image IS NOT NULL",
            params![group, target.sender.to_string(), target.id.to_string()],
            |row| row.get(0),
        ).optional()?.ok_or(Denied::NoImage)?;
        Ok(serde_json::from_str(&image)?)
    }

    pub(super) fn direct_media(&self, target: MessageRef) -> Result<(Dimensions, Vec<u8>)> {
        let (header, bytes): (Vec<u8>, Vec<u8>) = self
            .db
            .query_row(
                "SELECT wire,jpeg FROM message_images JOIN messages USING(sender,id)
             WHERE sender=? AND id=?",
                params![target.sender.to_string(), target.id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::NoImage)?;
        let event: super::Event = serde_json::from_slice(&header)?;
        Ok((event.image.ok_or(Denied::NoImage)?, bytes))
    }

    #[cfg(test)]
    pub fn message_image(&self, target: MessageRef) -> Result<String> {
        self.device_image(None, target, false)
    }

    pub(crate) fn device_image(
        &self,
        group: Option<&str>,
        target: MessageRef,
        paired: bool,
    ) -> Result<String> {
        Ok(STANDARD.encode(self.device_bytes(group, target, paired, None)?))
    }

    // Always resolve from the visible message, never a caller-supplied
    // hash, file name or manifest. Large originals return the manifest.
    fn device_media(
        &self,
        group: Option<&str>,
        target: MessageRef,
    ) -> Result<(Dimensions, Vec<u8>)> {
        let (metadata, bytes) = if let Some(g) = group {
            (
                self.group_file_metadata(g, target)?,
                self.group_media_bytes(g, target)?,
            )
        } else {
            self.direct_media(target)?
        };
        if metadata.is_large_file() {
            metadata.validate(&bytes)?;
        }
        Ok((metadata, bytes))
    }

    // Unaware clients can share their download as a still, so they must
    // never receive its hidden soundtrack. Select a representation before
    // choosing the download route. A staged pair may have an inline base.
    fn device_bytes(
        &self,
        group: Option<&str>,
        target: MessageRef,
        paired: bool,
        offset: Option<u64>,
    ) -> Result<Vec<u8>> {
        let (metadata, bytes) = self.device_media(group, target)?;
        let large = metadata.is_large_file();
        if !paired && metadata.is_paired() {
            let Dimensions::Visual(v) = metadata else {
                return Err(Denied::Invalid.into());
            };
            let base = v.base_size().ok_or(Denied::Invalid)?;
            ensure!((base > MAX_MEDIA) == offset.is_some(), Denied::NoImage);
            let len = match offset {
                Some(at) => large_files::chunk_len(base as u64, at)?,
                None => base,
            };
            return motion_projection::read(
                v.size.ok_or(Denied::Invalid)?,
                base,
                v.motion_size,
                offset.unwrap_or_default() as usize,
                len,
                |start, count| {
                    if large {
                        large_files::read_range(&self.db, &bytes, start, count)
                    } else {
                        Ok(bytes
                            .get(start..start + count)
                            .ok_or(Denied::Invalid)?
                            .to_vec())
                    }
                },
            );
        }
        match offset {
            Some(at) if large => large_files::get(&self.db, &bytes, at),
            None if !large => Ok(bytes),
            _ => Err(Denied::NoImage.into()),
        }
    }

    // A device can draw an uncached voice message without downloading audio.
    // Resolve the same visible row and membership as a full media request.
    pub(crate) fn voice_waveform(
        &self,
        group: Option<&str>,
        target: MessageRef,
    ) -> Result<Vec<u8>> {
        let (metadata, bytes) = self.device_media(group, target)?;
        ensure!(
            matches!(metadata, Dimensions::Attachment(Attachment::Voice { .. })),
            Denied::NoImage
        );
        metadata.validate(&bytes)?;
        Ok(voice_peaks(&bytes[44..]))
    }
}

// Match memoPeaks in apps/mobile/voicePeaks.ts. Bound CPU even for two-minute
// recordings, and round the normalized levels once to a byte per column.
fn voice_peaks(pcm: &[u8]) -> Vec<u8> {
    let samples = pcm.len() / 2;
    let mut columns = [0.0_f64; 48];
    let mut max = 128.0_f64;
    for (i, level) in columns.iter_mut().enumerate() {
        let start = samples * i / 48;
        let end = samples * (i + 1) / 48;
        let mut sum = 0_u32;
        let mut count = 0;
        let width = ((end - start) / 8).max(1);
        for at in (start..end).step_by(width) {
            for sample in pcm[2 * at..2 * end.min(at + width.min(128))].chunks_exact(2) {
                sum += u32::from(i16::from_le_bytes([sample[0], sample[1]]).unsigned_abs());
                count += 1;
            }
        }
        *level = f64::from(sum) / f64::from(count.max(1));
        max = max.max(*level);
    }
    columns
        .map(|v| ((v / max).sqrt() * 255.0).round() as u8)
        .to_vec()
}

#[test]
fn short_waveform_counts_each_sample_once() {
    // 480 ms at 16 kHz gives 160 frames per column. A 20-frame pulse in
    // the first column has sqrt(1/8) the height of the full second column.
    let mut pcm = vec![0; 160 * 48 * 2];
    for sample in pcm[..40].chunks_exact_mut(2) {
        sample.copy_from_slice(&i16::MIN.to_le_bytes());
    }
    for sample in pcm[320..640].chunks_exact_mut(2) {
        sample.copy_from_slice(&i16::MIN.to_le_bytes());
    }
    assert_eq!(&voice_peaks(&pcm)[..3], &[90, 255, 0]);
}

#[cfg(test)]
pub(crate) fn test_clip() -> String {
    // A tiny H.264 test pattern plus a legal MP4 free-space box large
    // enough to exercise the one-clip exception to ordinary page limits.
    let mut bytes = include_bytes!("../tests/fixtures/clip.mp4").to_vec();
    let pad = (MAX_MEDIA - bytes.len()) as u32;
    bytes.extend_from_slice(&pad.to_be_bytes());
    bytes.extend_from_slice(b"free");
    bytes.resize(MAX_MEDIA, 0);
    STANDARD.encode(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paired_resources_need_a_bound_size_and_the_correct_base_kind() -> Result<()> {
        use serde_json::{from_value, json};
        for bad in [
            json!({"motionSize":300}),
            json!({"kind":"video","hdrSize":300}),
            json!({"motionSize":0,"size":400}),
            json!({"motionSize":400,"size":400}),
            json!({"size":400,"hdrSize":100}),
            json!({"kind":"video","size":400,"hdrSize":376}),
            json!({"kind":"video","size":400,"hdrSize":100,"motionSize":10}),
            json!({"kind":"gif","size":400,"hdrSize":100}),
        ] {
            let mut metadata = bad;
            metadata["width"] = json!(32);
            metadata["height"] = json!(24);
            let visual: Visual = from_value(metadata)?;
            assert!(visual.check_bounds().is_err());
        }
        Ok(())
    }

    #[test]
    fn extended_visual_rejects_oversized_spoofed_and_bot_inputs() -> Result<()> {
        use serde_json::{from_value, json};
        let png = STANDARD.decode(crate::store::activity::test_png(2560, 2)?)?;
        let image = json!({"width":2560,"height":2,"size":png.len()});
        let dimensions: Dimensions = from_value(image.clone())?;
        dimensions.validate(&png)?;
        let upload: Upload = from_value(
            json!({"width":2560,"height":2,"size":png.len(),"jpeg":STANDARD.encode(&png)}),
        )?;
        assert!(upload.needs_media_check() && !upload.is_photo());
        for invalid in [
            json!({"width":2560,"height":2}),
            json!({"width":2560,"height":2,"size":png.len()+1}),
            json!({"width":2561,"height":2,"size":png.len()}),
            json!({"width":2559,"height":2,"size":png.len()}),
        ] {
            let dimensions: Dimensions = from_value(invalid)?;
            assert!(dimensions.validate(&png).is_err());
        }
        let clip = include_bytes!("../tests/fixtures/clip.mp4");
        let gif: Dimensions =
            from_value(json!({"width":32,"height":24,"kind":"gif","size":clip.len()}))?;
        assert!(gif.validate(clip).is_err());
        Ok(())
    }

    #[test]
    fn extended_video_publishes_only_after_content_validation() -> Result<()> {
        use serde_json::{from_value, json};
        let root = tempfile::tempdir()?;
        let mut home = Store::open(&root.path().join("home"), Some("Jo"))?;
        let me = home.account.id;
        let id = Uuid::new_v4();
        let mut bytes = STANDARD.decode(test_clip())?;
        bytes.extend_from_slice(b"\x00\x00\x00\x08free");
        let size = bytes.len() as u64;
        let upload = |width| {
            from_value(json!({
                "kind":"video","width":width,"height":24,"size":size,"uploadId":id
            }))
        };
        let chunk = large_files::CHUNK_BYTES;
        for (i, part) in bytes.chunks(chunk as usize).enumerate() {
            large_files::put(&home.db, id, size, i as u64 * chunk, part)?;
        }
        // A valid manifest alone cannot promote opaque bytes to a photo or
        // lie about the dimensions. A rejected submission must stay private.
        let fake: Upload = from_value(json!({"width":32,"height":24,"size":size,"uploadId":id}))?;
        assert!(
            home.submit_message(me, id, "".into(), None, Some(fake))
                .is_err()
        );
        assert!(
            home.submit_message(me, id, "".into(), None, Some(upload(12)?))
                .is_err()
        );
        assert!(home.sync(0)?.messages.is_empty());
        let message = home.submit_message(me, id, "".into(), None, Some(upload(32)?))?;
        let retry = home.submit_message(me, id, "".into(), None, Some(upload(32)?))?;
        assert_eq!(message.id, retry.id);
        assert_eq!(home.sync(0)?.messages.len(), 1);
        assert_eq!(serde_json::to_value(&message)?["image"]["size"], size);
        let target = MessageRef {
            sender: me,
            id: message.id,
        };
        assert!(home.message_image(target).is_err());
        let last = || Transfer::Get {
            paired: false,
            group: None,
            sender: me,
            id: message.id,
            offset: chunk * 4,
        };
        assert_eq!(
            home.transfer_file(last())?["data"],
            STANDARD.encode(&bytes[MAX_MEDIA..])
        );
        home.delete_message(from_value(
            json!({"sender":me,"id":message.id,"scope":"me"}),
        )?)?;
        assert!(home.transfer_file(last()).is_err());
        Ok(())
    }

    #[test]
    fn only_valid_photo_set_parts_get_custom_ids() -> Result<()> {
        let sender = iroh::SecretKey::generate().public();
        let still: Dimensions = serde_json::from_str(r#"{"width":32,"height":24}"#)?;
        for field in ["4a20", "8b20", "8a10", "8a22", "8a70"] {
            let id = format!("bd0a888c-1cbe-{field}-9fe2-68c9d531af40").parse()?;
            assert_eq!(
                message_id(sender, "chat", id, Some(&still)).get_version_num(),
                4
            );
        }
        let invalid = "bd0a888c-1cbe-8a20-7fe2-68c9d531af40".parse()?;
        assert_eq!(
            message_id(sender, "chat", invalid, Some(&still)).get_version_num(),
            4
        );
        let id = "bd0a888c-1cbe-8a65-9fe2-68c9d531af40".parse()?;
        assert_eq!(
            message_id(sender, "chat", id, Some(&still)).get_version_num(),
            8
        );
        for media in [None, Some(Kind::Gif), Some(Kind::Video)] {
            let clip = media.map(|kind| {
                Dimensions::Visual(Visual {
                    width: 32,
                    height: 24,
                    kind: Some(kind),
                    size: None,
                    motion_size: None,
                    hdr_size: None,
                    motion_header_size: None,
                })
            });
            assert_eq!(
                message_id(sender, "chat", id, clip.as_ref()).get_version_num(),
                4
            );
        }
        Ok(())
    }

    #[test]
    fn still_png_is_bounded_complete_and_matches_signed_dimensions() -> Result<()> {
        let png = STANDARD.decode(crate::store::activity::test_png(120, 72)?)?;
        let photo = Visual::still(120, 72);
        photo.validate(&png)?;
        assert!(Visual::still(72, 120).validate(&png).is_err());
        assert!(photo.validate(&png[..png.len() - 1]).is_err());
        let mut corrupt = png.clone();
        corrupt[45] ^= 1;
        assert!(photo.validate(&corrupt).is_err());
        let large = STANDARD.decode(crate::store::activity::test_png(1601, 1)?)?;
        assert!(Visual::still(1601, 1).validate(&large).is_err());
        Ok(())
    }

    #[test]
    fn preserve_signed_visual_headers_and_reject_ambiguous_uploads() -> Result<()> {
        for wire in [
            r#"{"width":32,"height":24}"#,
            r#"{"width":32,"height":24,"kind":"gif"}"#,
            r#"{"width":32,"height":24,"kind":"video"}"#,
        ] {
            let dimensions: Dimensions = serde_json::from_str(wire)?;
            assert_eq!(serde_json::to_string(&dimensions)?, wire);
        }
        for wire in [
            r#"{"kind":"file","name":"x","size":1,"width":3,"jpeg":"AQ=="}"#,
            r#"{"kind":"file","name":"x","size":1,"size":2,"jpeg":"AQ=="}"#,
            r#"{"kind":"voice","name":"x","durationMs":1,"size":1,"jpeg":"AQ=="}"#,
            r#"{"width":32,"height":24,"name":"x","jpeg":"AQ=="}"#,
        ] {
            assert!(serde_json::from_str::<Upload>(wire).is_err());
        }
        Ok(())
    }

    #[test]
    fn validate_clip_format_and_dimensions() -> Result<()> {
        let clip = include_bytes!("../tests/fixtures/clip.mp4");
        let gif = Visual {
            width: 32,
            height: 24,
            kind: Some(Kind::Gif),
            size: None,
            motion_size: None,
            hdr_size: None,
            motion_header_size: None,
        };
        gif.validate(clip)?;
        assert_eq!(preview("", Some(&Dimensions::Visual(gif))), "GIF");
        assert!(gif.validate(&clip[..clip.len() - 1]).is_err());
        assert!(Visual { width: 64, ..gif }.validate(clip).is_err());
        assert!(Visual { kind: None, ..gif }.validate(clip).is_err());
        let portrait = Visual {
            width: 24,
            height: 32,
            kind: Some(Kind::Video),
            size: None,
            motion_size: None,
            hdr_size: None,
            motion_header_size: None,
        };
        portrait.validate(clip)?;
        assert_eq!(preview("", Some(&Dimensions::Visual(portrait))), "Video");
        assert!(portrait.validate(&vec![0; MAX_MEDIA + 1]).is_err());
        Ok(())
    }
}
