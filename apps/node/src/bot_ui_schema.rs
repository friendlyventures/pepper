//! The same validator runs on publication and on untrusted replicated views.
//! No HTML, executable code, client-selected callbacks, or arbitrary destinations.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[path = "bot_ui_pack.rs"]
mod pack;
pub(crate) use pack::valid_app_pack;

#[cfg(test)]
#[path = "bot_ui_schema_tests.rs"]
mod tests;

fn digest(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// Only a validated tab's first search block can pin data for this view.
pub(crate) fn app_pack_hash(view: &Value) -> Option<&str> {
    let first = &view["blocks"][0];
    if view["surface"] != "tab" || first["type"] != "quickAdd" {
        return None;
    }
    first["collection"]
        .get("pack")
        .filter(|p| digest(p))?
        .as_str()
}

fn only(v: &Value, allowed: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|obj| obj.keys().all(|k| allowed.contains(&k.as_str())))
}
pub(super) fn id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        (1..=80).contains(&s.len())
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
            && !matches!(s, "__proto__" | "prototype" | "constructor")
    })
}
fn text(v: &Value, max: usize) -> bool {
    v.as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.len() <= max && !s.contains('\0'))
}
// Each byte carries two bits of coverage and six bits of run length minus
// one. Validate the fixed extent without allocating a pixel buffer.
fn valid_mask(mask: &Value) -> bool {
    let Some(s) = mask.as_str() else {
        return false;
    };
    (300..=3072).contains(&s.len())
        && STANDARD.decode(s).is_ok_and(|runs| {
            runs.into_iter()
                .map(|run| usize::from(run & 63) + 1)
                .sum::<usize>()
                == 120 * 120
        })
}

fn label(v: &Value) -> bool {
    text(v, 256)
}
fn https(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() <= 2048
            && s.starts_with("https://")
            && !s.contains(['\\', '\0'])
            && !s.chars().any(char::is_whitespace)
            && reqwest::Url::parse(s).is_ok_and(|url| {
                url.host().is_some() && url.username().is_empty() && url.password().is_none()
            })
    })
}

#[derive(Default)]
struct Budget {
    count: usize,
    images: usize,
    pixels: usize,
    stored: bool,
}

impl Budget {
    fn image(&mut self, v: &Value) -> bool {
        // Actions only revisit immutable data already checked at ingress.
        if self.stored {
            return true;
        }
        self.images += 1;
        let Some(encoded) = v.as_str() else {
            return false;
        };
        if self.images > 12 || encoded.len() > 32 * 1024 {
            return false;
        }
        let Ok(bytes) = STANDARD.decode(encoded) else {
            return false;
        };
        if !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9]) {
            return false;
        }
        let mut unread = bytes.as_slice();
        let mut decoder = jpeg_decoder::Decoder::new(&mut unread);
        if decoder.read_info().is_err() {
            return false;
        }
        let Some(info) = decoder.info() else {
            return false;
        };
        let components = match info.pixel_format {
            jpeg_decoder::PixelFormat::RGB24 => 3,
            jpeg_decoder::PixelFormat::L8 => 1,
            _ => return false,
        };
        // read_info stops after the frame header (SOF). Check the actual
        // marker, not potentially misleading bytes in APP/EXIF segments.
        let header = 10 + 3 * components;
        drop(decoder);
        let consumed = bytes.len() - unread.len();
        if consumed < header
            || bytes[consumed - header..][..2] != [0xff, 0xc0]
            || !(1..=1024).contains(&info.width)
            || !(1..=1024).contains(&info.height)
        {
            return false;
        }
        let pixels = usize::from(info.width) * usize::from(info.height);
        self.pixels += pixels;
        if self.pixels > 2_097_152 {
            return false;
        }
        let mut unread = bytes.as_slice();
        let mut decoder = jpeg_decoder::Decoder::new(&mut unread);
        decoder.set_max_decoding_buffer_size(pixels * 4);
        decoder
            .decode()
            .is_ok_and(|buf| buf.len() == pixels * components)
            && unread.is_empty()
    }
}

fn submitted_line(v: &str) -> bool {
    !v.is_empty() && v.trim() == v && v.len() <= 4096 && !v.chars().any(char::is_control)
}

