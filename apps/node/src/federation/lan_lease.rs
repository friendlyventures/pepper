//! Yeet OS ties each LAN UDP mapping to a local stream. Only the Iroh port
//! crosses the socket. Keep relay discovery and account startup independent.
use iroh::Endpoint;
use std::{io, net::SocketAddrV4, path::Path, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    time::{sleep, timeout},
};

const DIRECTORY: &str = "/run/yeet/udp";
const SILENCE: Duration = Duration::from_secs(45);

pub(super) fn start(endpoint: &Endpoint) {
    // Yeet mounts the directory even while its broker is restarting.
    let dir = Path::new(DIRECTORY);
    if !dir.is_dir() {
        return;
    }
    let endpoint = endpoint.clone();
    tokio::spawn(async move {
        maintain(&endpoint, &dir.join("lease.sock")).await;
    });
}

async fn maintain(endpoint: &Endpoint, socket: &Path) {
    let mut backoff = 1;
    loop {
        tokio::select! {
            biased;
            _ = endpoint.closed() => return,
            active = lease(endpoint, socket, SILENCE) => {
                if active {
                    backoff = 1;
                }
            }
        }
        let jitter = u64::from(getrandom::u32().unwrap_or(0) % 1000);
        tokio::select! {
            _ = endpoint.closed() => return,
            _ = sleep(Duration::from_millis(backoff * 1000 + jitter)) => {}
        }
        backoff = (2 * backoff).min(30);
    }
}

// Return whether the broker ever confirmed this lease, for retry backoff.
async fn lease(endpoint: &Endpoint, socket: &Path, silence: Duration) -> bool {
    let Some(local) = endpoint.bound_sockets().into_iter().find(|s| s.is_ipv4()) else {
        return false;
    };
    let request = async {
        let mut stream = UnixStream::connect(socket).await?;
        stream
            .write_all(format!("MAP {}\n", local.port()).as_bytes())
            .await?;
        Ok::<_, io::Error>(BufReader::new(stream))
    };
    let Ok(Ok(mut stream)) = timeout(Duration::from_secs(5), request).await else {
        return false;
    };

    let mut current = None;
    // A complete valid line must arrive each time. Partial writes cannot
    // extend a lease, and a heartbeat for an unchanged address is a no-op.
    while let Ok(Some(next)) = timeout(silence, reply(&mut stream, local.port())).await {
        let next = next.into();
        if current != Some(next) {
            if let Some(old) = current.replace(next) {
                endpoint.remove_external_addr(&old).await;
            }
            endpoint.add_external_addr(next).await;
        }
    }
    if let Some(old) = current {
        endpoint.remove_external_addr(&old).await;
    }
    current.is_some()
}

async fn reply(stream: &mut BufReader<UnixStream>, port: u16) -> Option<SocketAddrV4> {
    let mut line = String::new();
    stream.take(32).read_line(&mut line).await.ok()?;
    let addr = line
        .strip_prefix("OK ")?
        .strip_suffix('\n')?
        .parse::<SocketAddrV4>()
        .ok()?;
    (addr.ip().is_private() && addr.port() == port && port >= 1024).then_some(addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::{Context, Result};
    use iroh::{Watcher, endpoint::presets};
    use std::net::SocketAddr;
    use tokio::net::UnixListener;
    use tokio_stream::StreamExt;

    async fn candidate(endpoint: &Endpoint, addr: SocketAddr, present: bool) -> Result<()> {
        let mut updates = endpoint.watch_addr().stream();
        while let Some(addrs) = updates.next().await {
            if addrs.ip_addrs().any(|a| *a == addr) == present {
                return Ok(());
            }
        }
        anyhow::bail!("endpoint closed before candidate changed")
    }

    const TEST_LAN: [u8; 4] = [192, 168, 34, 23];

    #[tokio::test]
    async fn updates_and_withdraws_on_disconnect_then_releases_on_shutdown() -> Result<()> {
        let root = tempfile::tempdir()?;
        let socket = root.path().join("lease.sock");
        let listener = UnixListener::bind(&socket)?;
        let endpoint = Endpoint::builder(presets::Minimal).bind().await?;
        let port = endpoint
            .bound_sockets()
            .into_iter()
            .find(|a| a.is_ipv4())
            .context("IPv4")?
            .port();
        let first = SocketAddr::from((TEST_LAN, port));
        let next = SocketAddr::from(([10, 11, 12, 13], port));
        let broker = async {
            let (mut stream, _) = listener.accept().await?;
            let expected = format!("MAP {port}\n");
            let mut request = vec![0; expected.len()];
            stream.read_exact(&mut request).await?;
            assert_eq!(request, expected.as_bytes());
            stream.write_all(format!("OK {first}\n").as_bytes()).await?;
            candidate(&endpoint, first, true).await?;
            stream
                .write_all(format!("OK {first}\nOK {next}\n").as_bytes())
                .await?;
            candidate(&endpoint, next, true).await?;
            candidate(&endpoint, first, false).await?;
            drop(stream);
            candidate(&endpoint, next, false).await?;

            let (mut stream, _) = listener.accept().await?;
            stream.read_exact(&mut request).await?;
            assert_eq!(request, expected.as_bytes());
            stream.write_all(format!("OK {next}\n").as_bytes()).await?;
            candidate(&endpoint, next, true).await?;
            endpoint.close().await;
            assert_eq!(stream.read(&mut [0]).await?, 0);
            Ok::<_, anyhow::Error>(())
        };
        timeout(Duration::from_secs(15), async {
            tokio::try_join!(
                async {
                    maintain(&endpoint, &socket).await;
                    Ok(())
                },
                broker
            )
        })
        .await??;
        Ok(())
    }

    #[tokio::test]
    async fn partial_heartbeat_cannot_keep_a_stale_mapping_alive() -> Result<()> {
        let root = tempfile::tempdir()?;
        let socket = root.path().join("lease.sock");
        let listener = UnixListener::bind(&socket)?;
        let endpoint = Endpoint::builder(presets::Minimal).bind().await?;
        let broker = async {
            let (mut stream, _) = listener.accept().await?;
            let mut line = String::new();
            BufReader::new(&mut stream).read_line(&mut line).await?;
            let port = line
                .trim()
                .strip_prefix("MAP ")
                .context("request")?
                .parse()?;
            let addr = SocketAddr::from(([172, 23, 1, 3], port));
            stream
                .write_all(format!("OK {addr}\nOK {addr}").as_bytes())
                .await?;
            candidate(&endpoint, addr, true).await?;
            assert_eq!(stream.read(&mut [0]).await?, 0);
            candidate(&endpoint, addr, false).await
        };
        timeout(Duration::from_secs(5), async {
            let (active, result) =
                tokio::join!(lease(&endpoint, &socket, Duration::from_secs(1)), broker);
            assert!(active);
            result
        })
        .await??;
        endpoint.close().await;
        Ok(())
    }

    #[tokio::test]
    async fn rejects_untrusted_or_truncated_lease_responses() -> Result<()> {
        let lan = std::net::Ipv4Addr::from(TEST_LAN);
        for line in [
            "OK 8.8.8.8:45000\n",
            "OK 127.0.0.1:45000\n",
            "OK 169.254.1.3:45000\n",
            &format!("OK {lan}:45001\n"),
            &format!("OK {lan}:45000"),
            "ERR request refused\n",
            &format!("OK {lan}:45000               \n"),
        ] {
            let (mut broker, client) = UnixStream::pair()?;
            broker.write_all(line.as_bytes()).await?;
            drop(broker);
            assert!(reply(&mut BufReader::new(client), 45000).await.is_none());
        }
        Ok(())
    }
}
