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

// A single test home with a trusted pair and an outsider. Exercise the real device
// protocol but never start federation::dispatch or an external push sender.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "incoming-call worker for tests/calling/run.py"]
async fn ring_operator() -> Result<()> {
    use anyhow::Context;
    use serde_json::{Value, json};
    use std::io::{self, Write};

    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    let setup: Value = serde_json::from_str(&line)?;
    let addr: SocketAddr = setup["relay"].as_str().unwrap().parse()?;
    ensure!(addr.ip().is_loopback());
    let relays = pepper_relays::Relays::configured(vec![format!("http://{addr}").parse()?])
        .map_err(anyhow::Error::msg)?;
    let dir = PathBuf::from(setup["data"].as_str().unwrap());
    let a = Store::open(&dir.join("caller"), Some("Alice"))?;
    let mut b = Store::open(&dir.join("recipient"), Some("Bob"))?;
    let mut untrusted = Store::open(&dir.join("other"), Some("Other"))?;
    let (alice, bob) = (a.account.id, b.account.id);
    a.peer(bob, "Bob")?;
    b.peer(alice, "Alice")?;
    // Only the real caller has reciprocal trust with the recipient.
    untrusted.peer(bob, "Bob")?;
    let other = untrusted.test_device()?;
    let third = federation::bind(untrusted.key.clone(), relays.clone(), true).await?;
    let caller = a.test_device()?;
    let phone = b.test_device()?;
    let sibling = b.test_device()?;
    let left = federation::bind(a.key.clone(), relays.clone(), true).await?;
    let right = federation::bind(b.key.clone(), relays.clone(), true).await?;
    let mut a = Shared::new(a);
    a.observer = Some(left.clone());
    b.set_inviter(alice, a.clone());
    untrusted.set_inviter(alice, a.clone());
    let b = Shared::new(b);
    if setup["fallback"] == true {
        store::calls::home::enable_loopback(&b).await?;
    }
    let mut events = b.enable_test_rings().await?;
    b.test_ring_route(&phone, setup["route"].as_str().unwrap())
        .await?;
    let first = tokio::spawn(federation::listen(a, left.clone()));
    let second = tokio::spawn(federation::listen(b, right.clone()));
    let outsider = tokio::spawn(federation::listen(Shared::new(untrusted), third.clone()));
    tokio::join!(left.online(), right.online(), third.online());
    let mut response = json!({"other":other,"untrusted":third.id(),"alice":alice,"bob":bob,"caller":caller,"phone":phone,"sibling":sibling});
    loop {
        println!("\nVOICE {response}");
        io::stdout().flush()?;
        line.clear();
        if io::stdin().read_line(&mut line)? == 0 {
            break;
        }
        ensure!(line.trim() == "next");
        response = tokio::time::timeout(std::time::Duration::from_secs(4), events.recv())
            .await?
            .context("test ring delivery stopped")?;
    }
    first.abort();
    second.abort();
    outsider.abort();
    tokio::join!(left.close(), right.close(), third.close());
    Ok(())
}