fn collection(v: &Value) -> bool {
    only(
        v,
        &[
            "pack",
            "quantity",
            "moves",
            "secondaryCaption",
            "descriptions",
        ],
    ) && v.as_object().is_some_and(|obj| !obj.is_empty())
        && v.get("pack").is_none_or(digest)
        && v.get("quantity").is_none_or(id)
        && v.get("moves").is_none_or(|flag| flag == true)
        && v.get("descriptions").is_none_or(|flag| flag == true)
        && v.get("secondaryCaption")
            .is_none_or(|caption| v["moves"] == true && text(caption, 128))
}

fn quick_add(b: &Value) -> bool {
    let line = |v: &Value| v.as_str().is_some_and(submitted_line);
    only(
        b,
        &[
            "type",
            "id",
            "field",
            "actionId",
            "placeholder",
            "allowCustom",
            "collection",
            "options",
            "recent",
        ],
    ) && id(&b["id"])
        && id(&b["field"])
        && id(&b["actionId"])
        && b["allowCustom"] == true
        && b.get("collection").is_none_or(collection)
        && label(&b["placeholder"])
        && b["options"].as_array().is_some_and(|list| {
            list.iter().all(|o| {
                only(o, &["label", "aliases", "value", "detail"])
                    && label(&o["label"])
                    && line(&o["label"])
                    && o.get("value").is_none_or(line)
                    && o.get("detail").is_none_or(label)
                    && o.get("aliases")
                        .is_none_or(|a| a.as_array().is_some_and(|v| v.iter().all(label)))
            })
        })
        && b["recent"]
            .as_array()
            .is_some_and(|list| list.iter().all(line))
}

pub(crate) fn requires_instances(view: &Value) -> bool {
    fn tile_edit(blocks: &Value) -> bool {
        blocks.as_array().is_some_and(|list| {
            list.iter()
                .any(|b| b["tile"].get("edit").is_some() || tile_edit(&b["blocks"]))
        })
    }
    view.get("instanceOf").is_some()
        || view.get("feedbackOnly").is_some()
        || tile_edit(&view["blocks"])
        || view["blocks"][0]["type"] == "quickAdd"
        || view["feedback"].get("selectViewId").is_some()
        || view["blocks"]
            .as_array()
            .is_some_and(|blocks| blocks.iter().any(|b| b.get("submitActionId").is_some()))
        || view["menu"]
            .as_array()
            .is_some_and(|menu| menu.iter().any(|m| m["prompt"].get("allowEmpty").is_some()))
}

#[derive(Default)]
struct Form<'a> {
    budget: Budget,
    quick: Option<&'a Value>,
    tab_body: bool,
    edits: BTreeMap<&'a str, (&'a str, bool)>,
    return_key: Option<&'a Value>,
    cursor: i64,
    segments: HashSet<&'a str>,
    read_only: bool,
    browsers: HashSet<&'a str>,
    declared: HashSet<&'a str>,
    fields: BTreeMap<&'a str, &'a Value>,
    actions: HashSet<&'a str>,
}

impl<'a> Form<'a> {
    fn blocks(&mut self, blocks: &'a Value, depth: usize) -> bool {
        let Some(list) = blocks.as_array() else {
            return false;
        };
        self.budget.count += list.len();
        depth <= 4
            && !list.is_empty()
            && self.budget.count <= 128
            && list.iter().all(|b| self.block(b, depth))
    }

    // An edit is a separate form scoped to one tile. Reserve its action
    // globally, including on disabled tiles, so a button cannot bypass it.
    fn tile_edit(&mut self, edit: &'a Value, enabled: bool) -> bool {
        let p = &edit["prompt"];
        let (Some(key), Some(field)) = (edit["actionId"].as_str(), p["field"].as_str()) else {
            return false;
        };
        self.tab_body
            && only(edit, &["actionId", "prompt"])
            && id(&edit["actionId"])
            && only(p, &["title", "label", "field", "value", "submit"])
            && label(&p["title"])
            && label(&p["label"])
            && label(&p["submit"])
            && id(&p["field"])
            && p["value"].as_str().is_some_and(submitted_line)
            && self.declared.insert(key)
            && self.edits.insert(key, (field, enabled)).is_none()
    }

