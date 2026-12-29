//! One disposable home, three real group members, and one unselected device.
//! The JS controllers only see the paired API responses, never device tokens.
use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the group controller and native workers in tests/calling/run.py"]
async fn group_voice() -> Result<()> {
    timeout(Duration::from_secs(90), exercise()).await?
}

async fn exercise() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    ensure!(addr.ip().is_loopback());
    let relay = format!("http://{addr}").parse()?;
    let (_node, public, alice, passkey) = owner(&dir.path().join("home"), &relay, "Alice").await?;
    let bob = member(&public, &alice, &relay, "Bob").await?;
    let carol = member(&public, &alice, &relay, "Carol").await?;
    let sibling = public.recover(&relay, &passkey, &alice).await?;
    let phones = [&alice, &bob, &carol, &sibling];
    let ids = [&alice, &bob, &carol].map(|p| p.link.remote_id());
    let created = alice
        .call(
            GROUP,
            json!({"action":"create","members":[ids[1],ids[2]]}),
            200,
        )
        .await?;
    let group = created["id"].as_str().context("group id")?;
    ensure!(group.starts_with("group:"));
    for p in [&bob, &carol] {
        wait_for(p, true, 0, |v| v["invitations"][0]["id"] == group).await?;
        p.call(
            GROUP,
            json!({"action":"respond","accept":true,"group":group}),
            200,
        )
        .await?;
    }
    let mut rosters = Vec::new();
    for p in phones {
        let page = wait_for(p, true, 0, |v| {
            v["groups"][0]["id"] == group
                && v["groups"][0]["group"]["members"]
                    .as_array()
                    .is_some_and(|people| {
                        people.len() == 3
                            && ids
                                .iter()
                                .all(|id| people.iter().any(|m| m["id"] == id.to_string()))
                    })
        })
        .await?;
        rosters.push(page["groups"][0]["group"]["members"].clone());
    }
    let id = Uuid::new_v4();
    let mut js = Audio::spawn(tokio::process::Command::new("node").arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tests/calling/group.mjs"
    )))?;
    let mut reply = json!({"ids":ids,"id":id,"group":group,"rosters":rosters});
    loop {
        let request: Value = serde_json::from_str(&js.ask(&reply.to_string()).await?)?;
        if request["done"] == true {
            break;
        }
        let phone = phones[request["device"].as_u64().context("device")? as usize];
        let cmd = &request["cmd"];
        reply = if cmd == "revision" {
            phone.call(SYNC, Value::Null, 200).await?["wakeRevision"].clone()
        } else {
            let status = if request["denied"] == true { 409 } else { 200 };
            phone.call(CALLS, cmd.clone(), status).await?
        };
    }
    drop(js.child.stdin.take());
    ensure!(js.child.wait().await?.success());
    for p in phones {
        let page = p
            .call(CALLS, json!({"action":"group","op":"sync"}), 200)
            .await?;
        let history = page["history"].as_array().context("group history")?;
        ensure!(page["active"].is_null() && history.len() == 2);
        ensure!(history[1]["id"] != id.to_string());
        let entry = &history[0];
        ensure!(
            entry["id"] == id.to_string()
                && entry["group"] == group
                && entry["outcome"] == "completed"
        );
        ensure!(!entry.to_string().contains("127.0.0.1") && entry.get("edges").is_none());
    }
    Ok(())
}
