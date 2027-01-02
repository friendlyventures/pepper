//! Link metadata is fetched directly by the sending device. No endpoint, session
//! credentials or relay are involved. Ordinary link clicks bypass this module.
use base64::{Engine, engine::general_purpose::STANDARD};
use html5gum::{DefaultEmitter, Token, Tokenizer};
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder,
};
use regex::Regex;
use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::{ACCEPT, CONTENT_TYPE, LOCATION},
};
use std::{
    ffi::{CStr, CString, c_char},
    io::Cursor,
    net::IpAddr,
    panic::catch_unwind,
    ptr,
    sync::LazyLock,
    time::Duration,
};
use tokio::{net::lookup_host, sync::Semaphore, time::timeout};

mod maps;
mod social;

const HEAD_LIMIT: usize = 128 * 1024;
const IMAGE_LIMIT: usize = 2 * 1024 * 1024;
const THUMBNAIL_LIMIT: usize = 12 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(3);

// Only simple, credential-free HTTPS links. Reject unrecognized queries, fragments, ports,
// token-like paths and escapes before URL parsing can normalize them away.
fn eligible(raw: &str) -> Option<Url> {
    static PUBLIC_PAGE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\Ahttps://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?:/[a-z0-9._~/-]*)?\z").unwrap()
    });
    static SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)(?:^|[./_-])(?:invite|invitation|join|pair|pairing|contact|auth|oauth|login|",
            r"signup|password|reset|verify|magic|token|session|unsubscribe|logout|confirm|",
            r"activate|secret)(?:[./_-]|$)|[a-z0-9_]{24,}|[a-f0-9-]{32,}|(?:^|/)\.{1,2}(?:/|$)"
        ))
        .unwrap()
    });
    if raw.len() > 2048 || !raw.is_ascii() {
        return None;
    }
    let path = match raw.split_once('?') {
        Some((path, query)) if pepper_relays::valid_preview_query(query) => path,
        Some(_) => return None,
        None => raw,
    };
    if !PUBLIC_PAGE.is_match(path) || SENSITIVE.is_match(path) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let domain = url.domain()?;
    let private = [
        ".local",
        ".localhost",
        ".internal",
        ".ts.net",
        ".arpa",
        ".onion",
        ".test",
        ".invalid",
        ".example",
        ".lan",
        ".home",
    ];
    (domain.len() <= 253 && !private.iter().any(|s| domain.ends_with(s))).then_some(url)
}

fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !v4.is_private()
                && !v4.is_link_local()
                && !v4.is_documentation()
                && !matches!(
                    v4.octets(),
                    [0 | 127 | 224.., ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18..=19, ..]
                )
        }
        // Only global unicast, excluding special-purpose, documentation and
        // tunnel prefixes. This also excludes mapped IPv4, NAT64 and link-local.
        IpAddr::V6(v6) => {
            let [first, second, ..] = v6.segments();
            (0x2000..=0x3fff).contains(&first)
                && !matches!(
                    (first, second),
                    (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff)
                )
        }
    }
}

// Filter the resolver's actual socket addresses, not a preflight lookup. A
// second DNS answer can never rebind a validated name to a private address.
struct PublicDns;
impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses = lookup_host((name.as_str().to_owned(), 443)).await?;
            Ok(Box::new(addresses.filter(|addr| public_address(addr.ip()))) as Addrs)
        })
    }
}

fn preview_client() -> Option<Client> {
    // Explicit trust roots and provider keep this independent from Iroh's
    // initialization and avoid platform-specific certificate APIs on Android.
    let tls = rustls::ClientConfig::builder_with_provider(iroh::tls::default_provider())
        .with_safe_default_protocol_versions()
        .ok()?
        .with_root_certificates(rustls::RootCertStore::from_iter(
            webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
        ))
        .with_no_client_auth();
    Client::builder()
        .tls_backend_preconfigured(tls)
        .user_agent("Pepper/1.0 (link preview)")
        .dns_resolver(PublicDns)
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .ok()
}

async fn request(client: &Client, url: &Url, accept: &'static str) -> Option<reqwest::Response> {
    client
        .get(url.clone())
        .header(ACCEPT, accept)
        .send()
        .await
        .ok()
}

async fn fetch(client: &Client, url: &Url, accept: &'static str) -> Option<reqwest::Response> {
    accepted(request(client, url, accept).await?, accept)
}