    fn block(&mut self, b: &'a Value, depth: usize) -> bool {
        let Some(kind) = b["type"].as_str() else {
            return false;
        };
        let field = matches!(kind, "choice" | "input" | "toggle" | "range");
        if self.read_only && (field || matches!(kind, "button" | "segments" | "intent")) {
            return false;
        }
        if field {
            let Some(key) = b["id"].as_str() else {
                return false;
            };
            if self.quick.is_some_and(|q| q["field"] == key)
                || !id(&b["id"])
                || !label(&b["label"])
                || self.fields.insert(key, b).is_some()
            {
                return false;
            }
        }
        match kind {
            "quickAdd" => {
                // Exact identity restricts the control to the first block of
                // the tab. No menus, nested controls or second search fields.
                self.quick.is_some_and(|first| std::ptr::eq(first, b))
                    && (self.budget.stored || quick_add(b))
                    && b["actionId"]
                        .as_str()
                        .is_some_and(|key| self.declared.insert(key))
            }
            "segments" => {
                let (Some(key), Some(options)) = (b["id"].as_str(), b["options"].as_array()) else {
                    return false;
                };
                let mut keys = HashSet::new();
                self.read_only = true;
                let valid = only(b, &["type", "id", "options"])
                    && id(&b["id"])
                    && self.segments.insert(key)
                    && (2..=5).contains(&options.len())
                    && options.iter().all(|option| {
                        only(option, &["id", "label", "blocks"])
                            && id(&option["id"])
                            && keys.insert(&option["id"])
                            && label(&option["label"])
                            && self.blocks(&option["blocks"], depth + 1)
                    });
                self.read_only = false;
                valid
            }
            "article" => {
                only(
                    b,
                    &[
                        "type",
                        "title",
                        "source",
                        "url",
                        "description",
                        "image",
                        "featured",
                        "newSince",
                    ],
                ) && text(&b["title"], 4096)
                    && label(&b["source"])
                    && b.get("url").is_none_or(https)
                    && b.get("description").is_none_or(|s| text(s, 4096))
                    && b.get("newSince")
                        .is_none_or(|v| v.as_i64().is_some_and(|n| (1..=self.cursor).contains(&n)))
                    && b.get("featured").is_none_or(Value::is_boolean)
                    && b.get("image").is_none_or(|i| self.budget.image(i))
            }
            "image" => {
                only(b, &["type", "image", "alt"])
                    && label(&b["alt"])
                    && self.budget.image(&b["image"])
            }
            "text" => {
                only(b, &["type", "text", "style", "newSince"])
                    && b.get("newSince")
                        .is_none_or(|v| v.as_i64().is_some_and(|n| (1..=self.cursor).contains(&n)))
                    && text(&b["text"], 4096)
                    && b.get("style").is_none_or(|s| {
                        matches!(
                            s.as_str(),
                            Some("title" | "body" | "caption" | "success" | "error")
                        )
                    })
            }
            "section" => {
                // Collapsing a section must never submit invisible fields.
                let prior = self.fields.len();
                only(b, &["type", "label", "blocks", "collapsed"])
                    && label(&b["label"])
                    && b.get("collapsed").is_none_or(Value::is_boolean)
                    && self.blocks(&b["blocks"], depth + 1)
                    && prior == self.fields.len()
            }
            "grid" if b.get("browse").is_some() => {
                only(b, &["type", "blocks", "browse"])
                    && id(&b["browse"])
                    && self
                        .browsers
                        .insert(b["browse"].as_str().unwrap_or_default())
                    && self.blocks(&b["blocks"], depth + 1)
                    && b["blocks"].as_array().is_some_and(|cells| {
                        cells
                            .iter()
                            .all(|cell| cell["type"] == "button" && cell.get("tile").is_some())
                    })
            }
            "panel" => {
                only(
                    b,
                    &[
                        "type",
                        "blocks",
                        "direction",
                        "gap",
                        "padding",
                        "radius",
                        "tone",
                        "motion",
                    ],
                ) && b
                    .get("direction")
                    .is_none_or(|v| matches!(v.as_str(), Some("column" | "row" | "wrap")))
                    && b.get("tone")
                        .is_none_or(|v| matches!(v.as_str(), Some("plain" | "card" | "accent")))
                    && b.get("motion")
                        .is_none_or(|v| matches!(v.as_str(), Some("fade" | "rise")))
                    && ["gap", "padding", "radius"]
                        .iter()
                        .all(|&k| b.get(k).is_none_or(|v| integer(v, 0, 32)))
                    && self.blocks(&b["blocks"], depth + 1)
            }
            "when" => {
                // Visibility is local. A condition cannot grant an action or
                // change the set of fields the server accepts.
                let previous = self.read_only;
                self.read_only = true;
                let valid = only(b, &["type", "field", "equals", "blocks"])
                    && id(&b["field"])
                    && b["equals"]
                        .as_str()
                        .is_some_and(|s| s.len() <= 256 && !s.contains('\0'))
                    && self.blocks(&b["blocks"], depth + 1);
                self.read_only = previous;
                valid
            }
            "intent" => {
                only(b, &["type", "label", "kind", "text"])
                    && label(&b["label"])
                    && matches!(b["kind"].as_str(), Some("copy" | "share"))
                    && text(&b["text"], 4096)
            }
            "drawing" => {
                only(b, &["type", "label", "height", "shapes"])
                    && label(&b["label"])
                    && integer(&b["height"], 40, 400)
                    && b["shapes"].as_array().is_some_and(|shapes| {
                        (1..=48).contains(&shapes.len()) && shapes.iter().all(shape)
                    })
            }
            "range" => {
                only(
                    b,
                    &["type", "id", "label", "min", "max", "step", "value", "unit"],
                ) && b.get("unit").is_none_or(|v| text(v, 32))
                    && b["value"]
                        .as_i64()
                        .is_some_and(|value| valid_range(b, value))
            }
            "stack" | "grid" | "row" => {
                only(b, &["type", "blocks"]) && self.blocks(&b["blocks"], depth + 1)
            }
            "divider" => only(b, &["type"]),
            "metric" => {
                only(b, &["type", "label", "value", "detail"])
                    && label(&b["label"])
                    && label(&b["value"])
                    && b.get("detail").is_none_or(label)
            }
            "chart" => {
                only(b, &["type", "label", "values", "labels"])
                    && label(&b["label"])
                    && b["values"].as_array().is_some_and(|a| {
                        (1..=64).contains(&a.len())
                            && a.iter().all(Value::is_number)
                            && b.get("labels").is_none_or(|s| {
                                s.as_array()
                                    .is_some_and(|l| l.len() == a.len() && l.iter().all(label))
                            })
                    })
            }
            "progress" => {
                only(b, &["type", "label", "value"])
                    && label(&b["label"])
                    && b["value"]
                        .as_f64()
                        .is_some_and(|v| (0.0..=1.0).contains(&v))
            }
            "button" => {
                let Some(key) = b["actionId"].as_str() else {
                    return false;
                };
                if self.quick.is_some_and(|q| q["actionId"] == key) || self.edits.contains_key(key)
                {
                    return false;
                }
                self.declared.insert(key);
                if b["disabled"] != true {
                    self.actions.insert(key);
                }
                only(
                    b,
                    &[
                        "type", "label", "actionId", "style", "confirm", "disabled", "tile",
                    ],
                ) && label(&b["label"])
                    && id(&b["actionId"])
                    && b.get("tile").is_none_or(|tile| {
                        only(
                            tile,
                            &[
                                "icon", "detail", "checked", "image", "mask", "edit", "move",
                                "order",
                            ],
                        ) && tile.get("order").is_none_or(|v| integer(v, 0, 1_000_000))
                            && tile
                                .get("move")
                                .is_none_or(|m| matches!(m.as_str(), Some("primary" | "secondary")))
                            && tile
                                .get("edit")
                                .is_none_or(|e| self.tile_edit(e, b["disabled"] != true))
                            && tile
                                .get("mask")
                                .is_none_or(|mask| tile.get("image").is_none() && valid_mask(mask))
                            && tile.get("icon").is_none_or(|v| text(v, 32))
                            && tile.get("detail").is_none_or(|v| text(v, 128))
                            && tile.get("checked").is_none_or(Value::is_boolean)
                            && tile
                                .get("image")
                                .is_none_or(|image| self.budget.image(image))
                    })
                    && b.get("confirm").is_none_or(label)
                    && b.get("disabled").is_none_or(Value::is_boolean)
                    && b.get("style").is_none_or(|s| {
                        matches!(s.as_str(), Some("primary" | "secondary" | "destructive"))
                    })
            }
            "link" => only(b, &["type", "label", "url"]) && label(&b["label"]) && https(&b["url"]),
            "input" => {
                only(
                    b,
                    &[
                        "type",
                        "id",
                        "label",
                        "placeholder",
                        "value",
                        "required",
                        "keyboard",
                        "lines",
                        "submitActionId",
                    ],
                ) && b
                    .get("submitActionId")
                    .is_none_or(|_| self.return_key.is_some_and(|first| std::ptr::eq(first, b)))
                    && b.get("keyboard").is_none_or(|v| {
                        matches!(
                            v.as_str(),
                            Some("text" | "email" | "number" | "decimal" | "phone")
                        )
                    })
                    && b.get("lines").is_none_or(|v| {
                        integer(
                            v,
                            1,
                            if b.get("submitActionId").is_some() {
                                1
                            } else {
                                8
                            },
                        )
                    })
                    && b.get("placeholder").is_none_or(label)
                    && b.get("required").is_none_or(Value::is_boolean)
                    && b.get("value").is_none_or(|v| {
                        v.as_str()
                            .is_some_and(|s| s.len() <= 4096 && !s.contains('\0'))
                    })
            }
            "choice" => {
                let Some(opts) = b["options"].as_array() else {
                    return false;
                };
                let mut ids = HashSet::new();
                only(b, &["type", "id", "label", "options", "value"])
                    && (1..=64).contains(&opts.len())
                    && opts.iter().all(|o| {
                        only(o, &["id", "label"])
                            && label(&o["label"])
                            && id(&o["id"])
                            && ids.insert(&o["id"])
                    })
                    && b.get("value").is_none_or(|v| ids.contains(v))
            }
            "toggle" => {
                only(b, &["type", "id", "label", "value"])
                    && b.get("value").is_none_or(Value::is_boolean)
            }
            _ => false,
        }
    }
}

