//! Read embedded artwork only. No extraction to the filesystem, network
//! requests, HTML rendering, or fallback to arbitrary images in the document.
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use rawzip::{CompressionMethod, ZipArchive, ZipSliceArchive};
use serde_json::{Value, json};
use std::io::{Cursor, Read};

const MAX_ART: usize = 6 * 1024 * 1024;
const MAX_ENTRIES: u64 = 8192;

pub(crate) fn render(bytes: &[u8], extension: &str) -> Option<Value> {
    if bytes.len() > 32 * 1024 * 1024 {
        return None;
    }
    let archive = ZipArchive::from_slice(bytes).ok()?;
    let art = match extension {
        "epub" => epub_cover(&archive)?,
        "docx" | "xlsx" | "pptx" => member(
            &archive,
            &[
                "docProps/thumbnail.jpeg",
                "docProps/thumbnail.jpg",
                "docProps/thumbnail.png",
            ],
            MAX_ART,
        )?,
        _ => return None,
    };
    Some(json!({ "thumbnail": STANDARD.encode(thumbnail(&art)?) }))
}

// Scan the central directory without allocating a path table. Neither its
// entry count nor its decoded sizes are trusted for memory allocation.
fn member(archive: &ZipSliceArchive<&[u8]>, names: &[&str], limit: usize) -> Option<Vec<u8>> {
    let mut entries = archive.entries();
    let mut count = 0;
    let mut found = None;
    while let Some(entry) = entries.next_entry().ok()? {
        count += 1;
        if count > MAX_ENTRIES {
            return None;
        }
        if !names
            .iter()
            .any(|name| name.as_bytes() == entry.file_path().as_bytes())
        {
            continue;
        }
        if found.is_some()
            || entry.flags().is_encrypted()
            || entry.mode().is_symlink()
            || entry.compressed_size_hint() > limit as u64
            || entry.uncompressed_size_hint() > limit as u64
        {
            return None;
        }
        found = Some(entry);
    }
    if count != archive.entries_hint() {
        return None;
    }
    let entry = found?;
    let local = archive.get_entry(entry.wayfinder()).ok()?;
    let data = local.data();
    let reader: Box<dyn Read + '_> = match entry.compression_method() {
        CompressionMethod::STORE => Box::new(data),
        CompressionMethod::DEFLATE => Box::new(flate2::bufread::DeflateDecoder::new(data)),
        _ => return None,
    };
    let mut decoded = Vec::new();
    local
        .verifying_reader(reader)
        .take(limit as u64 + 1)
        .read_to_end(&mut decoded)
        .ok()?;
    (decoded.len() <= limit && decoded.len() as u64 == entry.uncompressed_size_hint())
        .then_some(decoded)
}

fn xml(bytes: &[u8]) -> Option<roxmltree::Document<'_>> {
    roxmltree::Document::parse_with_options(
        std::str::from_utf8(bytes).ok()?,
        roxmltree::ParsingOptions {
            nodes_limit: 32_768,
            ..Default::default()
        },
    )
    .ok()
}

fn epub_cover(archive: &ZipSliceArchive<&[u8]>) -> Option<Vec<u8>> {
    let container = member(archive, &["META-INF/container.xml"], 64 * 1024)?;
    let container = xml(&container)?;
    let path = container
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))?
        .attribute("full-path")?;
    if path.len() > 1024
        || path.contains([':', '\\', '\0'])
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return None;
    }
    let opf = member(archive, &[path], 1024 * 1024)?;
    let package = xml(&opf)?;
    let root = package.root_element();
    let manifest = root.children().find(|n| n.has_tag_name("manifest"))?;
    let mut items = manifest.children().filter(|n| n.has_tag_name("item"));
    let cover = items
        .clone()
        .find(|n| {
            n.attribute("properties")
                .is_some_and(|p| p.split_ascii_whitespace().any(|s| s == "cover-image"))
        })
        .or_else(|| {
            let id = root
                .children()
                .find(|n| n.has_tag_name("metadata"))?
                .children()
                .find(|n| n.has_tag_name("meta") && n.attribute("name") == Some("cover"))?
                .attribute("content")?;
            items.find(|n| n.attribute("id") == Some(id))
        })?;
    let href = cover.attribute("href")?;
    let name = artwork_path(path, href)?;
    member(archive, &[&name], MAX_ART)
}

