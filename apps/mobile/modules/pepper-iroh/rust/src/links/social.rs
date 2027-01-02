//! Only the sender fetches a card, with the same size, time and address
//! restrictions as an ordinary page. Never follow discovered oEmbed links.
use super::{HEAD_LIMIT, bounded_bytes, fetch, image_url, metadata, page_head, plain};
use html5gum::{DefaultEmitter, Token, Tokenizer};
use reqwest::{
    Client, Url,
    header::{HeaderMap, LOCATION},
};
use serde_json::{Value, json};

type Card = (Value, Option<Url>);

// Reddit's Share menu produces a short path that oEmbed rejects. Only
// recognize links already admitted by the ordinary page policy.
pub(super) fn reddit_share(url: &Url) -> Option<&str> {
    if !matches!(url.domain()?, "www.reddit.com" | "reddit.com") || url.query().is_some() {
        return None;
    }
    let path = url.path().strip_prefix("/r/")?;
    let (sub, code) = path.strip_suffix('/').unwrap_or(path).split_once("/s/")?;
    ((1..=21).contains(&sub.len())
        && sub.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && code.len() == 10
        && code.bytes().all(|b| b.is_ascii_alphanumeric()))
    .then_some(sub)
}

// Treat Location as data. Never visit it. Discard tracking fields and
// require a public post in the same community before using fixed oEmbed.
pub(super) fn reddit_post(sub: &str, status: u16, headers: &HeaderMap) -> Option<Url> {
    if !matches!(status, 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    let mut locations = headers.get_all(LOCATION).iter();
    let raw = locations.next()?.to_str().ok()?;
    if locations.next().is_some()
        || raw.len() > 2048
        || !raw.bytes().all(|b| b.is_ascii_graphic())
        || raw.contains(['#', '\\', ','])
    {
        return None;
    }
    let page = raw.split('?').next()?;
    let (community, _) = page
        .strip_prefix("https://www.reddit.com/r/")?
        .split_once("/comments/")?;
    if !community.eq_ignore_ascii_case(sub) {
        return None;
    }
    Url::parse(&pepper_relays::social_preview_url(page)?).ok()
}

// The input is a canonical public post from pepper_relays::social_preview_url.
// Use one metadata request. A missing, restricted or unusable post stays a link.
pub(super) async fn lookup(client: &Client, post: &Url) -> Option<Card> {
    let card = match post.domain()? {
        // Instagram's oEmbed requires credentials. TikTok's embed can return
        // only an iframe. Read public page metadata without loading either.
        "www.instagram.com" | "www.tiktok.com" => metadata(post, &page_head(client, post).await?)?,
        _ => {
            let endpoint = endpoint(post)?;
            let response = fetch(client, &endpoint, "application/json").await?;
            let bytes = bounded_bytes(response, HEAD_LIMIT).await?;
            oembed(post, &serde_json::from_slice(&bytes).ok()?)?
        }
    };
    filter(post, card)
}

// Fixed, first-party endpoints from https://docs.x.com/x-for-websites/oembed-api
// and https://oembed.com/providers.json. No forwarded sharing parameters.
fn endpoint(post: &Url) -> Option<Url> {
    let mut endpoint = Url::parse(match post.domain()? {
        "x.com" => "https://publish.x.com/oembed?omit_script=true",
        "www.reddit.com" | "redd.it" => "https://www.reddit.com/oembed",
        "www.youtube.com" => "https://www.youtube.com/oembed?format=json",
        _ => return None,
    })
    .ok()?;
    endpoint.query_pairs_mut().append_pair("url", post.as_str());
    Some(endpoint)
}

fn oembed(post: &Url, data: &Value) -> Option<Card> {
    if !data["error"].is_null() || !data["errors"].is_null() {
        return None;
    }
    if post.domain()? == "x.com" {
        return x_post(post, data).map(|card| (card, None));
    }
    let provider = match post.domain()? {
        "www.reddit.com" | "redd.it" => "Reddit",
        "www.youtube.com" => "YouTube",
        _ => return None,
    };
    if !data["provider_name"]
        .as_str()?
        .eq_ignore_ascii_case(provider)
    {
        return None;
    }
    let title = plain(data["title"].as_str()?.as_bytes(), 160)?;
    let mut card = json!({"title": title});
    if let Some(author) = data["author_name"]
        .as_str()
        .and_then(|s| plain(s.as_bytes(), 160))
    {
        card["description"] = author.into();
    }
    let image = data["thumbnail_url"]
        .as_str()
        .and_then(|s| image_url(post, s));
    Some((card, image))
}

fn filter(post: &Url, (card, image): Card) -> Option<Card> {
    let title = card["title"].as_str()?.to_lowercase();
    if matches!(
        title.as_str(),
        "instagram"
            | "tiktok"
            | "reddit"
            | "youtube"
            | "tiktok - make your day"
            | "reddit - the heart of the internet"
            | "page not found"
            | "[deleted]"
            | "[removed]"
    ) || (matches!(post.domain()?, "www.instagram.com" | "www.tiktok.com")
        && [
            "log in",
            "login",
            "sign in",
            "page not found •",
            "content unavailable",
            "this page isn't available",
            "this account is private",
            "this video is private",
            "this video isn't available",
            "video currently unavailable",
            "access denied",
            "you've been blocked",
        ]
        .iter()
        .any(|prefix| title.starts_with(prefix)))
    {
        return None;
    }
    // Do not let a provider enlist arbitrary third parties to load a thumbnail.
    // The normal image policy has already rejected credentialed and signed URLs.
    let domains: &[&str] = match post.domain()? {
        "www.instagram.com" => &["cdninstagram.com", "fbcdn.net"],
        "www.tiktok.com" => &["tiktokcdn.com", "tiktokcdn-us.com"],
        "www.reddit.com" | "redd.it" => &["redd.it", "redditmedia.com", "redditstatic.com"],
        "www.youtube.com" => &["ytimg.com"],
        _ => &[],
    };
    let image = image.filter(|url| {
        url.domain().is_some_and(|host| {
            domains
                .iter()
                .any(|&d| host == d || host.strip_suffix(d).is_some_and(|s| s.ends_with('.')))
        })
    });
    Some((card, image))
}

fn x_post(post: &Url, data: &Value) -> Option<Value> {
    let path = post.path();
    let (profile, _) = path.split_once("/status/")?;
    // X may return legacy Twitter URLs. Both the author and the status
    // must match the requested post, independent of display name casing.
    let matches = |url: &str, expected: &str| {
        ["https://x.com", "https://twitter.com"].iter().any(|host| {
            url.strip_prefix(host)
                .is_some_and(|p| p.eq_ignore_ascii_case(expected))
        })
    };
    if data["type"] != "rich"
        || !matches(data["url"].as_str()?, path)
        || !matches(data["author_url"].as_str()?, profile)
    {
        return None;
    }
    let author = plain(data["author_name"].as_str()?.as_bytes(), 100)?;
    let handle = profile.strip_prefix('/')?;
    let description = post_text(data["html"].as_str()?)?;
    Some(json!({"title":format!("{author} (@{handle})"), "description": description}))
}

// Extract only the post paragraph, excluding the attribution, timestamp,
// link destinations and widget. Fail closed if the markup changes.
fn post_text(html: &str) -> Option<String> {
    let mut emitter = DefaultEmitter::default();
    emitter.naively_switch_states(true);
    let tokens = Tokenizer::new_with_emitter(html.as_bytes(), emitter).flatten();
    let mut quote = false;
    let mut paragraph = false;
    let mut text = Vec::new();
    for token in tokens {
        match token {
            Token::StartTag(tag) if !quote && tag.name == b"blockquote" => {
                let class = tag.attributes.get(b"class".as_slice())?;
                if !class
                    .split(|c| c.is_ascii_whitespace())
                    .any(|s| s == b"twitter-tweet")
                {
                    return None;
                }
                quote = true;
            }
            Token::StartTag(tag) if quote && !paragraph && tag.name == b"p" => paragraph = true,
            Token::StartTag(tag) if paragraph && tag.name == b"br" => text.push(b' '),
            Token::StartTag(tag) if paragraph && tag.name == b"a" => {}
            Token::EndTag(tag) if paragraph && tag.name == b"a" => {}
            Token::String(s) if paragraph => text.extend_from_slice(&s),
            Token::String(s) if s.iter().all(u8::is_ascii_whitespace) => {}
            Token::EndTag(tag) if paragraph && tag.name == b"p" => return plain(&text, 280),
            Token::Error(_) => {}
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::{Page, page_url};
    use super::*;

    fn post(raw: &str) -> Url {
        let Some(Page::Social(url)) = page_url(raw) else {
            panic!("Expected a public post")
        };
        url
    }

    #[test]
    fn reddit_shares_lookup_the_public_post_without_forwarding_tracking() {
        let raw = "https://www.reddit.com/r/Example/s/3aBcDE0fGh";
        let Some(Page::Standard(url)) = page_url(raw) else {
            panic!("Expected an eligible share link")
        };
        let sub = reddit_share(&url).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(LOCATION, concat!(
            "https://www.reddit.com/r/example/comments/abc123/pears/",
            "?share_id=tracking&utm_content=1&utm_medium=ios_app&utm_name=ioscss&utm_source=share&utm_term=1"
        ).parse().unwrap());
        let canonical = reddit_post(sub, 301, &headers).unwrap();
        assert_eq!(
            canonical,
            post("https://www.reddit.com/r/example/comments/abc123/pears/")
        );
        let lookup = endpoint(&canonical).unwrap();
        assert_eq!(lookup.domain(), Some("www.reddit.com"));
        assert_eq!(lookup.path(), "/oembed");
        assert_eq!(lookup.query_pairs().count(), 1);
        assert_eq!(lookup.query_pairs().next().unwrap().1, canonical.as_str());
        assert_eq!(url.as_str(), raw);
        assert!(reddit_post(sub, 200, &headers).is_none());
        headers.append(
            LOCATION,
            "https://www.reddit.com/r/example/comments/def456"
                .parse()
                .unwrap(),
        );
        assert!(reddit_post(sub, 301, &headers).is_none());
    }

    #[test]
    fn reddit_shares_cannot_follow_arbitrary_redirects() {
        for raw in [
            "https://www.reddit.com.example.org/r/example/s/3aBcDE0fGh",
            "https://www.reddit.com/r/example/s/3aBcDE0fGh?s=",
            "https://www.reddit.com/r/example/s/3aBcDE0fGh/path",
            "https://www.reddit.com/r/example/s/private",
        ] {
            assert!(reddit_share(&Url::parse(raw).unwrap()).is_none(), "{raw}");
        }
        for raw in [
            "https://reddit.com.example.org/r/example/comments/abc123/",
            "https://www.reddit.com@evil.example/r/example/comments/abc123/",
            "https://www.reddit.com:443/r/example/comments/abc123/",
            "http://www.reddit.com/r/example/comments/abc123/",
            "https://www.reddit.com/r/other/comments/abc123/",
            "https://www.reddit.com/r/example/s/00aAbBcC12",
            "https://www.reddit.com/r/example/comments/abc123/../secret",
            "https://www.reddit.com/r/example/comments/abc123/invite/",
            "https://www.reddit.com/r/example/comments/abc123/#fragment",
            "https://www.reddit.com/r/example/comments/abc123/title/commentid/",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(LOCATION, raw.parse().unwrap());
            assert!(reddit_post("example", 302, &headers).is_none(), "{raw}");
        }
    }

    #[test]
    fn lookup_uses_only_the_public_status_and_extracts_its_text() {
        let raw = "https://twitter.com/Example/status/12345?Ow=tracking&s=12";
        let url = post(raw);
        assert_eq!(
            endpoint(&url).unwrap().as_str(),
            "https://publish.x.com/oembed?omit_script=true&url=https%3A%2F%2Fx.com%2FExample%2Fstatus%2F12345"
        );
        assert!(image_url(&url, raw).is_none());
        assert!(page_url("https://x.com/Example/status/12345?auth=secret").is_none());
        let response = json!({
            "type":"rich", "url":"https://twitter.com/example/status/12345",
            "author_name":"Alice", "author_url":"https://x.com/example",
            "html":r#"<blockquote class="twitter-tweet"><p lang="en">Oats &amp; pears<br><a href="https://example.org/">Recipe</a> 🍐</p>— Alice, yesterday</blockquote><script>alert(1)</script>"#
        });
        let (card, image) = oembed(&url, &response).unwrap();
        assert_eq!(
            card,
            json!({"title":"Alice (@Example)","description":"Oats & pears Recipe 🍐"})
        );
        assert!(image.is_none());
        for (field, value) in [
            ("error", "Post unavailable"),
            ("url", "https://x.com/Example/status/123456"),
            ("author_url", "https://x.com/Other"),
            ("html", "<blockquote><p>Private account</p></blockquote>"),
            (
                "html",
                r#"<blockquote class="twitter-tweet"><p><script>oops</script></p></blockquote>"#,
            ),
        ] {
            let mut wrong = response.clone();
            wrong[field] = value.into();
            assert!(oembed(&url, &wrong).is_none());
        }
    }

    #[test]
    fn video_and_reddit_cards_ignore_embed_code_and_unrelated_images() {
        let video = post("https://youtu.be/Example_123?si=abc");
        assert_eq!(
            endpoint(&video).unwrap().as_str(),
            "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DExample_123"
        );
        let mut response = json!({
            "provider_name":"YouTube","title":"How to slice a pear","author_name":"Alice",
            "html":"<iframe>ignored</iframe>","thumbnail_url":"https://i.ytimg.com/vi/Example_123/hqdefault.jpg"
        });
        let (card, image) = filter(&video, oembed(&video, &response).unwrap()).unwrap();
        assert_eq!(
            card,
            json!({"title":"How to slice a pear","description":"Alice"})
        );
        assert_eq!(image.unwrap().domain(), Some("i.ytimg.com"));
        response["thumbnail_url"] = "https://notytimg.com/photo.jpg".into();
        assert!(
            filter(&video, oembed(&video, &response).unwrap())
                .unwrap()
                .1
                .is_none()
        );

        let reddit = post("https://reddit.com/r/example/comments/abc123/pears/?utm_source=share");
        let lookup = endpoint(&reddit).unwrap();
        assert_eq!(lookup.domain(), Some("www.reddit.com"));
        assert!(!lookup.as_str().contains("utm_source"));
        assert!(oembed(&reddit, &response).is_none());
        response["provider_name"] = "reddit".into();
        assert_eq!(
            oembed(&reddit, &response).unwrap().0["title"],
            "How to slice a pear"
        );
    }

    #[test]
    fn public_html_cards_reject_login_pages_and_tracking_images() {
        for raw in [
            "https://www.instagram.com/reel/Example_123/?igsh=abc",
            "https://www.tiktok.com/@example/video/12345?_r=1",
        ] {
            let page = post(raw);
            assert_eq!(page.query(), None);
            assert!(endpoint(&page).is_none());
            let login = metadata(&page, b"<title>Log in to view</title>").unwrap();
            assert!(filter(&page, login).is_none());
            let html = br#"<meta property="og:title" content="An orchard"><meta property="og:image" content="https://i.cdninstagram.com/img.jpg?token=abc">"#;
            let (card, image) = filter(&page, metadata(&page, html).unwrap()).unwrap();
            assert_eq!(card["title"], "An orchard");
            assert!(image.is_none());
        }
    }
}