// Only a permanent redirect on this exact public document or artwork can
// add/remove www. Never infer equivalence from the two hostnames alone.
fn www_alias(from: &Url, status: u16, headers: &reqwest::header::HeaderMap) -> Option<Url> {
    if !matches!(status, 301 | 308) || from.query().is_some() {
        return None;
    }
    let mut locations = headers.get_all(LOCATION).iter();
    let to = eligible(locations.next()?.to_str().ok()?)?;
    if locations.next().is_some() || to.query().is_some() || to.path() != from.path() {
        return None;
    }
    let (a, b) = (from.domain()?, to.domain()?);
    (a.strip_prefix("www.") == Some(b) || b.strip_prefix("www.") == Some(a)).then_some(to)
}

async fn fetch_with_www(
    client: &Client,
    url: &Url,
    accept: &'static str,
) -> Option<reqwest::Response> {
    let response = request(client, url, accept).await?;
    if response.status().is_redirection() {
        let target = www_alias(url, response.status().as_u16(), response.headers())?;
        // Use the same filtered DNS resolver and original timeout. The
        // second request must return 200. No general redirect handling.
        return fetch(client, &target, accept).await;
    }
    accepted(response, accept)
}

fn accepted(response: reqwest::Response, accept: &str) -> Option<reqwest::Response> {
    let mime = response
        .headers()
        .get(CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?;
    (response.status() == 200
        && accept
            .split(", ")
            .any(|kind| mime.trim().eq_ignore_ascii_case(kind)))
    .then_some(response)
}

async fn page_head(client: &Client, url: &Url) -> Option<Vec<u8>> {
    read_head(fetch(client, url, "text/html").await?).await
}

async fn read_head(mut response: reqwest::Response) -> Option<Vec<u8>> {
    let mut head = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        let start = head.len().saturating_sub(6);
        head.extend_from_slice(&chunk[..chunk.len().min(HEAD_LIMIT - head.len())]);
        if head.len() == HEAD_LIMIT
            || head[start..]
                .windows(7)
                .any(|w| w.eq_ignore_ascii_case(b"</head>"))
        {
            break;
        }
    }
    Some(head)
}

// GitHub's generated repository artwork has a 64-hex cache key. Never
// permit that opaque segment for arbitrary pages, images or click targets.
fn github_repository(page: &Url) -> Option<&str> {
    if page.domain()? != "github.com" || page.query().is_some() {
        return None;
    }
    let path = page.path().strip_prefix('/')?;
    let repo = path.strip_suffix('/').unwrap_or(path);
    let (owner, name) = repo.split_once('/')?;
    (!owner.is_empty() && !name.is_empty() && !name.contains('/')).then_some(repo)
}

// Metadata is untrusted. Check the original spelling before resolving relative
// paths, then apply the same URL and DNS policy as the document itself.
fn image_url(page: &Url, raw: &str) -> Option<Url> {
    let raw = raw.trim();
    if let Some(path) = raw.strip_prefix("https://opengraph.githubassets.com/") {
        let (digest, repo) = path.split_once('/')?;
        if digest.len() != 64
            || !digest.bytes().all(|b| b.is_ascii_hexdigit())
            || !repo.eq_ignore_ascii_case(github_repository(page)?)
        {
            return None;
        }
        return Url::parse(raw).ok();
    }
    if raw.contains(':') {
        return eligible(raw);
    }
    if let Some(host_path) = raw.strip_prefix("//") {
        return eligible(&format!("https://{host_path}"));
    }
    if raw.is_empty()
        || raw.starts_with('?')
        || raw.contains(['\\', '%'])
        || !raw.bytes().all(|b| b.is_ascii_graphic())
        || raw.split('/').any(|s| s == "." || s == "..")
    {
        return None;
    }
    eligible(page.join(raw).ok()?.as_str())
}

async fn bounded_bytes(mut response: reqwest::Response, limit: usize) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > limit - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

async fn image_bytes(client: &Client, url: &Url) -> Option<Vec<u8>> {
    let response = fetch_with_www(client, url, "image/jpeg, image/png, image/webp").await?;
    bounded_bytes(response, IMAGE_LIMIT).await
}

