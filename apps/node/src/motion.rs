//! Motion Photos are one JPEG plus a bounded MP4. Accept the deliberately
//! small Android XMP profile produced by Pepper, never arbitrary XML.
use super::{Denied, Visual};
use anyhow::{Result, ensure};
use mp4io::TrackKind;

const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";

pub(super) fn header_size(primary: &[u8]) -> Result<usize> {
    ensure!(
        primary.starts_with(b"\xff\xd8\xff\xe1") && primary.len() >= 6,
        Denied::Invalid
    );
    Ok(2 + usize::from(u16::from_be_bytes([primary[4], primary[5]])))
}

pub(super) fn validate(primary: &[u8], clip: &[u8]) -> Result<()> {
    let end = 2 + header_size(primary)?;
    let xml = primary
        .get(6..end)
        .and_then(|packet| packet.strip_prefix(XMP))
        .filter(|xml| xml.len() <= 4096)
        .and_then(|xml| std::str::from_utf8(xml).ok())
        .ok_or(Denied::Invalid)?;
    // The sole APP1 is the generated motion directory. Reject additional
    // EXIF or XMP segments that could provide conflicting offsets.
    ensure!(
        !primary[end..].windows(2).any(|tag| tag == b"\xff\xe1"),
        Denied::Invalid
    );
    let timestamp = directory(xml, clip.len()).ok_or(Denied::Invalid)?;
    let movie = Visual::validate_clip(None, clip)?;
    super::hdr::check_motion(&movie, clip)?;
    if timestamp >= 0 {
        let track = movie
            .tracks()
            .iter()
            .find(|t| t.kind() == TrackKind::Video)
            .ok_or(Denied::Invalid)?;
        ensure!(
            timestamp as u64 * u64::from(track.timescale()) <= track.duration() * 1_000_000,
            Denied::Invalid
        );
    }
    Ok(())
}

// Only fixed element names and simple ASCII attribute values are legal.
// Match attributes in any order, rejecting duplicates, entities, extra
// resources, processing instructions and unrecognized metadata.
struct Packet<'a>(&'a str);
impl<'a> Packet<'a> {
    fn tag(&mut self, name: &str, fields: &[(&str, &str)]) -> Option<&'a str> {
        let (tag, rest) = self.0.trim_start().strip_prefix('<')?.split_once('>')?;
        self.0 = rest;
        let tag = if name == "Container:Item" {
            tag.strip_suffix('/')?
        } else {
            tag
        };
        let mut parts = tag.split_ascii_whitespace();
        if parts.next()? != name {
            return None;
        }
        let mut seen = 0;
        let mut timestamp = "";
        for part in parts {
            let (key, value) = part.split_once('=')?;
            let value = value
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'')?.strip_suffix('\''))?;
            let i = fields.iter().position(|(k, _)| *k == key)?;
            if seen & (1 << i) != 0 {
                return None;
            }
            seen |= 1 << i;
            if key == "Camera:MotionPhotoPresentationTimestampUs" {
                timestamp = value;
            } else if fields[i].1 != value {
                return None;
            }
        }
        (seen == (1 << fields.len()) - 1).then_some(timestamp)
    }
}

