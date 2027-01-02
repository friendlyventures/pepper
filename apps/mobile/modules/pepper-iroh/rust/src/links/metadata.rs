//! Read one card without a DOM or any executable content. The only URL passed
//! back to the caller is a single candidate accepted by the image policy.
use super::{DefaultEmitter, Token, Tokenizer, Url, github_repository, image_url, plain};
use html5gum::StartTag;
use serde_json::{Value, json};

#[derive(Default)]
struct Fields {
    title: Option<String>,
    description: Option<String>,
    image: Option<Url>,
}

fn attr<'a>(tag: &'a StartTag<()>, key: &[u8]) -> Option<&'a str> {
    str::from_utf8(tag.attributes.get(key)?.as_slice()).ok()
}

fn image(page: &Url, raw: &str) -> Option<Url> {
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    image_url(page, raw)
}

impl Fields {
    fn field(&mut self, page: &Url, name: &str, content: &str) {
        match name {
            "title" | "name" | "headline" if self.title.is_none() => {
                self.title = plain(content.as_bytes(), 160);
            }
            "description" if self.description.is_none() => {
                self.description = plain(content.as_bytes(), 280);
            }
            "image" | "image:secure_url" | "image:url" | "image:src" | "thumbnailurl"
                if self.image.is_none() =>
            {
                self.image = image(page, content);
            }
            _ => {}
        }
    }
}

// Do not follow linked contexts or references, or mistake the publisher's
// Organization, BreadcrumbList, etc. for the subject of an article.
fn subject(kind: &Value) -> u8 {
    let rank = |kind: &Value| match kind.as_str().unwrap_or("").rsplit('/').next() {
        Some(
            "Product" | "ProductGroup" | "Article" | "NewsArticle" | "BlogPosting" | "TechArticle"
            | "Recipe" | "VideoObject" | "Event" | "Book" | "Movie",
        ) => 2,
        Some("WebPage" | "ItemPage") => 1,
        _ => 0,
    };
    match kind.as_array() {
        Some(types) => types.iter().map(rank).max().unwrap_or(0),
        None => rank(kind),
    }
}

fn structured(page: &Url, data: &[u8], best: &mut Fields, rank: &mut u8) {
    let Ok(document) = serde_json::from_slice::<Value>(data) else {
        return;
    };
    let roots = document
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(&document));
    for node in roots.iter().flat_map(|root| {
        std::iter::once(root).chain(root.get("mainEntity")).chain(
            root.get("@graph")
                .and_then(Value::as_array)
                .into_iter()
                .flatten(),
        )
    }) {
        let score = subject(&node["@type"]);
        if score <= *rank {
            continue;
        }
        let text = |key: &str, limit| plain(node[key].as_str()?.as_bytes(), limit);
        let title = text("headline", 160).or_else(|| text("name", 160));
        if title.is_none() {
            continue;
        }
        let artwork = |v: &Value| {
            v.as_str()
                .or_else(|| v["url"].as_str())
                .or_else(|| v["contentUrl"].as_str())
                .and_then(|src| image(page, src))
        };
        let candidate = ["image", "primaryImageOfPage", "thumbnailUrl"]
            .iter()
            .filter_map(|key| node.get(*key))
            .find_map(|v| match v.as_array() {
                Some(list) => list.iter().find_map(artwork),
                None => artwork(v),
            });
        *best = Fields {
            title,
            description: text("description", 280),
            image: candidate,
        };
        *rank = score;
    }
}