fn integer(v: &Value, min: i64, max: i64) -> bool {
    v.as_i64().is_some_and(|n| (min..=max).contains(&n))
}

fn shape(s: &Value) -> bool {
    only(s, &["kind", "x", "y", "x2", "y2", "color", "thickness"])
        && matches!(s["kind"].as_str(), Some("box" | "oval" | "line"))
        && matches!(
            s["color"].as_str(),
            Some("ink" | "muted" | "accent" | "success" | "danger" | "surface")
        )
        && ["x", "y", "x2", "y2"]
            .iter()
            .all(|&k| integer(&s[k], 0, 1000))
        && s.get("thickness")
            .is_none_or(|v| s["kind"] == "line" && integer(v, 1, 12))
}

fn valid_range(b: &Value, value: i64) -> bool {
    let (Some(min), Some(max)) = (b["min"].as_i64(), b["max"].as_i64()) else {
        return false;
    };
    let Some(step) = b.get("step").map_or(Some(1), Value::as_i64) else {
        return false;
    };
    min >= -1_000_000
        && min < max
        && max <= 1_000_000
        && (min..=max).contains(&value)
        && (1..=1_000_000).contains(&step)
        && (max - min) % step == 0
        && (value - min) % step == 0
}

fn notice_key(v: &Value) -> bool {
    v.as_str()
        .and_then(|s| s.strip_prefix("notice:"))
        .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok_and(|id| id.to_string() == s))
}

