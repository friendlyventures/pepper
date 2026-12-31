//! The same validator runs on publication and on untrusted replicated views.
//! No HTML, executable code, client-selected callbacks, or arbitrary destinations.
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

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
struct Form<'a> {
    count: usize,
    fields: BTreeMap<&'a str, &'a Value>,
    actions: HashSet<&'a str>,
}

impl<'a> Form<'a> {
    fn blocks(&mut self, blocks: &'a Value, depth: usize) -> bool {
        let Some(list) = blocks.as_array() else {
            return false;
        };
        self.count += list.len();
        depth <= 4
            && !list.is_empty()
            && self.count <= 128
            && list.iter().all(|b| self.block(b, depth))
    }

    fn block(&mut self, b: &'a Value, depth: usize) -> bool {
        let Some(kind) = b["type"].as_str() else {
            return false;
        };
        if matches!(kind, "choice" | "input" | "toggle") {
            let Some(key) = b["id"].as_str() else {
                return false;
            };
            if !id(&b["id"]) || !label(&b["label"]) || self.fields.insert(key, b).is_some() {
                return false;
            }
        }
        match kind {
            "text" => {
                only(b, &["type", "text", "style"])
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
                if b["disabled"] != true {
                    self.actions.insert(key);
                }
                only(
                    b,
                    &["type", "label", "actionId", "style", "confirm", "disabled"],
                ) && label(&b["label"])
                    && id(&b["actionId"])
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
                    &["type", "id", "label", "placeholder", "value", "required"],
                ) && b.get("placeholder").is_none_or(label)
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

pub(crate) fn valid_ui_view(v: &Value) -> bool {
    only(
        v,
        &[
            "id", "surface", "title", "fallback", "blocks", "open", "archive", "appOnly",
        ],
    ) && id(&v["id"])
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
        && Form::default().blocks(&v["blocks"], 1)
}

pub(super) fn allowed(v: &Value, a: &super::Invoke) -> bool {
    let mut form = Form::default();
    form.blocks(&v["blocks"], 1)
        && form.actions.contains(a.action_id.as_str())
        && a.fields
            .keys()
            .all(|k| form.fields.contains_key(k.as_str()))
        && form.fields.iter().all(|(id, b)| {
            let Some(s) = a.fields.get(*id) else {
                return b["required"] != true;
            };
            match b["type"].as_str() {
                Some("toggle") => matches!(s.as_str(), "true" | "false"),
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
