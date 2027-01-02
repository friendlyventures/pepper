use super::super::Invoke;
use super::*;
use serde_json::json;

fn tab(blocks: Value) -> Value {
    json!({"id":"demo","surface":"tab","title":"Studio","fallback":"Studio","blocks":blocks})
}

fn invoke(value: &str) -> Invoke {
    Invoke {
        id: "demo".into(),
        revision: 1,
        request_id: uuid::Uuid::nil(),
        action_id: "apply".into(),
        fields: BTreeMap::from([("level".into(), value.into())]),
    }
}

#[test]
fn collection_pin_only_from_the_leading_tab_search() {
    let pin = "ab90".repeat(16);
    let mut v = tab(json!([
        {"type":"quickAdd","id":"search","field":"query","actionId":"add","allowCustom":true,
         "placeholder":"Find","options":[],"recent":[],
         "collection":{"pack":pin,"quantity":"count","moves":true,"secondaryCaption":"Done","descriptions":true}},
        {"type":"button","label":"Review","actionId":"review","tile":{"move":"primary","order":0}}
    ]));
    assert!(valid_ui_view(&v) && requires_controls(&v) && requires_apps(&v));
    assert_eq!(app_pack_hash(&v), Some(pin.as_str()));
    for invalid in [
        json!({}),
        json!(null),
        json!({"pack":pin.to_uppercase()}),
        json!({"pack":"0".repeat(63)}),
        json!({"pack":null}),
        json!({"url":"file:///tmp/data"}),
        json!({"quantity":"__proto__"}),
        json!({"secondaryCaption":"Done"}),
        json!({"moves":false}),
        json!({"descriptions":1}),
    ] {
        let mut bad = v.clone();
        bad["blocks"][0]["collection"] = invalid;
        assert!(!valid_ui_view(&bad));
        assert!(app_pack_hash(&bad).is_none());
    }
    for tile in [
        json!({"move":"undo"}),
        json!({"order":1.5}),
        json!({"order":-1}),
        json!({"order":1000001}),
    ] {
        let mut bad = v.clone();
        bad["blocks"][1]["tile"] = tile;
        assert!(!valid_ui_view(&bad));
    }
    v["surface"] = json!("message");
    assert!(!valid_ui_view(&v) && app_pack_hash(&v).is_none());
    v["surface"] = json!("tab");
    v["blocks"].as_array_mut().unwrap().swap(0, 1);
    assert!(!valid_ui_view(&v) && app_pack_hash(&v).is_none());
}

#[test]
fn tile_order_is_optional_presentation_metadata() {
    let mut v = tab(json!([{"type":"button","label":"Apply","actionId":"apply","tile":{}}]));
    assert!(valid_ui_view(&v) && !requires_controls(&v));
    let mut action = invoke("0");
    action.fields.clear();
    for order in [0, 42, 1_000_000] {
        v["blocks"][0]["tile"]["order"] = json!(order);
        assert!(valid_ui_view(&v) && requires_controls(&v));
        assert!(allowed(&v, &action));
    }
    action.fields.insert("order".into(), "42".into());
    assert!(!allowed(&v, &action));
    v["blocks"][0]["tile"]["order"] = Value::Null;
    assert!(!valid_ui_view(&v));
}

#[test]
fn ranges_validate_defaults_and_submitted_decimal_values() {
    let range = json!({"type":"range","label":"Level","id":"level","min":-4,"max":6,"step":2,"value":0,"unit":"dB"});
    let v = tab(json!([
        {"type":"panel","direction":"row","gap":0,"radius":32,"padding":4,"motion":"rise","tone":"card","blocks":[range]},
        {"type":"button","label":"Apply","actionId":"apply"}
    ]));
    assert!(valid_ui_view(&v));
    for s in ["-4", "0", "2", "6"] {
        assert!(allowed(&v, &invoke(s)));
    }
    for s in [
        "-6",
        "8",
        "3",
        "2.0",
        "2e0",
        "+2",
        "-0",
        "02",
        " 2",
        "",
        "9223372036854775807",
    ] {
        assert!(!allowed(&v, &invoke(s)));
    }
    for (key, bad) in [
        ("step", json!(0)),
        ("step", json!(null)),
        ("max", json!(5)),
        ("value", json!(-3)),
        ("min", json!(i64::MIN)),
        ("max", json!(i64::MAX)),
        ("value", json!(7)),
        ("unit", json!("é".repeat(17))),
    ] {
        let mut invalid = v.clone();
        invalid["blocks"][0]["blocks"][0][key] = bad;
        assert!(!valid_ui_view(&invalid));
    }
    assert!(!valid_ui_view(&tab(json!([range, range]))));
    assert!(!valid_ui_view(&tab(
        json!([{"type":"section","label":"Options","blocks":[range]}])
    )));
}

#[test]
fn conditional_content_cannot_grant_actions_or_hide_fields() {
    let when = json!({"type":"when","field":"level","equals":"0","blocks":[
        {"type":"panel","blocks":[{"type":"text","text":"Silent"}]}
    ]});
    let intent = json!({"type":"intent","kind":"share","text":"Summary","label":"Share"});
    let mut v = tab(json!([when, intent]));
    assert!(valid_ui_view(&v));
    for hidden in [
        json!({"type":"button","actionId":"apply","label":"Apply"}),
        json!({"type":"toggle","id":"level","label":"Level"}),
        json!({"type":"range","id":"level","label":"Level","min":0,"max":5,"value":1}),
        intent,
    ] {
        v["blocks"][0]["blocks"][0]["blocks"][0] = hidden;
        assert!(!valid_ui_view(&v));
        assert!(!allowed(&v, &invoke("1")));
    }
    assert!(!valid_ui_view(&tab(
        json!([{"type":"intent","kind":"open","label":"Open","text":"link"}])
    )));
}

