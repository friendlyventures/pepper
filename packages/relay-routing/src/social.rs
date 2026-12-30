//! Map a public post to its first-party lookup URL. Never rewrite the displayed
//! link or its wire identity. Parse the raw spelling so normalization cannot
//! erase credentials, a default port, escapes or dot segments.

fn token(s: &str, max: usize, extra: &[u8]) -> bool {
    (1..=max).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
}

fn number(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

fn video_id(id: &str) -> bool {
    id.len() == 11 && token(id, 11, b"_-")
}

pub(super) fn sensitive(path: &str) -> bool {
    path.split(['/', '_', '-', '.']).any(|part| {
        matches!(
            part.to_ascii_lowercase().as_str(),
            "invite"
                | "invitation"
                | "join"
                | "pair"
                | "pairing"
                | "contact"
                | "auth"
                | "oauth"
                | "login"
                | "signup"
                | "password"
                | "reset"
                | "verify"
                | "magic"
                | "token"
                | "session"
                | "unsubscribe"
                | "logout"
                | "confirm"
                | "activate"
                | "secret"
        )
    })
}

/// Accept only explicit share parameters on a recognized host and route.
/// Drop every parameter except YouTube's video ID when constructing the URL.
/// See apps/desktop/windows/src/adapters/socialPreview.ts for the synchronous
/// Windows check. Do not use this policy for image sources or arbitrary links.
pub fn social_preview_url(raw: &str) -> Option<String> {
    if raw.len() > 2048 || !raw.is_ascii() || !raw.get(..8)?.eq_ignore_ascii_case("https://") {
        return None;
    }
    let (host, tail) = raw[8..].split_once('/')?;
    let host = host.to_ascii_lowercase();
    let (path, query) = tail
        .split_once('?')
        .map_or((tail, None), |(p, q)| (p, Some(q)));
    let path = path.strip_suffix('/').unwrap_or(path);
    // Preserve the sensitive route exclusions even on shortlink hosts.
    if sensitive(path) {
        return None;
    }
    let mut keys = Vec::new();
    let mut video = None;
    for pair in query.into_iter().flat_map(|q| q.split('&')) {
        let (key, value) = pair.split_once('=')?;
        if keys.contains(&key) || !token(value, 96, b"_-") {
            return None;
        }
        keys.push(key);
        let allowed = match host.as_str() {
            "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com" => {
                match key {
                    "s" => number(value, 3),
                    "t" | "Ow" => value.len() <= 64,
                    _ => false,
                }
            }
            "reddit.com" | "www.reddit.com" | "old.reddit.com" | "redd.it" => matches!(
                key,
                "utm_source"
                    | "utm_medium"
                    | "utm_name"
                    | "utm_campaign"
                    | "utm_content"
                    | "share_id"
                    | "rdt"
            ),
            "tiktok.com" | "www.tiktok.com" => key == "_t" || (key == "_r" && number(value, 1)),
            "instagram.com" | "www.instagram.com" => {
                matches!(key, "igsh" | "igshid" | "utm_source")
            }
            "youtube.com" | "www.youtube.com" | "m.youtube.com" | "youtu.be" => match key {
                "v" if path == "watch" && host != "youtu.be" && video_id(value) => {
                    video = Some(value);
                    true
                }
                "si" | "feature" => true,
                "t" => number(value.strip_suffix('s').unwrap_or(value), 7),
                _ => false,
            },
            _ => false,
        };
        if !allowed {
            return None;
        }
    }
    let parts = path.split('/').collect::<Vec<_>>();
    match (host.as_str(), parts.as_slice()) {
        (
            "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com",
            [user, "status", id],
        ) if token(user, 15, b"_") && number(id, 20) => {
            Some(format!("https://x.com/{user}/status/{id}"))
        }
        (
            "reddit.com" | "www.reddit.com" | "old.reddit.com",
            ["r", sub, "comments", id, slug @ ..],
        ) if token(sub, 21, b"_")
            && token(id, 12, b"")
            && (slug.is_empty() || matches!(slug, [s] if token(s, 160, b"_-"))) =>
        {
            Some(format!("https://www.reddit.com/{path}/"))
        }
        ("redd.it", [id]) if token(id, 12, b"") => Some(format!("https://redd.it/{id}")),
        ("tiktok.com" | "www.tiktok.com", [user, "video", id])
            if token(user.strip_prefix('@')?, 24, b"_.")
                && !user.ends_with('.')
                && number(id, 20) =>
        {
            Some(format!("https://www.tiktok.com/{path}"))
        }
        ("instagram.com" | "www.instagram.com", ["p" | "reel", code]) if token(code, 16, b"_-") => {
            Some(format!("https://www.instagram.com/{path}/"))
        }
        ("youtube.com" | "www.youtube.com" | "m.youtube.com", ["watch"]) => {
            Some(format!("https://www.youtube.com/watch?v={}", video?))
        }
        ("youtu.be", [id])
        | ("youtube.com" | "www.youtube.com" | "m.youtube.com", ["shorts", id])
            if video_id(id) =>
        {
            Some(format!("https://www.youtube.com/watch?v={id}"))
        }
        _ => None,
    }
}
