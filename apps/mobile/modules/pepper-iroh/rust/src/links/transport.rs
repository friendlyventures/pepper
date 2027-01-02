//! Sender-side response handling. Keep redirect requests on the same filtered
//! client and within the caller's deadline. Never forward headers from a page.
use async_compression::tokio::bufread::{BrotliDecoder, GzipDecoder, ZlibDecoder};
use regex::bytes::Regex;
use reqwest::{
    Response, Url,
    header::{CONTENT_ENCODING, HeaderMap, LOCATION},
};
use std::{io, sync::LazyLock};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt};
use tokio_stream::StreamExt;
use tokio_util::io::StreamReader;

const HTML_LIMIT: usize = 256 * 1024;
const PRODUCT_LIMIT: usize = 1536 * 1024;

pub(super) fn product_image(page: &Url, raw: &str) -> Option<Url> {
    // Media IDs and resize transforms can include punctuation that is
    // otherwise ineligible. Do not extend this exception to signed queries.
    static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"\Ahttps://(?:m\.media-amazon\.com|images-(?:na|eu|fe)\.ssl-images-amazon\.com)",
            r"/images/I/[a-zA-Z0-9_,+.-]{4,140}\.(?:jpg|jpeg|png|webp)\z"
        ))
        .unwrap()
    });
    if pepper_relays::amazon_product(page) && IMAGE.is_match(raw.as_bytes()) {
        return Url::parse(raw).ok();
    }
    None
}

// A provider may route artwork to its dedicated production origin. Accept
// exactly that one host change with no path or parameter changes.
pub(super) fn image_alias(from: &Url, status: u16, headers: &HeaderMap) -> Option<Url> {
    if !matches!(status, 301 | 302 | 307 | 308) || from.domain()? != "images.immediate.co.uk" {
        return None;
    }
    let mut locations = headers.get_all(LOCATION).iter();
    let raw = locations.next()?.to_str().ok()?;
    let mut target = from.clone();
    target
        .set_host(Some("images.production.immediate.co.uk"))
        .ok()?;
    (locations.next().is_none() && target.as_str() == raw).then_some(target)
}

// Only extend the strict image policy for public raster thumbnails. Never
// forward tracking values, opaque cache busters or signed image queries.
pub(super) fn thumbnail_url(page: &Url, raw: &str) -> Option<Url> {
    if raw.len() > 2048 || pepper_relays::social_preview_url(page.as_str()).is_some() {
        return None;
    }
    let (base, query) = raw.split_once('?')?;
    if !matches!(
        base.rsplit_once('.')?.1.to_ascii_lowercase().as_str(),
        "png" | "jpeg" | "jpg" | "webp"
    ) {
        return None;
    }
    let mut target = super::strict_image_url(page, base).or_else(|| {
        // Wikimedia filenames use underscores between words. Only treat these
        // as separators on Commons thumbnails linked by Wikipedia articles.
        if !page.domain()?.ends_with(".wikipedia.org")
            || !base.starts_with("https://thumb.wikimedia.org/wikipedia/commons/thumb/")
        {
            return None;
        }
        super::eligible(&base.replace('_', "-"))?;
        Url::parse(base).ok()
    })?;
    if (8..=14).contains(&query.len())
        && query.bytes().all(|b| b.is_ascii_digit())
        && page.domain() == target.domain()
    {
        return Some(target);
    }
    let dimension = |n: &str| {
        (1..=4).contains(&n.len())
            && n.bytes().all(|b| b.is_ascii_digit())
            && n.parse::<u16>().is_ok_and(|v| (1..=4096).contains(&v))
    };
    let mut keep = Vec::new();
    let mut seen = Vec::new();
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        if seen.contains(&key) {
            return None;
        }
        seen.push(key);
        match key {
            "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term"
                if value.len() <= 128
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._~-+".contains(&b)) =>
            {
                continue;
            }
            "w" | "h" | "width" | "height" if dimension(value) => (),
            "resize" => {
                let (w, h) = value
                    .split_once("%2C")
                    .or_else(|| value.split_once("%2c"))
                    .or_else(|| value.split_once([',', 'x']))?;
                if !dimension(w) || !dimension(h) {
                    return None;
                }
            }
            _ => return None,
        }
        keep.push(pair);
    }
    if !keep.is_empty() {
        target.set_query(Some(&keep.join("&")));
    }
    Some(target)
}