pub(super) fn view_key(v: &Value) -> bool {
    id(v) && !notice_key(v)
}

pub(crate) fn valid_ui_notice(v: &Value) -> bool {
    only(
        v,
        &[
            "id",
            "surface",
            "title",
            "fallback",
            "blocks",
            "feedback",
            "noticeFor",
        ],
    ) && notice_key(&v["id"])
        && view_key(&v["noticeFor"])
        && v["surface"] == "message"
        && label(&v["title"])
        && label(&v["fallback"])
        && v["blocks"] == serde_json::json!([{"type":"text","text":v["fallback"]}])
        && v.get("feedback").is_none_or(valid_feedback)
}

pub(crate) fn valid_ui_view(v: &Value) -> bool {
    only(
        v,
        &[
            "id",
            "surface",
            "title",
            "fallback",
            "blocks",
            "open",
            "archive",
            "appOnly",
            "menu",
            "feedback",
            "cursor",
            "instanceOf",
            "feedbackOnly",
        ],
    ) && view_key(&v["id"])
        && v.get("feedbackOnly").is_none_or(|flag| {
            flag == true
                && v["surface"] == "keyboard"
                && v.get("feedback").is_some()
                && v.get("open").is_none()
                && v.get("menu").is_none()
                && v["blocks"]
                    .as_array()
                    .is_some_and(|list| list.len() == 1 && list[0]["type"] == "text")
        })
        && v.get("instanceOf")
            .is_none_or(|key| v["surface"] == "tab" && view_key(key) && v["id"] != *key)
        && v.get("cursor").is_none_or(|c| {
            v["surface"] == "tab"
                && c.as_i64()
                    .is_some_and(|n| (1..=9_007_199_254_740_991).contains(&n))
        })
        && matches!(v["surface"].as_str(), Some("tab" | "message" | "keyboard"))
        && label(&v["title"])
        && text(&v["fallback"], 4096)
        && v.get("appOnly")
            .is_none_or(|a| a == true && v["surface"] == "tab")
        && v.get("archive")
            .is_none_or(|a| a == true && v["surface"] == "message" && text(&v["fallback"], 4000))
        && v.get("open")
            .is_none_or(|o| o.is_boolean() && v["surface"] == "keyboard")
        && serde_json::to_vec(v).is_ok_and(|b| b.len() <= 48 * 1024)
        && v.get("feedback").is_none_or(valid_feedback)
        && scopes(v, None)
}

