use super::*;
use crate::store::Store;

async fn call(db: &Shared, token: &str, body: Value) -> Result<Value> {
    let frame = json!({"path":"/v1/calls","token":token,"body":body});
    Ok(serde_json::from_slice(
        &reply(db.clone(), &serde_json::to_vec(&frame)?).await?,
    )?)
}

#[tokio::test]
async fn first_answer_and_device_scoped_exchange() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let a = Store::open(&dir.path().join("a"), Some("Alice"))?;
    let mut b = Store::open(&dir.path().join("b"), Some("Bob"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    let (phone, sibling) = (a.test_device()?, a.test_device()?);
    let (tablet, desktop) = (b.test_device()?, b.test_device()?);
    let mut wake = b.subscribe(&desktop)?;
    assert_eq!(serde_json::to_value(a.sync(0)?)?["callsVersion"], 1);
    a.peer(bob, "Bob")?;
    let a = Shared::new(a);
    b.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    let sync = json!({"action":"sync"});
    let id = Uuid::new_v4();
    let invite = json!({"action":"invite","id":id,"peer":bob});
    let accept = json!({"action":"accept","id":id});
    let signal =
        json!({"action":"signal","id":id,"generation":1,"data":"address-for-accepted-device"});
    assert_eq!(call(&a, &tablet, sync.clone()).await?["status"], 401);
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    assert_eq!(call(&b, &tablet, sync.clone()).await?["status"], 200);
    assert_eq!(call(&a, &phone, invite.clone()).await?["status"], 409);
    b.run(move |s| s.peer(alice, "Alice")).await?;
    assert_eq!(
        call(&a, &phone, sync.clone()).await?["body"]["peers"],
        json!([bob.to_string()])
    );
    wake.borrow_and_update();
    let outgoing = call(&a, &phone, invite.clone()).await?;
    assert_eq!(outgoing["body"]["active"]["state"], "ringing", "{outgoing}");
    assert!(wake.has_changed()?);
    assert_eq!(call(&a, &phone, invite.clone()).await?, outgoing);
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, &desktop, sync.clone()).await?["body"]["active"]["peer"],
        alice.to_string()
    );
    wake.borrow_and_update();
    let (one, two) = tokio::try_join!(
        call(&b, &tablet, accept.clone()),
        call(&b, &desktop, accept.clone())
    )?;
    let (winner, loser) = if one["status"] == 200 {
        (&tablet, &desktop)
    } else {
        (&desktop, &tablet)
    };
    assert_ne!(one["status"], two["status"]);
    assert!(wake.has_changed()?);
    assert_eq!(call(&b, loser, accept.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, winner, accept).await?["body"]["active"]["state"],
        "connected"
    );
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 200);
    assert_eq!(call(&a, &phone, signal.clone()).await?["status"], 200);
    assert_eq!(call(&a, &sibling, signal.clone()).await?["status"], 409);
    assert_eq!(
        call(&b, loser, sync.clone()).await?["body"]["active"],
        Value::Null
    );
    let answered = call(&b, winner, sync.clone()).await?;
    assert_eq!(answered["body"]["active"]["signal"]["data"], signal["data"]);
    let end = json!({"action":"end","id":id});
    assert_eq!(call(&a, &sibling, end.clone()).await?["status"], 409);
    assert_eq!(call(&a, &phone, end.clone()).await?["status"], 200);
    assert_eq!(call(&a, &phone, end).await?["status"], 200);
    assert!(call(&a, &phone, invite).await?["body"]["active"].is_null());
    let archive = call(&b, loser, sync.clone()).await?;
    assert_eq!(archive["body"]["history"].as_array().unwrap().len(), 1);
    assert_eq!(archive["body"]["history"][0]["outcome"], "completed");
    assert!(!archive.to_string().contains("address-for-accepted-device"));
    assert!(b.run(|s| Ok(s.sync(0)?.messages.is_empty())).await?);
    Ok(())
}