fn directory(xml: &str, size: usize) -> Option<i64> {
    let mut x = Packet(xml);
    x.tag("x:xmpmeta", &[("xmlns:x", "adobe:ns:meta/")])?;
    x.tag(
        "rdf:RDF",
        &[("xmlns:rdf", "http://www.w3.org/1999/02/22-rdf-syntax-ns#")],
    )?;
    let timestamp = x
        .tag(
            "rdf:Description",
            &[
                ("xmlns:Camera", "http://ns.google.com/photos/1.0/camera/"),
                (
                    "xmlns:Container",
                    "http://ns.google.com/photos/1.0/container/",
                ),
                (
                    "xmlns:Item",
                    "http://ns.google.com/photos/1.0/container/item/",
                ),
                ("Camera:MotionPhoto", "1"),
                ("Camera:MotionPhotoVersion", "1"),
                ("Camera:MotionPhotoPresentationTimestampUs", ""),
            ],
        )?
        .parse::<i64>()
        .ok()?;
    x.tag("Container:Directory", &[])?;
    x.tag("rdf:Seq", &[])?;
    x.tag("rdf:li", &[("rdf:parseType", "Resource")])?;
    x.tag(
        "Container:Item",
        &[
            ("Item:Mime", "image/jpeg"),
            ("Item:Semantic", "Primary"),
            ("Item:Padding", "0"),
        ],
    )?;
    x.tag("/rdf:li", &[])?;
    x.tag("rdf:li", &[("rdf:parseType", "Resource")])?;
    x.tag(
        "Container:Item",
        &[
            ("Item:Mime", "video/mp4"),
            ("Item:Semantic", "MotionPhoto"),
            ("Item:Length", &size.to_string()),
        ],
    )?;
    for end in [
        "/rdf:li",
        "/rdf:Seq",
        "/Container:Directory",
        "/rdf:Description",
        "/rdf:RDF",
        "/x:xmpmeta",
    ] {
        x.tag(end, &[])?;
    }
    (x.0.trim().is_empty() && (-1..=4_000_000).contains(&timestamp)).then_some(timestamp)
}

#[cfg(test)]
pub(crate) fn fixture(clip: &[u8]) -> Vec<u8> {
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 80)
        .encode(&[128; 32 * 24], 32, 24, jpeg_encoder::ColorType::Luma)
        .unwrap();
    let xml = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:Camera="http://ns.google.com/photos/1.0/camera/" xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/" Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="-1"><Container:Directory><rdf:Seq><rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Padding="0"/></rdf:li><rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="MotionPhoto" Item:Mime="video/mp4" Item:Length="{length}"/></rdf:li></rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>"#.replace("{length}",&clip.len().to_string());
    let size = (XMP.len() + xml.len() + 2) as u16;
    [
        b"\xff\xd8\xff\xe1".as_slice(),
        &size.to_be_bytes(),
        XMP,
        xml.as_bytes(),
        &jpeg[2..],
        clip,
    ]
    .concat()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn motion_requires_a_single_validated_still_and_timed_movie() -> Result<()> {
        let clip = include_bytes!("../tests/fixtures/clip.mp4");
        let bytes = fixture(clip);
        let visual = Visual {
            size: Some(bytes.len()),
            motion_size: Some(clip.len()),
            ..Visual::still(32, 24)
        };
        visual.validate(&bytes)?;
        assert!(
            Visual {
                motion_size: None,
                ..visual
            }
            .validate(&bytes)
            .is_err()
        );
        assert!(
            Visual {
                motion_size: Some(clip.len() - 1),
                ..visual
            }
            .validate(&bytes)
            .is_err()
        );
        assert!(
            Visual {
                motion_size: Some(super::super::MAX_MEDIA + 1),
                ..visual
            }
            .check_bounds()
            .is_err()
        );
        assert!(
            Visual {
                width: 40,
                ..visual
            }
            .validate(&bytes)
            .is_err()
        );
        let invalid = |needle: &[u8], replacement: &[u8]| {
            let mut data = bytes.clone();
            let pos = data
                .windows(needle.len())
                .position(|b| b == needle)
                .unwrap();
            data[pos..pos + replacement.len()].copy_from_slice(replacement);
            assert!(visual.validate(&data).is_err());
        };
        invalid(b"Item:Length=\"1", b"Item:Length=\"2");
        invalid(b"MotionPhoto=\"1", b"MotionPhoto=\"0");
        invalid(b"ftyp", b"fake");
        invalid(b"mdat", b"free");
        // Even a valid, correctly sized track with a forged movie
        // clock must be rejected. A timescale of 1 exceeds the limit.
        let mut slow = *clip;
        let start = slow.windows(4).position(|b| b == b"mvhd").unwrap() + 16;
        slow[start..start + 4].copy_from_slice(&1u32.to_be_bytes());
        assert!(visual.validate(&fixture(&slow)).is_err());
        let mut extra = bytes;
        extra.extend_from_slice(b"\xff\xd9");
        assert!(Visual::still(32, 24).validate(&extra).is_err());
        Ok(())
    }
}
