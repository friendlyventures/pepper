//! Public v1 example verifier. Only synthetic credentials and a fresh Iroh identity.
//! Run using scripts/test-bot-interop.py from the repository root.
use anyhow::{Context, Result, ensure};
use iroh::{Endpoint, RelayMode, RelayUrl, endpoint::presets};
use serde_json::Value;
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    time::{sleep, timeout},
};

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let relay: RelayUrl = args.next().context("relay url")?.parse()?;
    let mode = args.next().context("direct, relay or isolated")?;
    let cases: Value = serde_json::from_reader(std::io::stdin().lock())?;
    let mut builder = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::custom([relay]))
        .alpns(vec![b"pepper/bot/1".to_vec()]);
    if mode != "direct" {
        builder = builder.clear_ip_transports();
    }
    let endpoint = builder.bind().await?;
    timeout(Duration::from_secs(20), endpoint.online()).await?;
    println!("{}", endpoint.id());
    if mode == "isolated" {
        ensure!(
            timeout(Duration::from_secs(35), endpoint.accept())
                .await
                .is_err(),
            "unexpected public fallback"
        );
    }
    for step in cases.as_array().context("sessions array")? {
        let incoming = timeout(Duration::from_secs(50), endpoint.accept())
            .await?
            .context("closed")?;
        let conn = timeout(Duration::from_secs(10), incoming)
            .await
            .context("handshake")??;
        let (mut tx, rx) = timeout(Duration::from_secs(10), conn.accept_bi())
            .await
            .context("client stream")??;
        let mut lines = BufReader::new(rx.take(256 * 1024)).lines();
        for frame in step.as_array().context("frames")? {
            if let Some(expected) = frame.get("client") {
                let line = timeout(Duration::from_secs(22), lines.next_line())
                    .await??
                    .context("missing client frame")?;
                let actual: Value = serde_json::from_str(&line)?;
                ensure!(&actual == expected, "unexpected {} frame", expected["type"]);
            } else {
                let payload = format!("{}\n", frame["node"]);
                let (first, rest) = payload.as_bytes().split_at(4);
                tx.write_all(first).await?;
                sleep(Duration::from_millis(10)).await;
                tx.write_all(rest).await?;
            }
        }
        let mut selected = false;
        for _ in 0..50 {
            let paths = conn.paths();
            selected = paths.iter().any(|p| {
                p.is_selected()
                    && if mode == "direct" {
                        p.is_ip()
                    } else {
                        p.is_relay()
                    }
            });
            if selected {
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
        ensure!(selected, "{mode} route not selected");
        tx.finish().ok();
        // A client may discard its endpoint immediately on EOF. Do not wait for FIN_ACK.
        sleep(Duration::from_millis(300)).await;
        conn.close(0u32.into(), b"end of synthetic session");
        println!("verified {mode} session");
    }
    endpoint.close().await;
    Ok(())
}
