//! Sender-only place previews. Short links get one request, using the usual
//! public DNS, HTTPS, time and size limits. Read a Google Maps place label
//! from a redirect as data only. Never visit that URL or load a map tile.
use super::{accepted, metadata, plain, read_head};
use regex::Regex;
use reqwest::{
    Client, Url,
    header::{ACCEPT, LOCATION},
};
use serde_json::{Value, json};
use std::sync::LazyLock;

pub(super) async fn lookup(client: &Client, url: &Url) -> Option<Value> {
    let short = match url.domain()? {
        "www.google.com" | "maps.apple.com" => return place(url),
        "maps.app.goo.gl" | "goo.gl" => true,
        "www.openstreetmap.org" => false,
        _ => return None,
    };
    let response = client
        .get(url.clone())
        .header(ACCEPT, "text/html")
        .send()
        .await
        .ok()?;
    if short && matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        let mut locations = response.headers().get_all(LOCATION).iter();
        let raw = locations.next()?.to_str().ok()?;
        return if locations.next().is_none() {
            redirected(raw)
        } else {
            None
        };
    }
    let bytes = read_head(accepted(response, "text/html")?).await?;
    let (card, _) = metadata(url, &bytes)?;
    let title = card["title"].as_str()?.to_ascii_lowercase();
    (!matches!(
        title.as_str(),
        "google maps" | "openstreetmap" | "redirecting" | "url shortener" | "page not found"
    ))
    .then_some(card)
}

fn redirected(raw: &str) -> Option<Value> {
    if raw.len() > 4096 || !raw.bytes().all(|b| b.is_ascii_graphic()) || raw.contains(['#', '\\']) {
        return None;
    }
    let target = raw.strip_prefix("https://")?;
    let host = target.split(['/', '?']).next()?;
    if !matches!(host, "maps.google.com" | "www.google.com" | "google.com") {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.as_str() != raw && !target.starts_with(&format!("{host}?")) {
        return None;
    }
    place(&url)
}

fn place(url: &Url) -> Option<Value> {
    let path = url.path();
    if let Some(tail) = path.strip_prefix("/maps/place/") {
        // Use query_pairs for form decoding (+ and percent-encoded UTF-8).
        let part = tail.split('/').next()?;
        if part.contains('&') {
            return None;
        }
        let mut parsed = url.clone();
        parsed.set_query(Some(&format!("q={part}")));
        let label = parsed.query_pairs().next()?.1;
        return from_label(&label, None);
    }
    let maps_root = path == "/" && matches!(url.domain()?, "maps.google.com" | "maps.apple.com");
    if !(maps_root || matches!(path, "/maps" | "/maps/")) {
        return None;
    }
    let mut name = None;
    let mut address = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "q" if name.is_none() => name = Some(value),
            "address" if address.is_none() && url.domain()? == "maps.apple.com" => {
                address = Some(value)
            }
            "q" | "address" | "url" | "continue" | "saddr" | "daddr" => return None,
            _ => (),
        }
    }
    from_label(&name?, address.as_deref())
}

fn from_label(label: &str, address: Option<&str>) -> Option<Value> {
    static UNIT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^(?:units?|suite)\s+[0-9]+[0-9a-z/-]*$").unwrap());
    // Some labels put a unit number before the business name. Keep that
    // address component, and avoid splitting coordinate pairs at the comma.
    let label = plain(label.as_bytes(), 440)?;
    if label.starts_with("data=")
        || label.starts_with("place_id:")
        || label.contains([char::REPLACEMENT_CHARACTER, '\\', '@'])
        || label.contains("://")
    {
        return None;
    }
    let mut name = label.as_str();
    let mut detail = address.map(str::to_owned);
    if address.is_none()
        && let Some((first, rest)) = label.split_once(", ")
    {
        if UNIT.is_match(first)
            && let Some((venue, street)) = rest.split_once(", ")
        {
            name = venue;
            detail = Some(format!("{first}, {street}"));
        } else if first.chars().any(char::is_alphabetic) {
            name = first;
            detail = Some(rest.to_owned());
        }
    }
    let mut card = json!({"title": plain(name.as_bytes(), 160)?});
    if let Some(text) = detail.and_then(|s| plain(s.as_bytes(), 280)) {
        card["description"] = text.into();
    }
    Some(card)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_place_preserves_unit_number_and_discards_tracking() {
        assert_eq!(
            redirected(
                "https://maps.google.com?q=Units+1/2,+The+Hall,+3+Town+Road,+York&ftid=0x1:0x2&entry=gps"
            ),
            Some(json!({"title":"The Hall","description":"Units 1/2, 3 Town Road, York"}))
        );
        assert_eq!(
            redirected("https://www.google.com/maps/place/Caf%C3%A9+Central/@0,0,14z/data=!4m2"),
            Some(json!({"title":"Café Central"}))
        );
        for bad in [
            "http://maps.google.com?q=Unsafe",
            "https://maps.google.com@example.org/?q=Unsafe",
            "https://maps.google.com.evil.example/?q=Unsafe",
            "https://maps.google.com:443/?q=Unsafe",
            "https://www.google.com/url?q=https://evil.example",
            "https://maps.google.com/?q=Foo&q=Bar",
            "https://maps.google.com/?q=https%3A%2F%2Fevil.example",
            "https://www.google.com/maps/dir/Home/Away",
            "https://www.google.com/maps/place/data=!4m2!3m1!1s0x1234:0x5678",
        ] {
            assert_eq!(redirected(bad), None, "{bad}");
        }
    }

    #[test]
    fn direct_labels_require_no_network() {
        for (raw, expected) in [
            (
                "https://maps.google.com/?q=Coffee%20Shop&hl=en",
                json!({"title":"Coffee Shop"}),
            ),
            (
                "https://maps.apple.com/?q=Cafe&address=27+Main+St",
                json!({"title":"Cafe","description":"27 Main St"}),
            ),
        ] {
            let url = Url::parse(&pepper_relays::maps_preview_url(raw).unwrap()).unwrap();
            assert_eq!(place(&url), Some(expected));
        }
    }
}