// A small encoded source can still expand to an enormous raster. Check both
// axes and the decoded allocation before reading pixels on the calling thread.
fn thumbnail(bytes: &[u8]) -> Option<serde_json::Value> {
    let format = image::guess_format(bytes).ok()?;
    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP
    ) {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(24 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if width.min(height) < 16
        || width * height > 4_000_000
        || decoder.total_bytes() > 16 * 1024 * 1024
    {
        return None;
    }
    let orientation = decoder.orientation().ok()?;
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    for (side, quality) in [(640, 80), (400, 72), (256, 65), (160, 58)] {
        if image.width().max(image.height()) > side {
            image = image.thumbnail(side, side);
        }
        // Composite transparent product shots onto white before dropping
        // alpha. Encode only the pixels, never source EXIF or profiles.
        let mut rgb = image::RgbImage::new(image.width(), image.height());
        for (pixel, rgba) in rgb.pixels_mut().zip(image.to_rgba8().pixels()) {
            let a = u16::from(rgba[3]);
            for c in 0..3 {
                pixel[c] = ((u16::from(rgba[c]) * a + 255 * (255 - a) + 127) / 255) as u8;
            }
        }
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, quality)
            .encode_image(&rgb)
            .ok()?;
        if jpeg.len() <= THUMBNAIL_LIMIT {
            return Some(serde_json::json!({
                "jpeg": STANDARD.encode(jpeg), "width": rgb.width(), "height": rgb.height(),
            }));
        }
    }
    None
}

fn plain(bytes: &[u8], limit: usize) -> Option<String> {
    static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\s]+").unwrap());
    if bytes.len() > 4096 {
        return None;
    }
    let text = SPACE.replace_all(str::from_utf8(bytes).ok()?, " ");
    let text = text.trim();
    (!text.is_empty()).then(|| text.chars().take(limit).collect())
}

// Tokenize a bounded prefix without building a DOM or executing scripts.
// Pick the first eligible image in each format, then fetch at most one.
fn metadata(url: &Url, bytes: &[u8]) -> Option<(serde_json::Value, Option<Url>)> {
    let mut emitter = DefaultEmitter::default();
    emitter.naively_switch_states(true);
    let mut title = Vec::new();
    let mut in_title = false;
    let mut og_title = None;
    let mut twitter_title = None;
    let mut og_image = None;
    let mut twitter_image = None;
    let mut og_description = None;
    let mut twitter_description = None;
    let mut description = None;
    for token in Tokenizer::new_with_emitter(bytes, emitter).flatten() {
        match token {
            Token::EndTag(tag) if tag.name == b"head" => break,
            Token::StartTag(tag) if tag.name == b"body" => break,
            Token::StartTag(tag) if tag.name == b"title" && title.is_empty() => in_title = true,
            Token::EndTag(tag) if tag.name == b"title" => in_title = false,
            Token::String(text) if in_title => title.extend_from_slice(&text),
            Token::StartTag(tag) if tag.name == b"meta" => {
                let attr = |key: &[u8]| tag.attributes.get(key).map(|a| a.as_slice());
                let Some(key) = attr(b"property").or_else(|| attr(b"name")) else {
                    continue;
                };
                let Some(content) = attr(b"content") else {
                    continue;
                };
                if key.eq_ignore_ascii_case(b"og:title") && og_title.is_none() {
                    og_title = plain(content, 160);
                } else if key.eq_ignore_ascii_case(b"twitter:title") && twitter_title.is_none() {
                    twitter_title = plain(content, 160);
                } else if content.len() <= 2048
                    && og_image.is_none()
                    && (key.eq_ignore_ascii_case(b"og:image")
                        || key.eq_ignore_ascii_case(b"og:image:url")
                        || key.eq_ignore_ascii_case(b"og:image:secure_url"))
                {
                    og_image = str::from_utf8(content)
                        .ok()
                        .and_then(|raw| image_url(url, raw));
                } else if content.len() <= 2048
                    && twitter_image.is_none()
                    && (key.eq_ignore_ascii_case(b"twitter:image")
                        || key.eq_ignore_ascii_case(b"twitter:image:src"))
                {
                    twitter_image = str::from_utf8(content)
                        .ok()
                        .and_then(|raw| image_url(url, raw));
                } else if key.eq_ignore_ascii_case(b"og:description") && og_description.is_none() {
                    og_description = plain(content, 280);
                } else if key.eq_ignore_ascii_case(b"twitter:description")
                    && twitter_description.is_none()
                {
                    twitter_description = plain(content, 280);
                } else if key.eq_ignore_ascii_case(b"description") && description.is_none() {
                    description = plain(content, 280);
                }
            }
            _ => {}
        }
    }
    let title = og_title.or(twitter_title).or_else(|| plain(&title, 160))?;
    let title = title
        .strip_prefix("GitHub - ")
        .filter(|suffix| !suffix.is_empty() && github_repository(url).is_some())
        .unwrap_or(&title);
    let mut page = serde_json::json!({ "title": title });
    if let Some(description) = og_description.or(twitter_description).or(description) {
        page["description"] = description.into();
    }
    Some((page, og_image.or(twitter_image)))
}

