use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn foreground_presence_is_per_device_and_contact_only() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_first, public, phone, key) = owner(&a, &relay, "Alice").await?;
    let (_second, _, remote, _) = owner(&b, &relay, "Bob").await?;
    let desktop = public.recover(&relay, &key, &phone).await?;
    let local = member(&public, &phone, &relay, "Sam").await?;
    let outsider = member(&public, &phone, &relay, "Kim").await?;
    pair(&a, &phone, &b, &remote)?;

    const PATH: &str = "/v1/presence";
    let active = json!({"active":true});
    let away = json!({"active":false});
    public.call(PATH, active.clone(), 401).await?;
    assert_eq!(page(&remote, false, 0).await?["online"], json!([]));
    phone.call(PATH, active.clone(), 200).await?;
    desktop.call(PATH, active.clone(), 200).await?;
    let alice = json!([phone.link.remote_id()]);
    for contact in [&remote, &local] {
        let p = wait_for(contact, false, 0, |p| p["online"] == alice).await?;
        assert_eq!(p["messages"], json!([]));
        assert_eq!(p["typing"], json!([]));
        assert_eq!(p["unreadCount"], 0);
    }
    // Sam and Kim share a host but are not contacts. Background desktop
    // sync cannot cancel Alice's foreground phone or prolong her lease.
    local.call(PATH, active, 200).await?;
    desktop.call(PATH, away.clone(), 200).await?;
    wait_for(&phone, false, 0, |p| {
        p["online"] == json!([local.link.remote_id()])
    })
    .await?;
    assert_eq!(page(&outsider, false, 0).await?["online"], alice);
    assert_eq!(page(&remote, false, 0).await?["online"], alice);
    phone.call(PATH, away, 200).await?;
    page(&desktop, false, 0).await?;
    for contact in [&local, &remote, &outsider] {
        wait_for(contact, false, 0, |p| p["online"] == json!([])).await?;
    }
    Ok(())
}
