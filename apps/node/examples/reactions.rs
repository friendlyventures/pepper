//! Refresh the shared reaction picker after upgrading the node's emoji data.
//! From apps/node run `cargo run --locked --example reactions`.

use emojis::{Emoji, Group::*};
use serde_json::json;
use std::{fs, path::Path};

// Informal reaction names that aren't covered by a Unicode name or shortcode.
fn aliases(glyph: &str) -> &'static str {
    match glyph {
        "❤️" => "love",
        "💔" => "heartbreak",
        "👍" => "like yes agree approve",
        "👎" => "dislike no disagree disapprove",
        "😁" | "😀" | "😊" | "😃" | "😄" => "happy smile",
        "🎉" => "celebrate celebration congrats congratulations birthday",
        "🤯" => "mind blown mindblown wow",
        "💯" => "perfect agree",
        "😂" => "lol laugh laughing funny",
        "🤣" => "laugh funny",
        "😍" | "🥰" => "love",
        "😘" => "kiss love",
        "🤗" => "hug hugs",
        "🥹" => "touched grateful",
        "😢" | "😭" => "sad tears",
        "😮" | "😲" => "wow surprised",
        "😱" => "shock scared",
        "😡" | "😠" => "angry mad",
        "😎" => "cool",
        "🫡" => "salute",
        "🥳" => "birthday celebrate",
        "🙏" => "thanks thank you please prayer",
        "👏" => "applause bravo congrats",
        "🙌" => "hooray yay celebrate",
        "🤝" => "deal agree",
        "👋" => "hello hi bye",
        "🔥" => "hot lit",
        "✅" => "yes done success approved",
        "❌" => "no wrong cancel",
        "👀" => "look watching",
        "💡" => "idea",
        _ => "",
    }
}

fn keywords(emoji: &Emoji) -> String {
    let mut words = Vec::new();
    for term in std::iter::once(emoji.name())
        .chain(emoji.shortcodes())
        .chain([aliases(emoji.as_str())])
    {
        // "-1" is the thumbs-down shortcode. Other hyphens separate words.
        if term == "-1" {
            words.push(term);
            continue;
        }
        for word in term.split(|c: char| !c.is_alphanumeric() && c != '+') {
            if !word.is_empty() && !words.contains(&word) {
                words.push(word);
            }
        }
    }
    words.join(" ").to_lowercase()
}

fn catalog() -> String {
    let mut rows = Vec::new();
    for group in emojis::Group::iter() {
        let name = match group {
            SmileysAndEmotion => "Smileys",
            PeopleAndBody => "People",
            AnimalsAndNature => "Nature",
            FoodAndDrink => "Food",
            TravelAndPlaces => "Travel",
            Activities => "Activities",
            Objects => "Objects",
            Symbols => "Symbols",
            Flags => "Flags",
        };
        // Keep each name and its glyph aligned even when the catalog changes.
        let (emoji, keywords): (Vec<_>, Vec<_>) =
            group.emojis().map(|e| (e.as_str(), keywords(e))).unzip();
        rows.push(json!({ "name": name, "emoji": emoji, "keywords": keywords }).to_string());
    }
    format!("[\n{}\n]\n", rows.join(",\n"))
}

fn catalog_path() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../mobile/modules/pepper-actions/ios/resources/reactions.json")
}

fn main() -> anyhow::Result<()> {
    fs::write(catalog_path(), catalog())?;
    Ok(())
}

#[test]
fn bundled_picker_matches_node_emoji_and_aliases() {
    assert!(
        fs::read_to_string(catalog_path()).unwrap() == catalog(),
        "Run cargo run --locked --example reactions to refresh the bundled catalog"
    );
}