// Social and map parameters are only meaningful for pages. Image URLs must
// still pass the original, stricter policy even when supplied by a provider.
enum Page {
    Standard(Url),
    Social(Url),
    Map(Url),
}

fn page_url(raw: &str) -> Option<Page> {
    if let Some(map) = pepper_relays::maps_preview_url(raw) {
        return Some(Page::Map(Url::parse(&map).ok()?));
    }
    match pepper_relays::social_preview_url(raw) {
        Some(clean) => Some(Page::Social(Url::parse(&clean).ok()?)),
        None => eligible(raw).map(Page::Standard),
    }
}

async fn lookup(client: &Client, page: &Page) -> Option<(serde_json::Value, Option<Url>)> {
    match page {
        Page::Social(url) => social::lookup(client, url).await,
        Page::Map(url) => Some((maps::lookup(client, url).await?, None)),
        Page::Standard(url) => {
            if let Some(sub) = social::reddit_share(url) {
                let response = request(client, url, "text/html").await?;
                let post =
                    social::reddit_post(sub, response.status().as_u16(), response.headers())?;
                return social::lookup(client, &post).await;
            }
            let response = fetch_with_www(client, url, "text/html").await?;
            let base = response.url().clone();
            metadata(&base, &read_head(response).await?)
        }
    }
}

fn preview(url: Page) -> Option<CString> {
    let _permit = SLOTS.try_acquire().ok()?;
    let runtime = super::RUNTIME.as_ref().ok()?;
    let client = preview_client()?;
    let (mut page, candidate) = runtime.block_on(async {
        timeout(Duration::from_secs(5), lookup(&client, &url))
            .await
            .ok()?
    })?;
    if let Some(image) = candidate
        && let Some(data) = runtime.block_on(async {
            timeout(Duration::from_secs(3), image_bytes(&client, &image))
                .await
                .ok()?
        })
        && let Some(thumb) = thumbnail(&data)
    {
        page["image"] = thumb;
    }
    CString::new(page.to_string()).ok()
}

pub fn link_preview(raw: &str) -> Option<CString> {
    preview(page_url(raw)?)
}

/// # Safety
/// The pointer must be null or reference a valid C string for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_link_eligible(url: *const c_char) -> bool {
    !url.is_null()
        && catch_unwind(|| {
            unsafe { CStr::from_ptr(url) }
                .to_str()
                .ok()
                .and_then(page_url)
                .is_some()
        })
        .unwrap_or(false)
}

