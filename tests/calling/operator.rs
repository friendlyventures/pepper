// Test-crate entry point for a disposable, paired home. Pull in exactly the
// node's source, including the cfg(test) loopback-only listener. No production
// CLI option or installed binary can enable this fixture.
include!(concat!(env!("CARGO_MANIFEST_DIR"), "/src/main.rs"));

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "private fallback worker for tests/calling/run.py"]
async fn operator() -> Result<()> {
    use std::io::{self, Write};
    let mut input = String::new();
    io::stdin().read_line(&mut input)?;
    let setup: serde_json::Value = serde_json::from_str(&input)?;
    let relay: SocketAddr = setup["relay"].as_str().unwrap().parse()?;
    ensure!(relay.ip().is_loopback());
    let relays = pepper_relays::Relays::configured(vec![format!("http://{relay}").parse()?])
        .map_err(anyhow::Error::msg)?;
    let data = PathBuf::from(setup["data"].as_str().unwrap());
    let db = Store::open(&data, None)?;
    ensure!(db.account.id.to_string() == setup["owner"]);
    db.peer(setup["peer"].as_str().unwrap().parse()?, "Contact")?;
    let token = db.test_device()?;
    let sibling = db.test_device()?;
    let ep = federation::bind(db.key.clone(), relays.clone(), true).await?;
    let db = Shared::new(db).with_federation(ep.clone(), relays);
    if let Some((host, addresses)) = store::calls::home::configuration()? {
        ensure!(host == ep.id() && addresses.iter().all(|a| a.ip().is_loopback()));
        store::calls::home::enable(&db, addresses).await?;
    }
    ep.online().await;
    println!("\nVOICE {}", serde_json::json!([token, sibling]));
    io::stdout().flush()?;
    let listen = tokio::spawn(federation::listen(db, ep.clone()));
    // EOF terminates the worker even if the parent failed mid-call.
    io::stdin().read_line(&mut input)?;
    listen.abort();
    ep.close().await;
    Ok(())
}
