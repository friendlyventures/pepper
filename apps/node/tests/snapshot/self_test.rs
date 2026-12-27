// Exercise a snapshot with existing messages, one unaffected group, a paired
// device and a WAL. The fixture never reads an operator-provided snapshot.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires isolated operator container"]
async fn synthetic_snapshot() -> Result<()> {
    require_isolation()?;
    let root = tempfile::tempdir_in("/data")?;
    let source = root.path().join("fixture");
    let work = root.path().join("copy");
    fs::create_dir(&work)?;
    fs::set_permissions(&work, fs::Permissions::from_mode(0o700))?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let (node, public, actor, _key) = owner(&source, &relay, "Fixture").await?;
    let id = actor.link.remote_id();
    actor.send(&id.to_string(), "Preserve", 200).await?;
    let group = actor
        .call(
            GROUP,
            json!({"action":"create","title":"Keep","members":[]}),
            200,
        )
        .await?;
    bot_acceptance::post(
        &actor,
        group["id"].as_str().context("id")?,
        "Keep",
        json!({}),
    )
    .await?;
    drop((node, public, actor));
    ensure!(source.join("node.sqlite-wal").is_file());
    copy_snapshot(&source, &work)?;
    let mismatch = verify_snapshot(&work, iroh::SecretKey::generate().public()).await;
    ensure!(mismatch.unwrap_err().to_string() == "snapshot does not match active owner");
    verify_snapshot(&work, id).await?;
    ensure!(crate::Store::open(&source, None)?.devices()?.len() == 1);
    Ok(())
}