fn valid_feedback(f: &Value) -> bool {
    only(f, &["kind", "requestId", "text", "selectViewId"])
        && f.get("selectViewId").is_none_or(view_key)
        && matches!(f["kind"].as_str(), Some("toast" | "error" | "alert"))
        && label(&f["text"])
        && f["requestId"]
            .as_str()
            .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok_and(|id| id.to_string() == s))
}

pub(crate) fn requires_tiles(v: &Value) -> bool {
    fn uses(blocks: &Value) -> bool {
        blocks.as_array().is_some_and(|items| {
            items.iter().any(|item| {
                item.get("tile").is_some() || item.get("browse").is_some() || uses(&item["blocks"])
            })
        })
    }
    uses(&v["blocks"])
        || v["menu"]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| uses(&item["blocks"])))
}

pub(crate) fn requires_activity(v: &Value) -> bool {
    fn segments(blocks: &Value) -> bool {
        blocks.as_array().is_some_and(|items| {
            items.iter().any(|b| {
                b["type"] == "segments" || b.get("newSince").is_some() || segments(&b["blocks"])
            })
        })
    }
    v.get("cursor").is_some()
        || v.get("noticeFor").is_some()
        || segments(&v["blocks"])
        || v["menu"]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| segments(&item["blocks"])))
}

pub(super) fn allowed(v: &Value, a: &super::Invoke) -> bool {
    scopes(v, Some(a))
}

pub(crate) fn requires_controls(v: &Value) -> bool {
    fn controls(blocks: &Value) -> bool {
        blocks.as_array().is_some_and(|items| {
            items.iter().any(|b| {
                matches!(
                    b["type"].as_str(),
                    Some("panel" | "range" | "intent" | "when" | "drawing")
                ) || b.get("collection").is_some()
                    || b.get("lines").is_some()
                    || b.get("keyboard").is_some()
                    || b["tile"].get("move").is_some()
                    || b["tile"].get("order").is_some()
                    || controls(&b["blocks"])
                    || (b["type"] == "segments" && controls(&b["options"]))
            })
        })
    }
    controls(&v["blocks"]) || controls(&v["menu"])
}

pub(crate) fn requires_apps(v: &Value) -> bool {
    fn media(blocks: &Value) -> bool {
        blocks.as_array().is_some_and(|items| {
            items.iter().any(|b| {
                matches!(b["type"].as_str(), Some("image" | "article")) || media(&b["blocks"])
            })
        })
    }
    v.get("menu").is_some()
        || v.get("feedback").is_some()
        || media(&v["blocks"])
        || requires_controls(v)
}