pub(super) fn metadata(url: &Url, bytes: &[u8]) -> Option<(Value, Option<Url>)> {
    let mut emitter = DefaultEmitter::default();
    emitter.naively_switch_states(true);
    let mut og = Fields::default();
    let mut twitter = Fields::default();
    let mut schema = Fields::default();
    let mut html = Fields::default();
    let mut rank = 0;
    let mut head = true;
    let mut title = Vec::new();
    let mut in_title = false;
    let mut ld = None;
    let amazon = pepper_relays::amazon_product(url);
    let mut product_name = None;
    let mut product_image = None;
    for token in Tokenizer::new_with_emitter(bytes, emitter).flatten() {
        match token {
            Token::EndTag(tag) if tag.name == b"head" => head = false,
            Token::StartTag(tag) if tag.name == b"body" => head = false,
            Token::StartTag(tag) if tag.name == b"title" && head && title.is_empty() => {
                in_title = true
            }
            Token::EndTag(tag) if tag.name == b"title" => in_title = false,
            Token::String(text) if in_title && head => title.extend_from_slice(&text),
            Token::StartTag(tag) if tag.name == b"meta" && head => {
                let Some(key) = attr(&tag, b"property")
                    .or_else(|| attr(&tag, b"name"))
                    .or_else(|| attr(&tag, b"itemprop"))
                else {
                    continue;
                };
                let Some(content) = attr(&tag, b"content") else {
                    continue;
                };
                let key = key.trim().to_ascii_lowercase();
                if let Some(name) = key.strip_prefix("og:") {
                    og.field(url, name, content);
                } else if let Some(name) = key.strip_prefix("twitter:") {
                    twitter.field(url, name, content);
                } else if key == "description" || attr(&tag, b"itemprop").is_some() {
                    html.field(url, &key, content);
                }
            }
            Token::StartTag(tag)
                if tag.name == b"link"
                    && head
                    && html.image.is_none()
                    && attr(&tag, b"rel").is_some_and(|s| s.eq_ignore_ascii_case("image_src")) =>
            {
                html.image = attr(&tag, b"href").and_then(|s| image(url, s));
            }
            Token::StartTag(tag)
                if tag.name == b"script"
                    && rank < 2
                    && attr(&tag, b"type").is_some_and(|s| {
                        s.split(';')
                            .next()
                            .unwrap_or("")
                            .trim()
                            .eq_ignore_ascii_case("application/ld+json")
                    }) =>
            {
                ld = Some(Vec::new());
            }
            Token::String(text) if ld.is_some() => {
                ld = ld
                    .filter(|data| data.len() + text.len() <= 64 * 1024)
                    .map(|mut data| {
                        data.extend_from_slice(&text);
                        data
                    });
            }
            Token::EndTag(tag) if tag.name == b"script" => {
                if let Some(data) = ld.take() {
                    structured(url, &data, &mut schema, &mut rank);
                }
            }
            // Amazon's product pages can have neither Open Graph nor JSON-LD.
            // Only use the primary product, never banners or recommendations.
            Token::StartTag(tag)
                if amazon && tag.name == b"img" && attr(&tag, b"id") == Some("landingImage") =>
            {
                product_image = ["src", "data-old-hires"]
                    .into_iter()
                    .filter_map(|key| attr(&tag, key.as_bytes()))
                    .find_map(|src| super::transport::product_image(url, src));
                // Stop at the primary image. Its alt text is available even
                // when the product heading falls outside the response limit.
                if product_image.is_some() {
                    product_name = attr(&tag, b"alt")
                        .and_then(|alt| alt.split(" | ").next())
                        .and_then(|name| plain(name.as_bytes(), 160));
                    break;
                }
            }
            _ => {}
        }
    }
    let title = product_name
        .or(og.title)
        .or(twitter.title)
        .or(schema.title)
        .or(html.title)
        .or_else(|| plain(&title, 160))?;
    let title = title
        .strip_prefix("GitHub - ")
        .filter(|suffix| !suffix.is_empty() && github_repository(url).is_some())
        .unwrap_or(&title);
    if matches!(
        title.to_ascii_lowercase().as_str(),
        "robot check" | "access denied" | "just a moment..." | "attention required! | cloudflare"
    ) {
        return None;
    }
    let mut page = json!({ "title": title });
    if let Some(description) = og
        .description
        .or(twitter.description)
        .or(schema.description)
        .or(html.description)
    {
        let description = if amazon {
            description
                .strip_prefix("Amazon.com: ")
                .unwrap_or(&description)
                .strip_prefix(title)
                .unwrap_or(&description)
                .trim_start_matches([' ', '|', ':'])
        } else {
            &description
        };
        if !description.is_empty() && description != title {
            page["description"] = description.into();
        }
    }
    Some((
        page,
        og.image
            .or(twitter.image)
            .or(product_image)
            .or(schema.image)
            .or(html.image),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amazon_uses_the_product_not_an_advert_or_recommendation() {
        let html = br#"<head><title>Amazon.com: Paper clips | Assorted colors</title>
            <meta name="description" content="Amazon.com: Paper clips | Assorted colors">
            </head><body>
            <img src="https://m.media-amazon.com/images/I/ad.jpg">
            <img id="landingImage" alt="Paper clips | Assorted colors"
                src="https://m.media-amazon.com/images/I/clip._AC_SY300_.jpg">"#;
        let page = Url::parse("https://www.amazon.com/dp/ASIN123456").unwrap();
        let (card, image) = metadata(&page, html).unwrap();
        assert_eq!(
            card,
            json!({"title":"Paper clips", "description":"Assorted colors"})
        );
        assert_eq!(
            image.unwrap().as_str(),
            "https://m.media-amazon.com/images/I/clip._AC_SY300_.jpg"
        );
        let unrelated = Url::parse("https://shop.example.com/dp/ASIN123456").unwrap();
        assert!(metadata(&unrelated, html).unwrap().1.is_none());
    }

    #[test]
    fn structured_article_supplies_missing_fields_without_replacing_open_graph() {
        let page = Url::parse("https://example.com/story").unwrap();
        let html = r#"<title>Site</title><meta property="og:title" content="Café 水">
            <script type="application/ld+json">
            {"@graph":[{"@type":"Organization","name":"Brand","image":"/logo.png"},
                {"@type":"WebPage","name":"Site"},
                {"@type":["Article","NewsArticle"],"headline":"Alternate",
                 "description":"Un paseo por Bogotá",
                 "image":[{"url":"http://example.com/bad.jpg"},{"contentUrl":"/cafe.jpg"}]}]}
            </script>"#;
        let (card, image) = metadata(&page, html.as_bytes()).unwrap();
        assert_eq!(
            card,
            json!({"title":"Café 水","description":"Un paseo por Bogotá"})
        );
        assert_eq!(image.unwrap().as_str(), "https://example.com/cafe.jpg");
    }

    #[test]
    fn skip_unrelated_or_invalid_script_data() {
        let page = Url::parse("https://example.com/store").unwrap();
        let html = br#"<title>Store</title>
            <script type="application/ld+json">{</script>
            <script>{"@type":"Product","name":"Wrong"}</script>
            <script type="application/ld+json">[{"@type":"Product","name":"Clips",
              "image":"https://user:password@example.com/private.jpg"}]</script>"#;
        let (card, image) = metadata(&page, html).unwrap();
        assert_eq!(card, json!({"title":"Clips"}));
        assert!(image.is_none());
    }
}
