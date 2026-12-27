//! Use the production listener for the opt-in node acceptance test. The
//! ephemeral grant goes only to the test's private Unix socket, never stdout.
#[cfg(target_os = "macos")]
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    use pepper_iroh_native::desktop_link_request;
    use pepper_relays::Relays;
    use serde_json::{Value, json};
    use std::ffi::CString;
    use tokio::{
        io::AsyncWriteExt,
        net::UnixStream,
        time::{Duration, sleep},
    };

    let mut output =
        UnixStream::connect(std::env::args_os().nth(1).ok_or("missing socket")?).await?;
    async fn control(path: &str, body: Value) -> Result<Value, Box<dyn std::error::Error>> {
        let input = CString::new(json!({"path":path,"body":body}).to_string())?;
        let reply = desktop_link_request(&Relays::default(), &input)
            .await
            .map_err(|_| "link unavailable")?;
        let mut v: Value = serde_json::from_slice(reply.as_bytes())?;
        if v["status"] != 200 {
            return Err("link failed".into());
        }
        Ok(v["body"].take())
    }
    let begin = control("/local/link/begin", json!({"platform":"macos"})).await?;
    output.write_all(format!("{begin}\n").as_bytes()).await?;
    let mut last = Value::Null;
    loop {
        sleep(Duration::from_millis(300)).await;
        let next = control("/local/link/poll", begin.clone()).await?;
        if next["state"] == last {
            continue;
        }
        output.write_all(format!("{next}\n").as_bytes()).await?;
        last = next["state"].clone();
        if last == "approved" || last == "expired" {
            break;
        }
    }
    Ok(())
}
#[cfg(not(target_os = "macos"))]
fn main() {
    panic!("Desktop Link pilot requires macOS")
}
