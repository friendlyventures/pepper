use super::*;
use std::fs;

#[tokio::test(start_paused = true)]
async fn replay_transcripts() {
    let fixtures = fs::read("../../../docs/bots/v1/fixtures/exchange.json")
        .or_else(|_| fs::read("../../fixtures/exchange.json"))
        .expect("Place fixtures/exchange.json beside examples/");
    let fixture: Value = serde_json::from_slice(&fixtures).unwrap();
    for scenario in fixture["scenarios"].as_array().unwrap() {
        for steps in scenario["sessions"].as_array().unwrap() {
            let (client, node) = tokio::io::duplex(512);
            let (input, out) = tokio::io::split(client);
            let mode = match (
                scenario["destinationId"].as_str(),
                scenario["groupOnly"].as_str(),
            ) {
                (Some(id), None) => Mode::Post(id.to_owned()),
                (None, Some(id)) => Mode::GroupOnly(id.to_owned()),
                (None, None) if scenario["reactions"] == true => Mode::WithReactions,
                (None, None) => Mode::Replies,
                _ => panic!("Choose only one mode"),
            };
            let task =
                tokio::spawn(async move { session("pepper_demo_only_1", &mode, input, out).await });
            let (rx, mut tx) = tokio::io::split(node);
            let mut reader = BufReader::new(rx);
            for step in steps.as_array().unwrap() {
                if let Some(frame) = step.get("node") {
                    for byte in format!("{frame}\n").bytes() {
                        tx.write_all(&[byte]).await.unwrap();
                        tokio::task::yield_now().await;
                    }
                } else {
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    assert_eq!(
                        serde_json::from_str::<Value>(&line).unwrap(),
                        step["client"]
                    );
                }
            }
            drop((reader, tx));
            let result = task.await.unwrap();
            if steps.as_array().unwrap().last().unwrap()["node"]["type"] == "posted" {
                result.unwrap();
                continue;
            }
            let failure = result.unwrap_err();
            match scenario["name"].as_str().unwrap() {
                "revoked" | "removed" | "revoked-destination" => {
                    assert!(matches!(failure, Stop(_)))
                }
                "busy" => assert!(matches!(failure, Retry(_))),
                _ => assert_eq!(failure, LOST),
            }
        }
    }
}

#[tokio::test]
async fn coalesced_frames_and_wrong_confirmation() {
    let mut output = Vec::new();
    let input = concat!(
        "{\"type\":\"ready\",\"botId\":\"bot1\",\"capabilities\":[\"reply\",\"ack\"]}\n",
        "{\"type\":\"event\",\"kind\":\"dm\",\"eventId\":\"e\",\"chatId\":\"c\",\"senderId\":\"u\",\"messageId\":\"m\",\"text\":\"hello\"}\n",
        "{\"type\":\"replied\",\"eventId\":\"other\",\"requestId\":\"wrong\"}\n"
    );
    assert_eq!(
        session("demo", &Mode::Replies, input.as_bytes(), &mut output).await,
        Err(INVALID)
    );
    assert_eq!(output.iter().filter(|b| **b == b'\n').count(), 2); // Auth and reply only.
}

#[tokio::test]
async fn post_fails_closed_on_legacy_node_or_wrong_destination() {
    let destination = "cng_0123456789abcdef0123456789abcdef";
    for enabled in [false, true] {
        let mut caps = vec!["reply", "ack"];
        if enabled {
            caps.push("post");
        }
        let ready = json!({"type":"ready","botId":"bot1","capabilities":caps});
        let posted = json!({"type":"posted","destinationId":"cng_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","requestId":POST_ID});
        let input = format!("{ready}\n{posted}\n");
        let mut output = Vec::new();
        let result = session(
            "demo",
            &Mode::Post(destination.to_owned()),
            input.as_bytes(),
            &mut output,
        )
        .await;
        assert!(matches!(result, Err(Stop(_))));
        assert_eq!(
            output.iter().filter(|b| **b == b'\n').count(),
            if enabled { 2 } else { 1 }
        );
    }
}

#[test]
fn custom_relays_fail_closed() {
    assert_eq!(relays(None).unwrap().len(), 2);
    let custom = relays(Some("https://one.example/, https://two.example/")).unwrap();
    assert_eq!(custom.len(), 2);
    assert!(custom[0].as_str().starts_with("https://one.example"));
    assert!(custom[1].as_str().starts_with("https://two.example"));
    for bad in [
        "",
        "  ",
        "https://host/,",
        "https:///a",
        "http://host",
        "https://user@host",
        "https://host?a",
        "https://host#frag",
        "https://bad host",
        "https://relay:",
        "https://relay:0",
        "https://bad..relay",
        "https://example.org/%zz",
        "https://.",
    ] {
        assert!(relays(Some(bad)).is_none());
    }
}