pub(super) fn redirect(from: &Url, status: u16, headers: &HeaderMap, hop: usize) -> Option<Url> {
    if hop > 3 || !matches!(status, 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    let mut locations = headers.get_all(LOCATION).iter();
    let raw = locations.next()?.to_str().ok()?;
    if locations.next().is_some() || raw.len() > 2048 || raw.contains(['\\', '#', ',']) {
        return None;
    }
    // Feed the raw path to the validator before URL parsing can erase dot
    // segments, escapes or default ports. Only accept root-relative paths.
    let absolute;
    let raw = if raw.starts_with('/') && !raw.starts_with("//") {
        absolute = format!("https://{}{raw}", from.domain()?);
        &absolute
    } else {
        raw
    };
    let to = Url::parse(&pepper_relays::public_preview_url(raw)?).ok()?;
    let (source, target) = (from.domain()?, to.domain()?);
    let same = source == target
        || source.strip_prefix("www.") == Some(target)
        || target.strip_prefix("www.") == Some(source);
    // Permit one change of site from a known public shortening service.
    // The destination must pass the ordinary public page policy independently.
    let short = hop == 1
        && from.query().is_none()
        && match source {
            "a.co" | "amzn.to" | "amzn.eu" => pepper_relays::amazon_product(&to),
            "bit.ly" | "tinyurl.com" | "t.co" | "ow.ly" | "buff.ly" | "lnkd.in" => {
                let code = from.path().trim_matches('/');
                (1..=23).contains(&code.len())
                    && code
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            }
            _ => false,
        };
    (same || short).then_some(to)
}

fn encoding(headers: &HeaderMap) -> Option<String> {
    let mut values = headers.get_all(CONTENT_ENCODING).iter();
    let value = match values.next() {
        Some(v) => v.to_str().ok()?.trim().to_ascii_lowercase(),
        None => "identity".into(),
    };
    values.next().is_none().then_some(value)
}

fn stream(response: Response) -> impl AsyncBufRead + Unpin {
    StreamReader::new(
        response
            .bytes_stream()
            .map(|chunk| chunk.map_err(io::Error::other)),
    )
}

// Limit wire bytes even if the stream produces little output. Decoding is
// pull-driven so the decoded ceiling applies before buffering the document.
async fn decode<'a>(
    mut input: impl AsyncBufRead + Unpin + Send + 'a,
    encoding: &str,
) -> Option<Box<dyn AsyncRead + Unpin + Send + 'a>> {
    Some(match encoding {
        "identity" => Box::new(input),
        "gzip" | "x-gzip" => Box::new(GzipDecoder::new(input)),
        "deflate" => Box::new(ZlibDecoder::new(input)),
        "br" => {
            // RFC 7932 WBITS, LSB first. Reject the large-window extension
            // and windows above 22 bits (4 MiB) before allocating the ring.
            let first = *input.fill_buf().await.ok()?.first()?;
            if first & 0x7f == 0x11 || matches!(first & 0xf, 0xd | 0xf) {
                return None;
            }
            Box::new(BrotliDecoder::new(input))
        }
        _ => return None,
    })
}

pub(super) async fn complete(response: Response, limit: usize) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return None;
    }
    let encoding = encoding(response.headers())?;
    let mut body = stream(response).take(limit as u64 + 1);
    let mut bytes = Vec::new();
    decode(&mut body, &encoding)
        .await?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    (body.limit() > 0 && bytes.len() <= limit).then_some(bytes)
}

