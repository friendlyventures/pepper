//! A private socket for HTTPS terminators outside the container's network namespace.
use anyhow::{Context, Result, bail, ensure};
use std::{
    fs::{self, DirBuilder, File, Metadata},
    io::ErrorKind,
    net::SocketAddr,
    os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt},
    path::PathBuf,
    time::Duration,
};
use tokio::{
    io::copy_bidirectional,
    net::{TcpStream, UnixListener, UnixStream},
    task::JoinSet,
    time::timeout,
};

pub(crate) struct SocketPath(PathBuf, Metadata);

impl Drop for SocketPath {
    fn drop(&mut self) {
        if let Ok(meta) = fs::symlink_metadata(&self.0)
            && meta.dev() == self.1.dev()
            && meta.ino() == self.1.ino()
        {
            let _ = fs::remove_file(&self.0);
        }
    }
}

pub(crate) async fn bind(path: PathBuf) -> Result<(UnixListener, SocketPath)> {
    let dir = path
        .parent()
        .context("socket needs a private parent directory")?;
    DirBuilder::new().mode(0o700).recursive(true).create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    ensure!(
        meta.is_dir() && meta.mode() & 0o077 == 0,
        "proxy socket directory must be private (0700)"
    );
    // Serialize the stale check and bind across concurrent restarts.
    let lock = File::open(dir)?;
    lock.try_lock().context("proxy socket directory busy")?;
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            ensure!(
                meta.file_type().is_socket(),
                "refusing to replace a non-socket"
            );
            match timeout(Duration::from_secs(1), UnixStream::connect(&path)).await? {
                Err(err) if err.kind() == ErrorKind::ConnectionRefused => fs::remove_file(&path)?,
                Err(err) => return Err(err.into()),
                Ok(_) => bail!("proxy socket already in use"),
            }
        }
        Err(err) if err.kind() == ErrorKind::NotFound => (),
        Err(err) => return Err(err.into()),
    }
    let listener = UnixListener::bind(&path)?;
    let metadata = fs::symlink_metadata(&path)?;
    let guard = SocketPath(path, metadata);
    fs::set_permissions(&guard.0, fs::Permissions::from_mode(0o600))?;
    Ok((listener, guard))
}

pub async fn forward(path: Option<PathBuf>, target: SocketAddr) -> Result<()> {
    let Some(path) = path else {
        return std::future::pending().await;
    };
    let (listener, _guard) = bind(path).await.context("bind proxy socket")?;
    let mut bridges = JoinSet::new();
    loop {
        tokio::select! {
            Some(done) = bridges.join_next() => done?,
            accepted = listener.accept(), if bridges.len() < 64 => {
                let (mut local, _) = accepted.context("accept proxy connection")?;
                bridges.spawn(async move {
                    // An individual disconnect should not terminate the listener.
                    if let Ok(mut upstream) = TcpStream::connect(target).await {
                        let _ = copy_bidirectional(&mut local, &mut upstream).await;
                    }
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_replace_stale_sockets_and_only_unlink_our_own_inode() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("private/serve.sock");
        let (listener, guard) = bind(path.clone()).await?;
        assert_eq!(fs::metadata(&path)?.mode() & 0o777, 0o600);
        assert!(bind(path.clone()).await.is_err());
        fs::remove_file(&path)?;
        fs::write(&path, "keep")?;
        drop(guard);
        drop(listener);
        assert!(bind(path.clone()).await.is_err());
        assert_eq!(fs::read_to_string(&path)?, "keep");
        fs::remove_file(&path)?;
        drop(UnixListener::bind(&path)?); // a crashed process left a stale socket
        let (replacement, new_guard) = bind(path.clone()).await?;
        UnixStream::connect(&path).await?;
        drop(replacement);
        drop(new_guard);
        assert!(!path.exists());
        Ok(())
    }
}