#[test]
fn drawings_and_panels_obey_limits_inside_segments_and_menu() {
    let line = json!({"kind":"line","x":0,"x2":1000,"y":1000,"y2":0,"color":"ink","thickness":12});
    let drawing = json!({"type":"drawing","height":400,"label":"Path","shapes":[line]});
    let mut v = tab(json!([{"type":"segments","id":"preview","options":[
        {"id":"a","label":"Preview","blocks":[drawing]},
        {"id":"b","label":"Caption","blocks":[{"type":"text","text":"Path"}]}
    ]}]));
    assert!(valid_ui_view(&v) && requires_controls(&v));
    for (key, value) in [
        ("kind", json!("box")),
        ("x2", json!(1001)),
        ("y", json!(0.5)),
        ("color", json!("#000")),
        ("thickness", json!(13)),
        ("onTap", json!("apply")),
    ] {
        let mut bad = v.clone();
        bad["blocks"][0]["options"][0]["blocks"][0]["shapes"][0][key] = value;
        assert!(!valid_ui_view(&bad));
    }
    v["blocks"][0]["options"][0]["blocks"][0]["shapes"] = json!(vec![line; 49]);
    assert!(!valid_ui_view(&v));
    v = tab(json!([{"type":"divider"}]));
    assert!(!requires_controls(&v));
    v["menu"] = json!([{"label":"Preview","blocks":[{"type":"panel","blocks":[drawing]}]}]);
    assert!(valid_ui_view(&v) && requires_controls(&v));
    for (key, value) in [
        ("gap", json!(33)),
        ("motion", json!("script")),
        ("padding", json!(null)),
    ] {
        let mut bad = v.clone();
        bad["menu"][0]["blocks"][0][key] = value;
        assert!(!valid_ui_view(&bad));
    }
}

#[test]
fn multiline_input_does_not_dispatch_return() {
    let mut v = tab(json!([
        {"type":"input","label":"Name","id":"name","keyboard":"text","lines":1,"submitActionId":"apply"},
        {"type":"button","label":"Apply","actionId":"apply"}
    ]));
    assert!(valid_ui_view(&v) && requires_controls(&v));
    v["blocks"][0]["lines"] = json!(2);
    assert!(!valid_ui_view(&v));
    v["blocks"][0]
        .as_object_mut()
        .unwrap()
        .remove("submitActionId");
    assert!(valid_ui_view(&v));
    v["blocks"][0]["keyboard"] = json!("other");
    assert!(!valid_ui_view(&v));
}

#[test]
fn pack_references_are_local_and_allow_forward_links() {
    let pack = json!({
        "version":1, "art":{"dot":STANDARD.encode([63u8;225])},
        "rows":[{"id":"b","label":"Bass","aliases":["Low"],"related":["a"],"tile":"pair","group":"rack","art":"dot","rank":0},
                {"id":"a","label":"Amplifier"}],
        "policy":{"initials":{"B":"dot"},"artAliases":{"Sound":"dot"},"units":["dB"]}
    });
    let valid = |v: &Value| valid_app_pack(&serde_json::to_vec(v).unwrap());
    assert!(valid(&pack));
    for (path, bad) in [
        ("/version", json!(2)),
        ("/rows/1/id", json!("b")),
        ("/rows/1/id", json!("constructor")),
        ("/rows/0/related", json!(["missing"])),
        ("/rows/0/aliases", json!(vec!["a"; 33])),
        ("/rows/0/art", json!("missing")),
        ("/rows/0/label", json!("é".repeat(49))),
        ("/rows/0/label", json!("x\nx")),
        ("/rows/0/rank", json!(1000001)),
        ("/rows/0/group", json!("bad key")),
        ("/art/dot", json!("invalid")),
        ("/policy/initials", json!({"bc":"dot"})),
        ("/policy/artAliases", json!({"Sound":"bad"})),
        ("/policy/units", json!(vec!["x"; 257])),
        ("/policy", json!({"code":"run"})),
        ("/policy", Value::Null),
    ] {
        let mut invalid = pack.clone();
        *invalid.pointer_mut(path).unwrap() = bad;
        assert!(!valid(&invalid), "{path}");
    }
}

#[test]
fn pack_limits_are_inclusive_and_apply_before_decoding() {
    assert!(!valid_app_pack(&[0xff]));
    assert!(!valid_app_pack(br#"{"version":1,"rows":[]}"#));
    let rows: Vec<_> = (0..8192)
        .map(|i| json!({"id":i.to_string(),"label":"Track"}))
        .collect();
    let mut pack = json!({"version":1,"rows":rows});
    let mut bytes = serde_json::to_vec(&pack).unwrap();
    bytes.resize(4 * 1024 * 1024, b' ');
    assert!(valid_app_pack(&bytes));
    bytes.push(b' ');
    assert!(!valid_app_pack(&bytes));
    pack["rows"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","label":"Track"}));
    assert!(!valid_app_pack(&serde_json::to_vec(&pack).unwrap()));
}
