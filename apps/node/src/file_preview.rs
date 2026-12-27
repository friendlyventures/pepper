//! Device-only, derived hints. Never change the signed post or its file.
#[path = "preview_book.rs"]
mod book;
#[path = "preview_pdf.rs"]
mod pdf;

use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    io::Read,
    os::unix::fs::{FileTypeExt, PermissionsExt},
    path::Path,
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    process::Command,
    sync::Semaphore,
};

pub(crate) const MAX_INPUT: usize = 32 * 1024 * 1024;
const MAX_OUTPUT: u64 = 96 * 1024;
const PROTOCOL: [u8; 3] = *b"PV1";
const MAX_CONCURRENT: usize = 4;

pub(crate) fn supported(name: &str) -> bool {
    matches!(
        extension(name).as_str(),
        "pdf" | "epub" | "docx" | "pptx" | "xlsx" | "txt" | "md" | "markdown"
    )
}

fn extension(name: &str) -> String {
    name.rsplit_once('.')
        .map_or_else(String::new, |(_, ext)| ext.to_ascii_lowercase())
}

fn excerpt(bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_start_matches('\u{feff}');
    if text.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        return None;
    }
    let line = text.lines().map(str::trim).find(|s| !s.is_empty())?;
    Some(json!({ "excerpt": line.chars().take(96).collect::<String>() }))
}

pub(crate) async fn preview(name: String, bytes: Vec<u8>) -> Value {
    if bytes.len() > MAX_INPUT || !supported(&name) {
        return json!({});
    }
    let ext = extension(&name);
    if matches!(ext.as_str(), "txt" | "md" | "markdown") {
        return if bytes.len() <= 1024 * 1024 {
            excerpt(&bytes).unwrap_or(json!({}))
        } else {
            json!({})
        };
    }
    // A failed, slow or malformed document must leave the original usable.
    tokio::time::timeout(Duration::from_secs(7), request(&ext, &bytes))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_else(|| json!({}))
}

fn format_code(ext: &str) -> Option<u8> {
    Some(match ext {
        "pdf" => 1,
        "epub" => 2,
        "docx" => 3,
        "pptx" => 4,
        "xlsx" => 5,
        _ => return None,
    })
}

fn format_name(code: u8) -> Option<&'static str> {
    Some(match code {
        1 => "pdf",
        2 => "epub",
        3 => "docx",
        4 => "pptx",
        5 => "xlsx",
        _ => return None,
    })
}

async fn request(ext: &str, bytes: &[u8]) -> Result<Value> {
    // The node never executes document parsers. Only an explicitly configured,
    // separately confined preview service may receive document bytes.
    let socket = std::env::var("PEPPER_PREVIEW_SOCKET")?;
    ensure!(bytes.len() <= MAX_INPUT, "preview too large");
    let code = format_code(ext).ok_or_else(|| anyhow::anyhow!("unsupported preview"))?;
    let mut peer = UnixStream::connect(socket).await?;
    peer.write_all(&PROTOCOL).await?;
    peer.write_all(&[code]).await?;
    peer.write_all(&(bytes.len() as u32).to_be_bytes()).await?;
    peer.write_all(bytes).await?;
    peer.shutdown().await?;
    let len = peer.read_u32().await? as u64;
    ensure!(len <= MAX_OUTPUT, "preview response too large");
    let mut output = vec![0; len as usize];
    peer.read_exact(&mut output).await?;
    Ok(serde_json::from_slice(&output)?)
}

pub(crate) async fn service(socket: &Path) -> Result<()> {
    // Never unlink an arbitrary file. A socket left by a previous sidecar can
    // be replaced after a restart; the directory is a private IPC mount.
    if let Ok(metadata) = std::fs::symlink_metadata(socket) {
        ensure!(
            metadata.file_type().is_socket(),
            "preview path is not a socket"
        );
        std::fs::remove_file(socket)?;
    }
    let listener = UnixListener::bind(socket)?;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o660))?;
    let permits = Arc::new(Semaphore::new(MAX_CONCURRENT));
    loop {
        let permit = permits.clone().acquire_owned().await?;
        let (stream, _) = listener.accept().await?;
        tokio::spawn(async move {
            let _permit = permit;
            let _ = tokio::time::timeout(Duration::from_secs(7), serve_one(stream)).await;
        });
    }
}

async fn serve_one(mut peer: UnixStream) -> Result<()> {
    let mut header = [0u8; 8];
    peer.read_exact(&mut header).await?;
    ensure!(header[..3] == PROTOCOL, "preview protocol mismatch");
    let ext = format_name(header[3]).ok_or_else(|| anyhow::anyhow!("invalid preview format"))?;
    let len = u32::from_be_bytes(header[4..8].try_into()?) as usize;
    ensure!(len <= MAX_INPUT, "preview request too large");
    let mut bytes = vec![0; len];
    peer.read_exact(&mut bytes).await?;
    let value = tokio::time::timeout(Duration::from_secs(5), render(ext, &bytes))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_else(|| json!({}));
    let output = serde_json::to_vec(&value)?;
    ensure!(
        output.len() as u64 <= MAX_OUTPUT,
        "preview response too large"
    );
    peer.write_u32(output.len() as u32).await?;
    peer.write_all(&output).await?;
    Ok(())
}

async fn render(ext: &str, bytes: &[u8]) -> Result<Value> {
    let mut child = Command::new(std::env::current_exe()?)
        .args(["--render-preview", ext])
        .env_clear()
        .current_dir("/")
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    input.write_all(bytes).await?;
    drop(input);
    let mut output = Vec::new();
    child
        .stdout
        .take()
        .unwrap()
        .take(MAX_OUTPUT + 1)
        .read_to_end(&mut output)
        .await?;
    ensure!(
        output.len() as u64 <= MAX_OUTPUT && child.wait().await?.success(),
        "preview failed"
    );
    Ok(serde_json::from_slice(&output)?)
}

pub(crate) fn worker() -> Result<()> {
    // Set limits before processing even the document header. Do not inherit
    // a path to the archive, the original filename or any node credentials.
    #[cfg(target_os = "linux")]
    for (resource, limit) in [
        (libc::RLIMIT_AS, 384 * 1024 * 1024),
        (libc::RLIMIT_CPU, 4),
        (libc::RLIMIT_CORE, 0),
        (libc::RLIMIT_FSIZE, 0),
    ] {
        let limit = libc::rlimit {
            rlim_cur: limit,
            rlim_max: limit,
        };
        // SAFETY: limit is initialized and remains live for this syscall.
        ensure!(
            unsafe { libc::setrlimit(resource, &limit) } == 0,
            "preview limit"
        );
    }
    let ext = std::env::args().nth(2).unwrap_or_default();
    let mut bytes = Vec::new();
    std::io::stdin()
        .lock()
        .take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= MAX_INPUT, "preview too large");
    let value = match ext.as_str() {
        "pdf" => pdf::render(&bytes),
        "epub" | "docx" | "xlsx" | "pptx" => book::render(&bytes, &ext),
        _ => None,
    };
    serde_json::to_writer(std::io::stdout().lock(), &value.unwrap_or(json!({})))?;
    Ok(())
}
