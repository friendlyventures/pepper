use serde_json::{Value, json};
use std::{
    io::Write,
    process::{Command, Stdio},
};

#[test]
fn rejects_bad_frames_without_echoing_secrets_or_losing_the_next_request() {
    let mut helper = Command::new(env!("CARGO_BIN_EXE_pepper-transport"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = helper.stdin.take().unwrap();
    writeln!(input, "{}", "x".repeat(6 * 1024 * 1024)).unwrap();
    writeln!(input, "malformed confidential").unwrap();
    writeln!(
        input,
        "{}",
        json!({"id": 7, "op": "request", "endpoint": "bad", "payload": "confidential"})
    )
    .unwrap();
    writeln!(
        input,
        "{}",
        json!({"id": 8, "op": "preview", "payload": "https://example.com/invite/confidential"})
    )
    .unwrap();
    for (id, payload) in [(9, "confidential"), (10, "")] {
        writeln!(
            input,
            "{}",
            json!({"id": id, "op": "networkChange", "payload": payload})
        )
        .unwrap();
    }
    drop(input);

    let output = helper.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(!stdout.contains("confidential"));
    let replies: Vec<Value> = stdout
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(replies.len(), 6);
    assert!(
        replies[..2]
            .iter()
            .all(|r| r["id"].is_null() && r["error"].is_string())
    );
    assert!(
        replies
            .iter()
            .any(|r| r["id"] == 7 && r["error"].is_string())
    );
    assert!(replies.contains(&json!({"id": 8, "value": "null"})));
    assert!(
        replies
            .iter()
            .any(|r| r["id"] == 9 && r["error"].is_string())
    );
    assert!(replies.contains(&json!({"id": 10, "value": "ok"})));
}
