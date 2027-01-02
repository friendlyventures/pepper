//! Versioned, declarative collection data. Digest and view authorization are
//! enforced by the transport, separately from this check of the pinned bytes.
use super::{only, submitted_line, valid_mask};
use serde_json::Value;
use std::collections::HashSet;

fn safe(s: &str) -> bool {
    !matches!(s, "__proto__" | "prototype" | "constructor")
}

fn key(s: &str) -> bool {
    safe(s)
        && (1..=64).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn term(s: &str) -> bool {
    s.len() <= 96 && submitted_line(s) && !s.starts_with('\u{feff}') && !s.ends_with('\u{feff}')
}

fn list(v: &Value, max: usize, valid: impl Fn(&str) -> bool) -> bool {
    v.as_array()
        .is_some_and(|a| a.len() <= max && a.iter().all(|item| item.as_str().is_some_and(&valid)))
}

fn policy(p: &Value, art: &Value) -> bool {
    let Some(entries) = p.as_object() else {
        return false;
    };
    entries.iter().all(|(name, value)| match name.as_str() {
        "qualities" | "units" | "quantityUnits" | "unitPhrases" | "uncertain" | "connectors" => {
            list(value, 256, term)
        }
        "initials" | "artAliases" => {
            let initials = name == "initials";
            value.as_object().is_some_and(|map| {
                map.len() <= (if initials { 128 } else { 8192 })
                    && map.iter().all(|(s, target)| {
                        let valid = if initials {
                            s.len() == 1 && s.as_bytes()[0].is_ascii_uppercase()
                        } else {
                            safe(s) && term(s)
                        };
                        valid && target.as_str().is_some_and(|id| art.get(id).is_some())
                    })
            })
        }
        _ => false,
    })
}

pub(crate) fn valid_app_pack(bytes: &[u8]) -> bool {
    if bytes.len() > 4 * 1024 * 1024 {
        return false;
    }
    let Ok(p) = serde_json::from_slice::<Value>(bytes) else {
        return false;
    };
    let Some(rows) = p["rows"].as_array() else {
        return false;
    };
    if p["version"] != 1
        || !only(&p, &["version", "rows", "art", "policy"])
        || !(1..=8192).contains(&rows.len())
    {
        return false;
    }
    if let Some(art) = p.get("art")
        && !art.as_object().is_some_and(|map| {
            map.len() <= 4096 && map.iter().all(|(k, v)| key(k) && valid_mask(v))
        })
    {
        return false;
    }
    let mut ids = HashSet::with_capacity(rows.len());
    for row in rows {
        let Some(id) = row["id"].as_str() else {
            return false;
        };
        if !key(id)
            || !ids.insert(id)
            || !only(
                row,
                &[
                    "id", "label", "art", "group", "tile", "rank", "aliases", "related",
                ],
            )
            || !row["label"].as_str().is_some_and(term)
            || row
                .get("art")
                .is_some_and(|v| !v.as_str().is_some_and(|k| p["art"].get(k).is_some()))
            || ["group", "tile"]
                .iter()
                .any(|&k| row.get(k).is_some_and(|v| !v.as_str().is_some_and(key)))
            || row
                .get("rank")
                .is_some_and(|v| !v.as_u64().is_some_and(|n| n <= 1_000_000))
            || row.get("aliases").is_some_and(|v| !list(v, 32, term))
        {
            return false;
        }
    }
    // Forward references are allowed. All targets must exist in this pack.
    rows.iter().all(|row| {
        row.get("related")
            .is_none_or(|v| list(v, 32, |id| ids.contains(id)))
    }) && p.get("policy").is_none_or(|v| policy(v, &p["art"]))
}
