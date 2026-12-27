//! First-page rasterization for the resource-limited preview worker only.
use base64::{Engine, engine::general_purpose::STANDARD};
use hayro::{
    PixmapSettings, RenderCache, hayro_syntax::Pdf, vello_cpu::color::palette::css::WHITE,
};
use jpeg_encoder::{ColorType, Encoder};
use serde_json::{Value, json};
use std::io::Cursor;

pub(crate) fn render(bytes: &[u8]) -> Option<Value> {
    // Skip truncated files and encrypted trailers, including documents which
    // could be opened with an empty user password. Never try another password.
    if !bytes.starts_with(b"%PDF-")
        || !bytes.trim_ascii_end().ends_with(b"%%EOF")
        || bytes
            .split(|&b| b == b'/')
            .skip(1)
            .any(|key| key.starts_with(b"Encrypt"))
    {
        return None;
    }
    let pdf = Pdf::new(bytes.to_vec()).ok()?;
    let pages = pdf.pages();
    let page = pages.first()?;
    let (width, height) = page.render_dimensions();
    let scale = 600.0 / width.max(height);
    if !scale.is_finite() || !(width * scale >= 1.0 && height * scale >= 1.0) {
        return None;
    }
    // Use only embedded resources and the renderer’s bundled font substitutes.
    let pixmap = hayro::render(
        page,
        &RenderCache::new(),
        &Default::default(),
        &Default::default(),
        &PixmapSettings {
            x_scale: scale,
            y_scale: scale,
            bg_color: WHITE,
        },
    );

    // Bound the output even for dense scans. Reuse the raster on retries.
    let mut buffer = vec![0; 64 * 1024];
    for quality in [82, 50, 14] {
        let mut out = Cursor::new(buffer.as_mut_slice());
        if Encoder::new(&mut out, quality)
            .encode(
                pixmap.data_as_u8_slice(),
                pixmap.width(),
                pixmap.height(),
                ColorType::Rgba,
            )
            .is_ok()
        {
            let length = out.position() as usize;
            return Some(json!({
                "pages": pages.len(),
                "thumbnail": STANDARD.encode(&buffer[..length]),
            }));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_first_page_only_and_counts_the_rest() {
        // A red landscape page followed by a blank page.
        let pdf = b"%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Count 2/Kids[3 0 R 4 0 R]/MediaBox[0 0 200 100]/Resources<<>>>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/Contents 5 0 R>> endobj
4 0 obj <</Type/Page/Parent 2 0 R>> endobj
5 0 obj <</Length 25>>
stream
1 0 0 rg 0 0 200 100 re f
endstream endobj
xref
0 6
0000000000 65535 f\r
0000000009 00000 n\r
0000000054 00000 n\r
0000000147 00000 n\r
0000000205 00000 n\r
0000000248 00000 n\r
trailer
<</Size 6/Root 1 0 R>>
startxref
321
%%EOF";
        let preview = render(pdf).unwrap();
        assert_eq!(preview["pages"], 2);
        let jpeg = STANDARD
            .decode(preview["thumbnail"].as_str().unwrap())
            .unwrap();
        let mut decoder = jpeg_decoder::Decoder::new(jpeg.as_slice());
        let pixels = decoder.decode().unwrap();
        let info = decoder.info().unwrap();
        assert_eq!((info.width, info.height), (600, 300));
        assert!(pixels[0] > 240 && pixels[1] < 10 && pixels[2] < 10);
        assert!(render(&pdf[..pdf.len() - 5]).is_none());
    }
}
