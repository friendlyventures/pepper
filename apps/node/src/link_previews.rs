//! The authenticated author may publish one card and permanently remove it.
//! No network requests are made here. Message wire bytes never change.
use super::{Denied, Event, Store, activity::Update};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::EndpointId;
use reqwest::Url;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS link_previews(
 sender TEXT NOT NULL, id TEXT NOT NULL,
 href TEXT, title TEXT, description TEXT,
 pending_peer TEXT REFERENCES peers(id) ON DELETE SET NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS pending_previews ON link_previews(pending_peer) WHERE pending_peer IS NOT NULL;";

// Continue accepting old eight-card batches. Send one change at a time
// because thumbnail data plus escaped metadata must fit MAX_HEADER.
pub(super) const LIMIT: usize = 8;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    href: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) image: Option<Thumbnail>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Thumbnail {
    jpeg: String,
    width: u16,
    height: u16,
}

impl Thumbnail {
    pub(super) fn validate(&self) -> Result<()> {
        ensure!(
            self.jpeg.len() <= 16_384
                && self.jpeg.starts_with("/9j/")
                && (1..=640).contains(&self.width)
                && (1..=640).contains(&self.height),
            Denied::Invalid
        );
        let bytes = STANDARD.decode(&self.jpeg).map_err(|_| Denied::Invalid)?;
        super::images::Visual::still(self.width, self.height).validate(&bytes)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    pub(super) id: Uuid,
    // A missing key must never be mistaken for an irreversible removal.
    #[serde(deserialize_with = "Option::deserialize")]
    pub(super) preview: Option<Preview>,
}

fn plain(text: &str, limit: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= limit
        && !text.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn simple_path(href: &str) -> bool {
    href.strip_prefix("https://").is_some_and(|path| {
        path.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._~/-".contains(&b))
    })
}

// Clients decide eligibility before fetching and again before displaying.
// Require a complete HTTPS link from the immutable text, allowing www.,
// sentence punctuation, host case and the URL parser's default slash/port.
fn matches_body(href: &str, body: &str) -> bool {
    let Ok(url) = Url::parse(href) else {
        return false;
    };
    let Some(domain) = url.domain() else {
        return false;
    };
    if href.len() > 2049
        || url.as_str() != href
        || url.scheme() != "https"
        || !domain.contains('.')
        || !href.is_ascii()
        || url.fragment().is_some()
        || [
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
        .any(|s| domain.ends_with(s))
    {
        return false;
    }
    let special = pepper_relays::social_preview_url(href).is_some()
        || pepper_relays::maps_preview_url(href).is_some();
    // Keep legacy wire cards readable. Additional URL forms must pass the
    // public policy and match the original text before any tracker removal.
    let simple = simple_path(href.split('?').next().unwrap_or_default())
        && url.query().is_none_or(pepper_relays::valid_preview_query);
    if !special && !simple && pepper_relays::public_preview_url(href).is_none() {
        return false;
    }
    if !special && (!simple || domain.split('.').any(|label| label.starts_with("xn--"))) {
        return body
            .split(|c: char| c.is_whitespace() || "[{\"'“‘<".contains(c))
            .any(|part| {
                let part = part
                    .split_once("](")
                    .map_or(part, |(_, destination)| destination)
                    .trim_start_matches('(');
                let raw = part
                    .split(['>', '”', '’', '\u{60}'])
                    .next()
                    .unwrap_or_default();
                let mut excess = raw
                    .matches(')')
                    .count()
                    .saturating_sub(raw.matches('(').count());
                let raw = raw.trim_end_matches(|c| {
                    if c == ')' && excess > 0 {
                        excess -= 1;
                        true
                    } else {
                        ".,!?;:…。，！？]}".contains(c)
                    }
                });
                let full = if raw.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("www.")) {
                    format!("https://{raw}")
                } else {
                    raw.to_owned()
                };
                pepper_relays::public_preview_url(&full).is_some()
                    && Url::parse(&full).is_ok_and(|original| original == url)
            });
    }
    body.split(|c: char| c.is_whitespace() || "([{\"'“‘<".contains(c))
        .any(|part| {
            let raw = part
                .split(['>', '”', '’', '\u{60}'])
                .next()
                .unwrap_or_default()
                .trim_end_matches(|c| ".,!?;:…。，！？)]}".contains(c));
            let target = if raw
                .get(..8)
                .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
            {
                &raw[8..]
            } else if raw.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("www.")) {
                raw
            } else {
                return false;
            };
            let (target, query) = target
                .split_once('?')
                .map_or((target, None), |(t, q)| (t, Some(q)));
            if query != url.query() {
                return false;
            }
            let (host, path) = target.split_once('/').unwrap_or((target, ""));
            let host = if special {
                host
            } else {
                host.strip_suffix(":443").unwrap_or(host)
            };
            host.eq_ignore_ascii_case(domain) && path == &url.path()[1..]
        })
}

impl Preview {
    pub(super) fn valid_metadata(&self) -> bool {
        plain(&self.title, 160)
            && self.description.as_deref().is_none_or(|s| plain(s, 280))
            && self.href.len() <= 2049
    }

