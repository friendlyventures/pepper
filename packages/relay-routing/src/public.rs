//! Ordinary public pages only. Social and map lookups have separate policies.
//! Keep the synchronous desktop selector in links/publicPreview.ts in sync.
use url::Url;

fn token_like(s: &str) -> bool {
    let mut word = 0;
    let mut hex = 0;
    for b in s.bytes() {
        word = if b.is_ascii_alphanumeric() || b == b'_' {
            word + 1
        } else {
            0
        };
        hex = if b.is_ascii_hexdigit() || b == b'-' {
            hex + 1
        } else {
            0
        };
        if word >= 24 || hex >= 32 {
            return true;
        }
    }
    false
}

fn sensitive(text: &str) -> bool {
    text.split(|c: char| !c.is_alphanumeric()).any(|word| {
        super::social::sensitive(word)
            || matches!(
                word.to_ascii_lowercase().as_str(),
                "signin"
                    | "signout"
                    | "recover"
                    | "recovery"
                    | "authorize"
                    | "callback"
                    | "passwordless"
                    | "verifyemail"
                    | "grant"
                    | "redeem"
                    | "revoke"
                    | "delete"
                    | "approve"
                    | "accept"
                    | "decline"
                    | "reject"
                    | "cancel"
                    | "checkout"
                    | "payment"
            )
    })
}

// Admit UTF-8 escapes and spaces, never encoded ASCII delimiters, letters
// or second-level escapes. Check the original path before URL normalization.
fn safe_path(path: &str) -> bool {
    let mut bytes = path.bytes();
    let mut decoded = Vec::with_capacity(path.len());
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let mut digit = || bytes.next().and_then(|c| (c as char).to_digit(16));
            let (Some(hi), Some(lo)) = (digit(), digit()) else {
                return false;
            };
            let byte = (hi * 16 + lo) as u8;
            if byte.is_ascii() && byte != b' ' {
                return false;
            }
            decoded.push(byte);
        } else {
            decoded.push(b);
        }
    }
    let Ok(text) = str::from_utf8(&decoded) else {
        return false;
    };
    !text.starts_with("//")
        && !text.split('/').any(|s| matches!(s, "." | ".."))
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || "._~/- +(),".contains(c))
        && !token_like(text)
        && !sensitive(text)
}

fn public_domain(host: &str) -> bool {
    let Some((_, suffix)) = host.rsplit_once('.') else {
        return false;
    };
    host.len() <= 253
        && (suffix.starts_with("xn--")
            || (suffix.len() >= 2 && suffix.bytes().all(|b| b.is_ascii_alphabetic())))
        && host.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && ![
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
        ]
        .iter()
        .any(|suffix| host.ends_with(suffix))
        && !token_like(host)
        && !sensitive(host)
}

/// Restrict product-specific parsing and artwork to supported Amazon stores.
pub fn amazon_product(url: &Url) -> bool {
    let Some(host) = url.domain() else {
        return false;
    };
    let Some(path) = url
        .path()
        .split_once("/dp/")
        .map(|(_, p)| p)
        .or_else(|| url.path().strip_prefix("/gp/product/"))
    else {
        return false;
    };
    let asin = path.split('/').next().unwrap_or_default();
    url.scheme() == "https"
        && asin.len() == 10
        && asin.bytes().all(|b| b.is_ascii_alphanumeric())
        && matches!(
            host.strip_prefix("www.").unwrap_or(host),
            "amazon.com"
                | "amazon.ca"
                | "amazon.com.mx"
                | "amazon.com.br"
                | "amazon.com.au"
                | "amazon.co.uk"
                | "amazon.co.jp"
                | "amazon.de"
                | "amazon.fr"
                | "amazon.es"
                | "amazon.it"
                | "amazon.in"
                | "amazon.nl"
                | "amazon.se"
                | "amazon.pl"
                | "amazon.sg"
                | "amazon.ae"
                | "amazon.com.tr"
                | "amazon.sa"
                | "amazon.eg"
                | "amazon.com.be"
                | "amazon.co.za"
                | "amazon.ie"
        )
}

fn query_for_lookup(url: &Url, query: &str) -> Option<String> {
    let mut kept = Vec::new();
    let mut seen = Vec::new();
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        if seen.len() >= 16 || seen.contains(&key) {
            return None;
        }
        seen.push(key);
        let tracker = matches!(
            key,
            "utm_source"
                | "utm_medium"
                | "utm_campaign"
                | "utm_content"
                | "utm_term"
                | "utm_id"
                | "fbclid"
                | "gclid"
                | "msclkid"
        ) || (key == "ref" && amazon_product(url));
        if tracker
            && value.len() <= 256
            && value
                .replace("%20", "+")
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._~-+".contains(&b))
        {
            continue;
        }
        // Numeric content identifiers and language selectors are useful
        // for articles, product variants and localized public pages.
        let allowed = match key {
            "s" => value.is_empty(),
            "igrules" => matches!(value, "true" | "false"),
            "id" | "p" | "page" | "post" | "article" | "article_id" | "item" | "item_id"
            | "product" | "product_id" | "variant" => {
                (1..=18).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit())
            }
            "lang" | "language" | "locale" | "hl" => {
                let (lang, country) = value.split_once(['-', '_']).unwrap_or((value, ""));
                (2..=3).contains(&lang.len())
                    && lang.bytes().all(|b| b.is_ascii_alphabetic())
                    && (lang == value
                        || (country.len() == 2 && country.bytes().all(|b| b.is_ascii_alphabetic())))
            }
            _ => false,
        };
        if !allowed {
            return None;
        }
        kept.push(pair);
    }
    Some(kept.join("&"))
}

/// Return the URL to fetch. Keep the original href in the message and card.
/// This does not replace public-address filtering at connection time.
pub fn public_preview_url(raw: &str) -> Option<String> {
    if raw.len() > 2048
        || !raw.get(..8)?.eq_ignore_ascii_case("https://")
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || raw.contains(['#', '\\'])
    {
        return None;
    }
    let (route, query) = raw[8..]
        .split_once('?')
        .map_or((&raw[8..], None), |(r, q)| (r, Some(q)));
    let boundary = route.find('/').unwrap_or(route.len());
    let (host, path) = route.split_at(boundary);
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | '-'))
        || !safe_path(path)
    {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    if !public_domain(url.domain()?) || url.as_str().len() > 2049 {
        return None;
    }
    if let Some(query) = query {
        let clean = query_for_lookup(&url, query)?;
        url.set_query((!clean.is_empty()).then_some(clean.as_str()));
    }
    Some(url.into())
}