fn scopes(v: &Value, invoke: Option<&super::Invoke>) -> bool {
    let mut form = Form {
        tab_body: v["surface"] == "tab",
        ..Default::default()
    };
    form.budget.stored = invoke.is_some();
    form.cursor = v["cursor"].as_i64().unwrap_or_default();
    if v["surface"] == "tab" && v["blocks"][0]["type"] == "quickAdd" {
        form.quick = Some(&v["blocks"][0]);
    }
    if v["surface"] == "tab"
        && let Some(list) = v["blocks"].as_array()
        && let Some(input) = list.iter().find(|b| b.get("submitActionId").is_some())
    {
        let key = &input["submitActionId"];
        // Return may only trigger an ordinary enabled button in this form.
        if !id(key)
            || !list.iter().any(|b| {
                b["type"] == "button"
                    && b["actionId"] == *key
                    && b["disabled"] != true
                    && b.get("confirm").is_none()
                    && b["style"] != "destructive"
            })
        {
            return false;
        }
        form.return_key = Some(input);
    }
    if !form.blocks(&v["blocks"], 1) {
        return false;
    }
    let mut matched = invoke.is_none_or(|a| {
        if let Some(&(field, enabled)) = form.edits.get(a.action_id.as_str()) {
            return enabled
                && a.fields.len() == 1
                && a.fields.get(field).is_some_and(|s| submitted_line(s));
        }
        if let Some(q) = form.quick
            && q["actionId"] == a.action_id
        {
            return a.fields.len() == 1
                && q["field"]
                    .as_str()
                    .and_then(|key| a.fields.get(key))
                    .is_some_and(|s| submitted_line(s));
        }
        accepts(&form, a)
    });
    form.quick = None;
    form.tab_body = false;
    let Some(menu) = v.get("menu") else {
        return matched;
    };
    let Some(items) = menu.as_array() else {
        return false;
    };
    if v["surface"] != "tab" || !(1..=8).contains(&items.len()) {
        return false;
    }
    let mut taken = std::mem::take(&mut form.declared);
    let mut labels = HashSet::new();
    for item in items {
        if !label(&item["label"])
            || !labels.insert(item["label"].as_str().unwrap_or_default().trim())
        {
            return false;
        }
        if let Some(blocks) = item.get("blocks") {
            form.fields.clear();
            form.actions.clear();
            if !only(item, &["label", "blocks"])
                || !form.blocks(blocks, 1)
                || !form.declared.drain().all(|key| taken.insert(key))
            {
                return false;
            }
            matched |= invoke.is_some_and(|a| accepts(&form, a));
            continue;
        }
        let Some(key) = item["actionId"].as_str() else {
            return false;
        };
        if !only(
            item,
            &["label", "actionId", "prompt", "confirm", "destructive"],
        ) || !id(&item["actionId"])
            || !taken.insert(key)
            || item.get("destructive").is_some_and(|d| !d.is_boolean())
            || item.get("confirm").is_some_and(|s| !label(s))
        {
            return false;
        }
        let action = invoke.filter(|a| a.action_id == key);
        if let Some(p) = item.get("prompt") {
            if item.get("confirm").is_some()
                || !only(
                    p,
                    &[
                        "title",
                        "label",
                        "field",
                        "submit",
                        "placeholder",
                        "allowEmpty",
                    ],
                )
                || p.get("allowEmpty")
                    .is_some_and(|flag| flag != true || !label(&p["placeholder"]))
                || !label(&p["title"])
                || !label(&p["label"])
                || !label(&p["submit"])
                || !id(&p["field"])
                || p.get("placeholder").is_some_and(|s| !label(s))
            {
                return false;
            }
            matched |= action.is_some_and(|a| {
                a.fields.len() == 1
                    && p["field"]
                        .as_str()
                        .and_then(|field| a.fields.get(field))
                        .is_some_and(|s| {
                            (p["allowEmpty"] == true || !s.is_empty())
                                && s.trim() == s
                                && s.len() <= 4096
                                && !s.contains('\0')
                        })
            });
        } else {
            matched |= action.is_some_and(|a| a.fields.is_empty());
        }
    }
    matched
}

fn accepts(form: &Form<'_>, a: &super::Invoke) -> bool {
    form.actions.contains(a.action_id.as_str())
        && a.fields
            .keys()
            .all(|k| form.fields.contains_key(k.as_str()))
        && form.fields.iter().all(|(id, b)| {
            let Some(s) = a.fields.get(*id) else {
                return b["required"] != true;
            };
            match b["type"].as_str() {
                Some("toggle") => matches!(s.as_str(), "true" | "false"),
                Some("range") => s
                    .parse::<i64>()
                    .is_ok_and(|n| n.to_string() == *s && valid_range(b, n)),
                Some("choice") => b["options"]
                    .as_array()
                    .is_some_and(|opts| opts.iter().any(|o| o["id"] == s.as_str())),
                Some("input") => {
                    s.len() <= 4096
                        && !s.contains('\0')
                        && (b["required"] != true || !s.trim().is_empty())
                }
                _ => false,
            }
        })
}