    pub(super) fn valid_for(&self, body: &str) -> bool {
        self.valid_metadata() && matches_body(&self.href, body)
    }

    pub(super) fn from_row(
        row: &rusqlite::Row<'_>,
        index: usize,
    ) -> rusqlite::Result<Option<Self>> {
        let Some(href) = row.get(index)? else {
            return Ok(None);
        };
        Ok(Some(Self {
            href,
            title: row.get(index + 1)?,
            description: row.get(index + 2)?,
            image: row
                .get::<_, Option<String>>("thumbnail")?
                .map(|raw| {
                    serde_json::from_str(&raw).map_err(|err| {
                        rusqlite::Error::FromSqlConversionFailure(
                            row.as_ref().column_index("thumbnail").unwrap_or(index),
                            rusqlite::types::Type::Text,
                            err.into(),
                        )
                    })
                })
                .transpose()?,
        }))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LegacyPreview {
    Text,
    Rich,
    Social,
    Maps,
}

impl Change {
    // Omit cards a previous peer would reject. Never synthesize a removal.
    pub(super) fn compatible(&self, level: LegacyPreview) -> Option<Self> {
        let mut change = self.clone();
        if let Some(card) = &mut change.preview {
            // A Unicode host in the body may differ from the ASCII IDN on
            // the wire. Old peers use byte comparison and reject the batch.
            if card
                .href
                .strip_prefix("https://")
                .and_then(|s| s.split('/').next())
                .is_some_and(|host| host.split('.').any(|s| s.starts_with("xn--")))
            {
                return None;
            }
            let rich = level != LegacyPreview::Text;
            let social = matches!(level, LegacyPreview::Social | LegacyPreview::Maps)
                && pepper_relays::social_preview_url(&card.href).is_some();
            let (path, query) = card
                .href
                .split_once('?')
                .map_or((card.href.as_str(), None), |(path, query)| {
                    (path, Some(query))
                });
            let map = level == LegacyPreview::Maps
                && pepper_relays::maps_preview_url(&card.href).is_some();
            if !social
                && !map
                && (!simple_path(path)
                    || query.is_some_and(|q| !rich || !pepper_relays::valid_preview_query(q)))
            {
                return None;
            }
            if !rich {
                card.image = None;
            }
        }
        Some(change)
    }

    pub(super) fn apply(
        &self,
        db: &Connection,
        me: EndpointId,
        peer: EndpointId,
        outgoing: bool,
    ) -> Result<()> {
        let (sender, recipient) = if outgoing { (me, peer) } else { (peer, me) };
        if super::deletions::hidden(db, sender, self.id)? {
            ensure!(!outgoing, Denied::Invalid);
            return Ok(());
        }
        let sender = sender.to_string();
        let id = self.id.to_string();
        let wire: Vec<u8> = db
            .query_row(
                "SELECT wire FROM messages WHERE sender=? AND id=? AND recipient=?",
                params![sender, id, recipient.to_string()],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(Denied::Invalid)?;
        let card = self.preview.as_ref();
        if let Some(p) = card {
            let event: Event = serde_json::from_slice(&wire)?;
            ensure!(p.valid_for(&event.body), Denied::Invalid);
            if let Some(image) = &p.image {
                image.validate()?;
            }
        }
        // Monotonic states: absent -> published -> removed, or absent -> removed.
        // Even a late fetch from a second device cannot recreate the card.
        let changed = db.execute(
            "INSERT INTO link_previews(sender,id,href,title,description,thumbnail,pending_peer) VALUES(?,?,?,?,?,?,?)
             ON CONFLICT(sender,id) DO UPDATE SET href=NULL,title=NULL,description=NULL,thumbnail=NULL,pending_peer=excluded.pending_peer
             WHERE excluded.href IS NULL AND link_previews.href IS NOT NULL",
            params![sender,id,card.map(|p| &p.href),card.map(|p| &p.title),
                card.and_then(|p| p.description.as_ref()),
                card.and_then(|p| p.image.as_ref()).map(serde_json::to_string).transpose()?,
                (outgoing && peer != me).then(||peer.to_string())],
        )?;
        if changed > 0 {
            db.execute(
                "UPDATE messages SET changed=(SELECT MAX(changed)+1 FROM messages) WHERE sender=? AND id=?",
                params![sender,id],
            )?;
        }
        Ok(())
    }

    pub(super) fn acknowledge(
        &self,
        db: &Connection,
        me: EndpointId,
        peer: EndpointId,
    ) -> Result<()> {
        // An ACK for the initial publication cannot clear a queued removal.
        db.execute(
            "UPDATE link_previews SET pending_peer=NULL WHERE sender=? AND id=? AND pending_peer=? AND (href IS NULL)=?",
            params![me.to_string(),self.id.to_string(),peer.to_string(),self.preview.is_none()],
        )?;
        Ok(())
    }
}

impl Store {
    pub fn waiting_previews(&self) -> Result<HashSet<EndpointId>> {
        let mut stmt = self.db.prepare(
            "SELECT DISTINCT pending_peer FROM link_previews JOIN messages USING(sender,id)
             WHERE pending_peer IS NOT NULL AND status='delivered'",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(r?.parse()?)).collect()
    }

    pub fn next_previews(&self, peer: EndpointId) -> Result<Option<Update>> {
        let mut stmt = self.db.prepare(
            "SELECT id,href,title,description,thumbnail FROM link_previews JOIN messages USING(sender,id)
             WHERE pending_peer=? AND status='delivered' LIMIT 1",
        )?;
        let mut rows = stmt.query([peer.to_string()])?;
        let mut changes = Vec::new();
        while let Some(row) = rows.next()? {
            changes.push(Change {
                id: row.get::<_, String>(0)?.parse()?,
                preview: Preview::from_row(row, 1)?,
            });
        }
        Ok((!changes.is_empty()).then(|| Update::previews(changes)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn public_cards_require_the_original_url_even_if_fetch_uses_a_clean_url() {
        let cases: BTreeMap<String, Option<String>> = serde_json::from_str(include_str!(
            "../../../packages/relay-routing/src/public-cases.json"
        ))
        .unwrap();
        for (raw, expected) in cases {
            assert_eq!(pepper_relays::public_preview_url(&raw), expected, "{raw}");
            if let Some(fetch) = expected {
                let original = Url::parse(&raw).unwrap().to_string();
                assert!(matches_body(&original, &format!("See ({raw}).")), "{raw}");
                assert!(
                    matches_body(&original, &format!("[see it]({raw})")),
                    "{raw}"
                );
                if original != fetch {
                    assert!(!matches_body(&fetch, &raw), "{raw}");
                }
            }
        }
        let href = "https://example.org/post?id=314";
        assert!(!matches_body(href, "https://example.org/post?id=3141"));
        assert!(!matches_body(href, "https://example.org/../post?id=314"));
        assert!(!matches_body(href, "https://example.org:443/post?id=314"));
    }

    #[test]
    fn map_cards_require_the_full_original_destination() {
        let cases: BTreeMap<String, Option<String>> = serde_json::from_str(include_str!(
            "../../../packages/relay-routing/src/maps-cases.json"
        ))
        .unwrap();
        for (raw, expected) in cases {
            assert_eq!(pepper_relays::maps_preview_url(&raw), expected, "{raw}");
            if expected.is_some() {
                let href = Url::parse(&raw).unwrap().to_string();
                assert!(
                    matches_body(
                        &href,
                        &format!(
                            "Cafe
{raw}"
                        )
                    ),
                    "{raw}"
                );
            }
        }
        let href = "https://maps.app.goo.gl/Example123?g_st=ic";
        assert!(!matches_body("https://maps.app.goo.gl/Example123", href));
        assert!(!matches_body(
            href,
            "https://maps.app.goo.gl/Example123?g_st=ac"
        ));
        assert!(!matches_body(
            href,
            "https://maps.app.goo.gl:443/Example123?g_st=ic"
        ));
    }

    #[test]
    fn social_lookup_strips_share_parameters_but_card_still_requires_original_link() {
        let cases: BTreeMap<String, Option<String>> = serde_json::from_str(include_str!(
            "../../../packages/relay-routing/src/social-cases.json"
        ))
        .unwrap();
        for (raw, expected) in cases {
            assert_eq!(pepper_relays::social_preview_url(&raw), expected, "{raw}");
            if expected.is_some() {
                let href = Url::parse(&raw).unwrap().to_string();
                assert!(matches_body(&href, &format!("Link: ({raw}).")), "{raw}");
            }
        }
        let original = "https://x.com/sample/status/1234?s=12";
        assert!(!matches_body("https://x.com/sample/status/1234", original));
        assert!(!matches_body(
            "https://x.com/sample/status/1234?s=20",
            original
        ));
        assert!(!matches_body(
            original,
            "https://x.com:443/sample/status/1234?s=12"
        ));
        let arbitrary = "https://example.org/status/1234?s=12";
        assert!(!matches_body(arbitrary, arbitrary));
    }
}
