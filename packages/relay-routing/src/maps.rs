//! Explicit public map routes only. The original link stays in the message.
//! Parse the raw spelling before any URL parser can normalize away a port,
//! dot segment or escape. Never use this policy for image sources.
use super::social::sensitive;

fn token(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}

fn label(raw: &str) -> bool {
    if raw.len() > 200 || raw.contains("..") {
        return false;
    }
    let text = raw.replace("%20", "+");
    text.bytes().any(|b| b.is_ascii_alphanumeric())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._,+~-".contains(&b))
        && text
            .split(['.', ',', '+', '~', '-'])
            .all(|word| word.len() < 24)
        && !sensitive(&text.replace([',', '+', '~'], "/"))
}

fn language(raw: &str) -> bool {
    let code = |s: &str| s.len() == 2 && s.bytes().all(|b| b.is_ascii_alphabetic());
    raw.split_once('-')
        .map_or_else(|| code(raw), |(a, b)| code(a) && code(b))
}

/// Canonical input for sender-side previews. Only the short code goes to
/// the resolver. Direct place labels can be read entirely on the device.
pub fn maps_preview_url(raw: &str) -> Option<String> {
    if raw.len() > 2048 || !raw.is_ascii() || !raw.get(..8)?.eq_ignore_ascii_case("https://") {
        return None;
    }
    let (route, query) = raw[8..]
        .split_once('?')
        .map_or((&raw[8..], None), |(p, q)| (p, Some(q)));
    let (host, path) = route.split_once('/').unwrap_or((route, ""));
    let host = host.to_ascii_lowercase();
    let host = host.as_str();
    if path.starts_with('/') {
        return None;
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    match host {
        "maps.app.goo.gl" | "goo.gl" => {
            let id = if host == "goo.gl" {
                path.strip_prefix("maps/")?
            } else {
                path
            };
            if !token(id, 6, 23) || sensitive(id) {
                return None;
            }
            if let Some(q) = query
                && !token(q.strip_prefix("g_st=")?, 1, 12)
            {
                return None;
            }
            Some(format!("https://{host}/{path}"))
        }
        "www.openstreetmap.org" | "openstreetmap.org" if query.is_none() => {
            let (kind, id) = path.split_once('/')?;
            (matches!(kind, "node" | "way" | "relation")
                && (1..=14).contains(&id.len())
                && id.bytes().all(|b| b.is_ascii_digit()))
            .then(|| format!("https://www.openstreetmap.org/{path}"))
        }
        "www.google.com" | "google.com" | "maps.google.com" if query.is_none() => {
            label(path.strip_prefix("maps/place/")?)
                .then(|| format!("https://www.google.com/{path}"))
        }
        "www.google.com" | "google.com" | "maps.google.com" | "maps.apple.com" => {
            let apple = host == "maps.apple.com";
            if !(path.is_empty() && (apple || host == "maps.google.com")
                || path == "maps" && !apple)
            {
                return None;
            }
            let mut name = None;
            let mut address = None;
            let mut localized = false;
            for pair in query?.split('&') {
                let (key, value) = pair.split_once('=')?;
                match key {
                    "q" if name.is_none() && label(value) => name = Some(value),
                    "address" if apple && address.is_none() && label(value) => {
                        address = Some(value)
                    }
                    "hl" if !apple && !localized && language(value) => localized = true,
                    _ => return None,
                }
            }
            let base = if apple {
                "maps.apple.com/"
            } else {
                "www.google.com/maps"
            };
            let mut url = format!("https://{base}?q={}", name?);
            if let Some(value) = address {
                url.push_str("&address=");
                url.push_str(value);
            }
            Some(url)
        }
        _ => None,
    }
}
