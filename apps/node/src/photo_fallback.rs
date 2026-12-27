//! One rendition per submission. Choose it before signing or assigning a
//! sequence number. A retry after a lost response must match the source PNG
//! even when different source pixels flatten to an identical JPEG.
use super::{Denied, Dimensions, MAX_JPEG, PNG, Upload, Visual};
use crate::store::{digest, media};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{OptionalExtension, Transaction, params};
use uuid::Uuid;

// Only hashes are retained, transactionally and only on the sending home.
// The direct message row itself can outlive a deletion as a stream marker.
pub(in crate::store) const FALLBACK_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS photo_fallbacks(
 scope TEXT NOT NULL, sender TEXT NOT NULL, operation TEXT NOT NULL,
 original BLOB NOT NULL CHECK(length(original)=32),
 jpeg BLOB NOT NULL CHECK(length(jpeg)=32),
 PRIMARY KEY(scope,sender,operation)
) STRICT;
CREATE TRIGGER IF NOT EXISTS forget_deleted_photo AFTER INSERT ON dm_deletions BEGIN
 DELETE FROM photo_fallbacks WHERE scope='' AND sender=NEW.sender AND operation=(
    SELECT submission_id FROM messages WHERE sender=NEW.sender AND id=NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS forget_direct_photo AFTER DELETE ON messages BEGIN
 DELETE FROM photo_fallbacks WHERE scope='' AND sender=OLD.sender AND operation=OLD.submission_id;
END;
CREATE TRIGGER IF NOT EXISTS forget_group_photo AFTER DELETE ON group_messages BEGIN
 DELETE FROM photo_fallbacks WHERE scope=OLD.group_id AND sender=OLD.sender AND operation=OLD.operation;
END;";

impl Upload {
    pub(in crate::store) fn into_jpeg_fallback(self) -> Self {
        Self::JpegFallback(Box::new(self))
    }

    pub(in crate::store) fn decode_for_send(
        self,
        tx: &Transaction<'_>,
        scope: &str,
        sender: EndpointId,
        submission: Uuid,
        accepted: bool,
    ) -> Result<(Dimensions, Vec<u8>)> {
        let (upload, fallback) = match self {
            Self::JpegFallback(original) => (*original, true),
            other => (other, false),
        };
        if !fallback && (!accepted || !upload.is_photo()) {
            return upload.decode(tx);
        }
        ensure!(upload.is_photo(), Denied::Invalid);
        let (dimensions, bytes) = upload.decode(tx)?;
        let sender = sender.to_string();
        let operation = submission.to_string();
        if accepted {
            // Fetch the exact bytes, independent of encoder versions and
            // current reachability. The caller still compares the entire post.
            let receipt: Option<([u8; 32], [u8; 32])> = tx.query_row(
                "SELECT original,jpeg FROM photo_fallbacks WHERE scope=? AND sender=? AND operation=?",
                params![scope, sender, operation], |r| Ok((r.get(0)?, r.get(1)?)),
            ).optional()?;
            if let Some((original, jpeg)) = receipt {
                ensure!(digest(&bytes) == original, Denied::Conflict);
                return Ok((
                    dimensions,
                    media::visible(tx, &jpeg)?.ok_or(Denied::Conflict)?,
                ));
            }
            return Ok((dimensions, bytes));
        }

        let Dimensions::Visual(visual) = dimensions else {
            return Err(Denied::Invalid.into());
        };
        ensure!(bytes.starts_with(PNG), Denied::Invalid);
        let jpeg = flatten(visual, &bytes)?;
        tx.execute(
            "INSERT INTO photo_fallbacks VALUES(?,?,?,?,?)",
            params![scope, sender, operation, digest(&bytes), digest(&jpeg)],
        )?;
        Ok((dimensions, jpeg))
    }
}

// The ordinary photo decoder already checked the PNG's dimensions, alpha,
// length and single-frame constraint. Strip metadata and composite on white
// before JPEG encoding so fully transparent pixels cannot leak hidden RGB.
fn flatten(visual: Visual, bytes: &[u8]) -> Result<Vec<u8>> {
    let mut decoder = png::Decoder::new_with_limits(
        std::io::Cursor::new(bytes),
        png::Limits { bytes: 1024 * 1024 },
    );
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info()?;
    let size = reader.output_buffer_size().ok_or(Denied::Invalid)?;
    let count = usize::from(visual.width) * usize::from(visual.height);
    ensure!(size <= count * 4, Denied::Invalid);
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels)?;
    ensure!(
        matches!(
            frame.color_type,
            png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
        ),
        Denied::Invalid
    );
    let channels = frame.color_type.samples();
    let mut rgb = Vec::with_capacity(count * 3);
    for pixel in pixels.chunks_exact(channels) {
        let alpha = u16::from(pixel[channels - 1]);
        for c in 0..3 {
            let value = u16::from(pixel[if channels == 2 { 0 } else { c }]);
            rgb.push((255 - ((255 - value) * alpha + 127) / 255) as u8);
        }
    }
    let mut jpeg = Vec::new();
    for quality in [90, 75, 50, 25, 10, 1] {
        jpeg.clear();
        jpeg_encoder::Encoder::new(&mut jpeg, quality).encode(
            &rgb,
            visual.width,
            visual.height,
            jpeg_encoder::ColorType::Rgb,
        )?;
        if jpeg.len() <= MAX_JPEG {
            visual.validate(&jpeg)?;
            return Ok(jpeg);
        }
    }
    Err(Denied::PngPhotosUnavailable.into())
}

#[test]
fn png_fallback_binds_exact_source_after_restart_and_hides_transparent_rgb() -> Result<()> {
    use crate::store::{MessageRef, Store};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::{from_value, json};

    let root = tempfile::tempdir()?;
    let mut home = Store::open(&root.path().join("home"), Some("Author"))?;
    let sender = home.account.id;
    let peer = iroh::SecretKey::generate().public();
    home.peer(peer, "Peer")?;
    let operation = Uuid::new_v4();
    let upload = |red| -> Result<Upload> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 48, 32);
        encoder.set_color(png::ColorType::Rgba);
        encoder
            .write_header()?
            .write_image_data(&[red, 0, 0, 0].repeat(48 * 32))?;
        Ok(from_value(
            json!({"width":48,"height":32,"jpeg":STANDARD.encode(bytes)}),
        )?)
    };
    let send = |home: &mut Store, image| {
        home.submit_message(peer, operation, "".into(), None, Some(image))
    };
    let id = send(&mut home, upload(0)?.into_jpeg_fallback())?.id;
    let bytes = STANDARD.decode(home.message_image(MessageRef { sender, id })?)?;
    let pixels = jpeg_decoder::Decoder::new(bytes.as_slice()).decode()?;
    assert!(pixels.iter().all(|&v| v >= 254));
    drop(home);

    let mut home = Store::open(&root.path().join("home"), None)?;
    assert_eq!(send(&mut home, upload(0)?)?.id, id);
    // This produces the very same white JPEG, but is a different request.
    assert!(matches!(
        send(&mut home, upload(255)?)
            .err()
            .unwrap()
            .downcast_ref::<Denied>(),
        Some(Denied::Conflict)
    ));
    home.delete_message(from_value(json!({"sender":sender,"id":id,"scope":"me"}))?)?;
    assert!(send(&mut home, upload(0)?).is_err());
    assert_eq!(
        home.db
            .query_row("SELECT count(*) FROM photo_fallbacks", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}