pub(super) async fn html(response: Response) -> Option<Vec<u8>> {
    let product = pepper_relays::amazon_product(response.url());
    let limit = if product { PRODUCT_LIMIT } else { HTML_LIMIT };
    let encoding = encoding(response.headers())?;
    let wire = if product && encoding != "identity" {
        512 * 1024
    } else {
        limit
    };
    let mut reader = decode(stream(response).take(wire as u64), &encoding)
        .await?
        .take(limit as u64);
    let mut html = Vec::new();
    let mut checked_head = false;
    let mut scanned = 0;
    let mut chunk = [0; 8192];
    loop {
        let n = reader.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        let start = html.len().saturating_sub(6);
        html.extend_from_slice(&chunk[..n]);
        if product {
            // The product image and its alt text can be deep in the body.
            // Scan overlapping blocks even when a server sends tiny chunks.
            if html.len() - scanned < 8192 {
                continue;
            }
            let block = &html[scanned.saturating_sub(8192)..];
            scanned = html.len();
            static LANDING: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r#"id=["']landingImage["'][^>]*>"#).unwrap());
            if LANDING.is_match(block) {
                break;
            }
        } else if !checked_head
            && html[start..]
                .windows(7)
                .any(|w| w.eq_ignore_ascii_case(b"</head>"))
        {
            static ARTWORK: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"(?i)(?:og|twitter):image").unwrap());
            if ARTWORK.is_match(&html) {
                break;
            }
            checked_head = true;
        }
    }
    Some(html)
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_compression::tokio::bufread::{BrotliEncoder, GzipEncoder, ZlibEncoder};
    use reqwest::ResponseBuilderExt;

    fn response(url: &str, codec: &str, bytes: Vec<u8>) -> Response {
        http::Response::builder()
            .url(Url::parse(url).unwrap())
            .header(CONTENT_ENCODING, codec)
            .body(bytes)
            .unwrap()
            .into()
    }

    const PAGE: &str = "https://example.org/story";
    const PRODUCT: &str = "https://www.amazon.com/dp/ASIN123456";

    #[tokio::test]
    async fn compressions_obey_both_budgets() {
        let data = vec![b'p'; HTML_LIMIT + 1024];
        let src = data.as_slice();
        let mut gzip = Vec::new();
        let mut zlib = Vec::new();
        let mut brotli = Vec::new();
        GzipEncoder::new(src).read_to_end(&mut gzip).await.unwrap();
        ZlibEncoder::new(src).read_to_end(&mut zlib).await.unwrap();
        BrotliEncoder::new(src)
            .read_to_end(&mut brotli)
            .await
            .unwrap();
        for (codec, bytes) in [("GZip", gzip), ("deflate", zlib), ("br", brotli)] {
            assert_eq!(
                html(response(PAGE, codec, bytes.clone())).await.unwrap(),
                src[..HTML_LIMIT]
            );
            assert!(
                complete(response(PAGE, codec, bytes.clone()), HTML_LIMIT)
                    .await
                    .is_none()
            );
            assert_eq!(
                complete(response(PAGE, codec, bytes), data.len())
                    .await
                    .unwrap(),
                data
            );
        }
        let bad = [
            ("gzip, br", 0),
            ("gzip", 0),
            ("br", 0x11),
            ("br", 0x0f),
            ("unknown", 0),
        ];
        for (codec, byte) in bad {
            assert!(html(response(PAGE, codec, vec![byte])).await.is_none());
        }
        let mut r = response(PAGE, "identity", vec![0]);
        r.headers_mut()
            .append(CONTENT_ENCODING, "gzip".parse().unwrap());
        assert!(html(r).await.is_none());
    }

    #[tokio::test]
    async fn limits_extra_body_reads_to_product_pages() {
        let mut body = b"<title>Test</title></head><body>".to_vec();
        body.resize(750_000, b' ');
        body.extend_from_slice(br#"<img id="landingImage" alt="Peppers">"#);
        body.resize(PRODUCT_LIMIT + 1, b' ');
        let page = html(response(PAGE, "identity", body.clone()))
            .await
            .unwrap();
        assert_eq!(page.len(), HTML_LIMIT);
        let page = html(response(PRODUCT, "identity", body)).await.unwrap();
        assert!((750_037..780_000).contains(&page.len()));
        let image = "https://m.media-amazon.com/images/I/aa+bb._AC_SY355_.jpg";
        assert!(product_image(&Url::parse(PRODUCT).unwrap(), image).is_some());
        assert!(product_image(&Url::parse(PAGE).unwrap(), image).is_none());
        assert!(
            product_image(
                &Url::parse(PRODUCT).unwrap(),
                &format!("{image}?token=secret")
            )
            .is_none()
        );
    }

    #[test]
    fn image_queries_never_inherit_document_permissions() {
        let page = Url::parse(PAGE).unwrap();
        let image = |raw| super::super::image_url(&page, raw);
        assert_eq!(
            image("/a.jpg?202612281930").unwrap().as_str(),
            "https://example.org/a.jpg"
        );
        assert_eq!(
            image("https://cdn.example.org/image.jpg?utm_source=example.org&resize=440%2C230")
                .unwrap()
                .as_str(),
            "https://cdn.example.org/image.jpg?resize=440%2C230"
        );
        let wiki = Url::parse("https://es.wikipedia.org/wiki/Espa%C3%B1a").unwrap();
        let flag = "https://thumb.wikimedia.org/wikipedia/commons/thumb/2/24/Flag_of_the_Kingdom_of_Spain.svg/1280px-Flag_of_the_Kingdom_of_Spain.svg.png?utm_source=es.wikipedia.org&utm_campaign=index&utm_content=thumbnail";
        assert!(thumbnail_url(&wiki, flag).unwrap().query().is_none());
        assert!(thumbnail_url(&page, flag).is_none());
        for raw in [
            "https://cdn.example.org/image.jpg?width=640&token=secret",
            "/photo.jpg?resize=4097x360",
            "/photo.jpg?w=123&w=456",
            "/photo.jpg?width=300&sig=xxx",
            "/photo.jpg?resize=300%2C240%26foo",
            "https://user@example.org/a.jpg?height=20",
            "/invite/a.jpg?utm_source=example.org",
            "https://127.0.0.1/a.jpg?resize=40x20",
            "/script?width=100",
        ] {
            assert!(image(raw).is_none(), "{raw}");
        }
        let social =
            Url::parse("https://www.reddit.com/r/example/comments/abc123/example").unwrap();
        assert!(thumbnail_url(&social, "https://i.redd.it/image.jpg?width=20").is_none());
    }

    #[test]
    fn image_alias_preserves_exact_target() {
        let url = Url::parse("https://images.immediate.co.uk/story.jpg?resize=440%2C230").unwrap();
        let mut headers = HeaderMap::new();
        let target = "https://images.production.immediate.co.uk/story.jpg?resize=440%2C230";
        headers.insert(LOCATION, target.parse().unwrap());
        assert_eq!(image_alias(&url, 307, &headers).unwrap().as_str(), target);
        for bad in [
            "https://images.production.immediate.co.uk/story.jpg?token=foo",
            "https://images.production.immediate.co.uk/fake.jpg?resize=440%2C230",
            "https://images.production.immediate.co.uk.example.org/story.jpg?resize=440%2C230",
        ] {
            headers.insert(LOCATION, bad.parse().unwrap());
            assert!(image_alias(&url, 307, &headers).is_none());
        }
    }

    #[test]
    fn redirects_are_revalidated_and_cannot_recruit_new_sites() {
        let follow = |source: &str, target: &str, hop| {
            let mut headers = HeaderMap::new();
            headers.insert(LOCATION, target.parse().unwrap());
            redirect(&Url::parse(source).unwrap(), 302, &headers, hop)
        };
        let short = "https://bit.ly/abc12";
        assert_eq!(follow(short, PAGE, 1).unwrap().as_str(), PAGE);
        assert_eq!(
            follow(PAGE, "/post?id=12&utm_source=foo", 2)
                .unwrap()
                .as_str(),
            "https://example.org/post?id=12"
        );
        assert!(follow(PAGE, PRODUCT, 1).is_none());
        assert!(follow(short, PAGE, 2).is_none());
        assert!(follow(PAGE, "/post", 4).is_none());
        assert!(follow("https://a.co/d/abc123", PRODUCT, 1).is_some());
        assert!(follow("https://a.co/d/abc123", PAGE, 1).is_none());
        for target in [
            "http://example.org/story",
            "//example.org/story",
            "https://example.org:443/story",
            "https://a@www.example.org/story",
            "https://internal.local/a",
            "https://127.0.0.1/a",
            "https://example.org/invite/link",
            "https://example.org/a/../story",
            "https://example.org/a#secret",
            "https://example.org/a?token=secret",
        ] {
            assert!(follow(short, target, 1).is_none(), "{target}");
        }
    }
}