/// Returns metadata JSON or null. Free each non-null result with pepper_iroh_free.
///
/// # Safety
/// The pointer must be null or reference a valid C string for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_link_preview(url: *const c_char) -> *mut c_char {
    if url.is_null() {
        return ptr::null_mut();
    }
    catch_unwind(|| {
        let raw = unsafe { CStr::from_ptr(url) }.to_str().ok()?;
        link_preview(raw)
    })
    .ok()
    .flatten()
    .map_or(ptr::null_mut(), CString::into_raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_unsafe_preview_targets() {
        for raw in [
            "http://example.com/",
            "https://192.168.0.1/",
            "https://[::1]/",
            "https://localhost/",
            "https://node.devices.ts.net/",
            "https://example.com:8443/",
            "https://user@example.com/",
            "https://example.com/?token=test",
            "https://example.com/a#secret",
            "https://example.com/%2F",
            "https://example.com/../page",
            "https://example.com/invite/1234",
            "https://example.com/123456789abcdef123456789",
            "https://peppermessenger.com/contact#link=example",
            "https://peppermessenger.com/connect#node=example",
            "https://peppermessenger.com/invite#node=example&invite=token",
            "https://peppermessenger.com/pair#link=example",
            "https://peppermessenger.com/bot#payload.signature",
        ] {
            assert!(eligible(raw).is_none(), "{raw}");
        }
        assert!(eligible("https://peppermessenger.com/download").is_some());
        for raw in [
            "127.0.0.1",
            "0.0.0.0",
            "10.0.0.1",
            "100.64.0.1",
            "169.254.169.254",
            "172.31.1.2",
            "192.168.0.1",
            "224.1.1.1",
            "198.19.0.1",
            "::1",
            "::ffff:10.0.0.1",
            "fc00::1",
            "2001:db8::1",
            "2002:7f00:1::",
            "fe80::1",
        ] {
            assert!(!public_address(raw.parse().unwrap()), "{raw}");
        }
        assert!(public_address("2606:4700:4700::1111".parse().unwrap()));
        assert!(public_address("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn permits_only_unambiguous_permanent_www_redirects() {
        let redirect = |from: &str, status, locations: &[&str]| {
            let mut headers = reqwest::header::HeaderMap::new();
            for value in locations {
                headers.append(LOCATION, value.parse().unwrap());
            }
            www_alias(&eligible(from).unwrap(), status, &headers)
        };
        let from = "https://example.com/image.png";
        let to = "https://www.example.com/image.png";
        assert_eq!(redirect(from, 308, &[to]), eligible(to));
        assert_eq!(redirect(to, 301, &[from]), eligible(from));
        assert!(redirect(from, 302, &[to]).is_none());
        assert!(redirect(from, 308, &[to, to]).is_none());
        assert!(redirect(from, 308, &[]).is_none());
        assert!(redirect("https://example.com/image.png?s=", 308, &[to]).is_none());
        for target in [
            from,
            "http://www.example.com/image.png",
            "https://www.example.com:443/image.png",
            "https://user@www.example.com/image.png",
            "https://www.example.com/image.png#secret",
            "https://www.example.com/image.png?s=",
            "https://www.example.com/new.png",
            "https://www.example.com/test/../image.png",
            "https://www.example.com.mirror.org/image.png",
            "https://cdn.example.com/image.png",
            "https://127.0.0.1/image.png",
        ] {
            assert!(redirect(from, 308, &[target]).is_none(), "{target}");
        }
    }

    #[test]
    fn reads_only_head_metadata() {
        let page = eligible("https://example.com").unwrap();
        let html = r#"<title>Fallback</title>
            <meta name=description content="Page">
            <meta content="Cats &amp; Dogs 🐱" property="og:title">
            <meta property="og:description" content=" One   line ">
            <script>document.write('<meta property="og:title" content="Fake">')</script>
            <body><meta property="og:title" content="Wrong">"#;
        assert_eq!(
            metadata(&page, html.as_bytes()).unwrap().0,
            serde_json::json!({
                "title": "Cats & Dogs 🐱", "description": "One line"
            })
        );
        assert_eq!(
            metadata(&page, b"<TITLE>A &amp; B</TITLE>").unwrap().0,
            serde_json::json!({"title":"A & B"})
        );
        assert!(metadata(&page, b"<body><title>Wrong</title>").is_none());
    }

    #[test]
    fn reads_social_descriptions_in_preference_order() {
        let page = eligible("https://example.com").unwrap();
        let html = br#"<meta name="description" content="Page">
            <meta name="twitter:title" content="Article">
            <meta name="twitter:description" content=" One &amp;   two ">"#;
        assert_eq!(
            metadata(&page, html).unwrap().0,
            serde_json::json!({"title":"Article", "description":"One & two"})
        );

        let html = br#"<title>Page</title>
            <meta property="og:description" content="First">
            <meta property="og:description" content="Second">
            <meta name="twitter:description" content="Fallback">"#;
        assert_eq!(metadata(&page, html).unwrap().0["description"], "First");
    }

    #[test]
    fn reads_first_eligible_open_graph_image() {
        let html = br#"<title>Page</title>
            <meta property="og:image" content="http://example.com/a.jpg">
            <meta property="og:image:secure_url" content="https://example.com/a.jpg">
            <meta property="og:image" content="https://example.com/b.jpg">"#;
        let page = eligible("https://example.com").unwrap();
        let image = metadata(&page, html).unwrap().1.unwrap();
        assert_eq!(image.as_str(), "https://example.com/a.jpg");
    }

    #[test]
    fn github_artwork_is_bound_to_the_repository() {
        let page = eligible("https://github.com/Example/Repo-1/").unwrap();
        let cdn = "https://opengraph.githubassets.com";
        let digest = "ab".repeat(32);
        let image = format!("{cdn}/{digest}/example/repo-1");
        let head = format!(
            r#"<meta property="og:title" content="GitHub - example/repo-1: A project">
               <meta property="og:image" content="{image}">"#
        );
        let (card, art) = metadata(&page, head.as_bytes()).unwrap();
        assert_eq!(art.unwrap().as_str(), image);
        assert_eq!(card["title"], "example/repo-1: A project");
        // This path is still ineligible as a generic link or unrelated artwork.
        assert!(eligible(&image).is_none());
        for origin in [
            "https://example.com/Example/Repo-1",
            "https://github.com.example.org/Example/Repo-1",
            "https://github.com/Example/Repo-1/issues",
            "https://github.com/Example/Repo-1?s=",
        ] {
            assert!(image_url(&eligible(origin).unwrap(), &image).is_none());
        }
        for raw in [
            format!("{cdn}/{digest}/other/repo-1"),
            format!("{cdn}/{digest}/example/other"),
            format!("{cdn}/{digest}/example/../example/repo-1"),
            format!("{cdn}/{digest}a/example/repo-1"),
            format!("{cdn}/{}z/example/repo-1", &digest[..63]),
            format!("{cdn}:443/{digest}/example/repo-1"),
            format!("{cdn}.example.com/{digest}/example/repo-1"),
            format!("{image}?s="),
            format!("{image}#private"),
        ] {
            assert!(image_url(&page, &raw).is_none(), "{raw}");
        }
    }

    #[test]
    fn product_link_preserves_query_and_rechecks_image_target() {
        let raw = "https://www.totalwine.com/wine/red-wine/cabernet-sauvignon/girard-artistry-red-napa-valley/p/95060750?s=&igrules=true";
        let page = eligible(raw).unwrap();
        assert_eq!(page.as_str(), raw);
        let (card, image) = metadata(
            &page,
            br#"
            <meta name="twitter:title" content="Fallback">
            <meta property="og:title" content="Artistry">
            <meta name="twitter:image" content="small.jpg">
            <meta property="og:image" content="/images/product.png">
            <body><meta property="og:image" content="/other.png">"#,
        )
        .unwrap();
        assert_eq!(card, serde_json::json!({"title":"Artistry"}));
        assert_eq!(
            image.unwrap().as_str(),
            "https://www.totalwine.com/images/product.png"
        );
        for target in [
            "http://example.com/cover",
            "//localhost/cover",
            "//example.com:443/cover",
            "https://user@example.com/cover",
            "https://192.168.1.1/cover",
            "//example.com/invite/1234",
            "/token/abc",
            "/image?token=123",
            "/image?s=&igrules=true&password=true",
            "/a/%2e%2e/image",
            "image#fragment",
        ] {
            assert!(image_url(&page, target).is_none(), "{target}");
        }
    }

    #[test]
    fn thumbnail_is_bounded_opaque_jpeg_with_actual_dimensions() {
        let mut source = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(200, 800)
            .write_to(&mut source, ImageFormat::Png)
            .unwrap();
        let result = thumbnail(source.get_ref()).unwrap();
        let jpeg = STANDARD.decode(result["jpeg"].as_str().unwrap()).unwrap();
        assert!(jpeg.len() <= THUMBNAIL_LIMIT);
        let decoded = image::load_from_memory_with_format(&jpeg, ImageFormat::Jpeg)
            .unwrap()
            .to_rgb8();
        assert_eq!(decoded.dimensions(), (160, 640));
        assert_eq!(result["width"], decoded.width());
        assert_eq!(result["height"], decoded.height());
        assert!(decoded.get_pixel(0, 0).0.iter().all(|&v| v > 250));
        assert!(thumbnail(b"<!doctype html>").is_none());
        let mut wide = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(5000, 20)
            .write_to(&mut wide, ImageFormat::Png)
            .unwrap();
        assert!(thumbnail(wide.get_ref()).is_none());
    }

    #[test]
    #[ignore = "requires public network access"]
    fn public_preview_without_messaging() {
        let url = c"https://peppermessenger.com/download";
        unsafe {
            assert!(pepper_link_eligible(url.as_ptr()));
            let raw = pepper_link_preview(url.as_ptr());
            assert!(!raw.is_null());
            let page: serde_json::Value =
                serde_json::from_slice(CStr::from_ptr(raw).to_bytes()).unwrap();
            crate::pepper_iroh_free(raw);
            assert_eq!(page["title"], "Pepper · Downloads");
        }
    }
}