// OPF hrefs are relative URIs, not literal ZIP paths. A book can legitimately
// keep its images in a sibling folder, but cannot leave the archive root.
fn artwork_path(package: &str, href: &str) -> Option<String> {
    if href.len() > 4096 {
        return None;
    }
    let href = percent_encoding::percent_decode_str(href.split(['?', '#']).next()?)
        .decode_utf8()
        .ok()?;
    if href.contains([':', '\\', '\0']) || href.starts_with('/') {
        return None;
    }
    let mut parts: Vec<_> = package.split('/').collect();
    parts.pop();
    for part in href.split('/') {
        match part {
            "" | "." => continue,
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn thumbnail(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    if !matches!(reader.format(), Some(ImageFormat::Jpeg | ImageFormat::Png)) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(6144);
    limits.max_image_height = Some(6144);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if width.checked_mul(height)? > 12_000_000 || decoder.total_bytes() > 48 * 1024 * 1024 {
        return None;
    }
    let original = DynamicImage::from_decoder(decoder).ok()?;
    let reduced = if width.max(height) > 600 {
        original.thumbnail(600, 600)
    } else {
        original
    };
    let mut rgb =
        image::RgbImage::from_pixel(reduced.width(), reduced.height(), image::Rgb([255; 3]));
    for (out, pixel) in rgb.pixels_mut().zip(reduced.into_rgba8().pixels()) {
        let alpha = u16::from(pixel[3]);
        for channel in 0..3 {
            out[channel] = (255 - ((255 - u16::from(pixel[channel])) * alpha + 127) / 255) as u8;
        }
    }
    for quality in [82, 65, 48] {
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, quality)
            .encode(
                &rgb,
                rgb.width() as u16,
                rgb.height() as u16,
                jpeg_encoder::ColorType::Rgb,
            )
            .ok()?;
        if jpeg.len() <= 48 * 1024 {
            return Some(jpeg);
        }
        rgb = image::imageops::thumbnail(
            &rgb,
            (rgb.width() * 2 / 3).max(1),
            (rgb.height() * 2 / 3).max(1),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn archive(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut zip = rawzip::ZipArchiveWriter::new(&mut bytes);
        for &(name, data) in files {
            let (mut entry, config) = zip.new_file(name).start().unwrap();
            let mut writer = config.wrap(&mut entry);
            writer.write_all(data).unwrap();
            let (_, descriptor) = writer.finish().unwrap();
            entry.finish(descriptor).unwrap();
        }
        zip.finish().unwrap();
        bytes
    }

    #[test]
    fn only_the_declared_local_cover_becomes_a_thumbnail() {
        let mut cover = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(640, 960)
            .write_to(&mut cover, ImageFormat::Png)
            .unwrap();
        let book = |href: &str| {
            let opf = format!(
                r#"<package><manifest><item properties="cover-image" href="{href}"/></manifest></package>"#
            );
            archive(&[
                ("META-INF/container.xml", br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#),
                ("OPS/book.opf", opf.as_bytes()),
                ("Art/front cover.png", cover.get_ref()),
            ])
        };
        let result = render(&book("../Art/front%20cover.png"), "epub").unwrap();
        let jpeg = STANDARD
            .decode(result["thumbnail"].as_str().unwrap())
            .unwrap();
        let image = image::load_from_memory_with_format(&jpeg, ImageFormat::Jpeg).unwrap();
        assert_eq!((image.width(), image.height()), (400, 600));
        assert!(render(&book("../../Art/front%20cover.png"), "epub").is_none());
        assert!(render(&book("https://example.org/cover.png"), "epub").is_none());
    }

    #[test]
    fn old_epub_cover_id_and_office_thumbnail_use_separate_entries() {
        let mut cover = Vec::new();
        jpeg_encoder::Encoder::new(&mut cover, 80)
            .encode(&[128; 16 * 16], 16, 16, jpeg_encoder::ColorType::Luma)
            .unwrap();
        let epub = archive(&[
            ("META-INF/container.xml", br#"<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>"#),
            ("book.opf", br#"<package><metadata><meta name="cover" content="a"/></metadata><manifest><item href="cover.jpg" id="a"/></manifest></package>"#),
            ("cover.jpg", &cover),
        ]);
        assert!(render(&epub, "epub").is_some());
        assert!(render(&epub, "docx").is_none());
        let office = archive(&[("docProps/thumbnail.jpeg", &cover)]);
        assert!(render(&office, "docx").is_some());
        assert!(render(&office, "zip").is_none());
    }
}
