//! A fixed trail recommendation, with no Pepper libraries or external actions.
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, defaults::prod, endpoint::presets,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, process::ExitCode, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    time::{sleep, timeout},
};

const ALPN: &[u8] = b"pepper/bot/1";
const MAX: usize = 65_536;
const HEARTBEAT: Duration = Duration::from_secs(15);
const ANSWER: &str = "Try the Pine Loop. It's a 3 km walk from the trailhead.";
const POST_ID: &str = "pine-loop-reopening-1";

struct Config {
    node: EndpointId,
    token: String,
    relays: Vec<RelayUrl>,
    mode: Mode,
}

enum Mode {
    Replies,
    WithReactions,
    GroupOnly(String),
    Post(String),
}

impl Mode {
    fn accepts(&self, event: &Value) -> bool {
        match self {
            Self::Replies | Self::WithReactions => true,
            Self::GroupOnly(id) => {
                matches!(event["kind"].as_str(), Some("mention" | "reply"))
                    && event["destinationId"] == *id
            }
            Self::Post(_) => false,
        }
    }
}

fn relays(custom: Option<&str>) -> Option<Vec<RelayUrl>> {
    let Some(list) = custom else {
        return Some(vec![
            prod::default_na_east_relay().url,
            prod::default_na_west_relay().url,
        ]);
    };
    list.split(',')
        .map(|part| {
            let text = part.trim();
            let authority = text.strip_prefix("https://")?.split('/').next()?;
            if authority.is_empty()
                || authority.ends_with(':')
                || authority.contains(['@', '%'])
                || text.split('%').skip(1).any(|part| {
                    part.as_bytes()
                        .get(..2)
                        .is_none_or(|digits| !digits.iter().all(u8::is_ascii_hexdigit))
                })
                || text.contains(['?', '#', '\\'])
                || text.chars().any(|c| c.is_whitespace() || c.is_control())
            {
                return None;
            }
            let url: RelayUrl = text.parse().ok()?;
            url.host()?;
            if url.port() == Some(0) {
                return None;
            }
            if let Some(domain) = url.domain() {
                let domain = domain.strip_suffix('.').unwrap_or(domain);
                if domain.len() > 253
                    || domain.split('.').any(|label| {
                        label.is_empty()
                            || label.len() > 63
                            || label.starts_with('-')
                            || label.ends_with('-')
                            || !label
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    })
                {
                    return None;
                }
            }
            Some(url)
        })
        .collect()
}

fn config() -> Result<Config, &'static str> {
    let mode = match env::args_os().skip(1).collect::<Vec<_>>().as_slice() {
        [] => Mode::Replies,
        [flag] if flag == "--reactions" => Mode::WithReactions,
        [flag] if flag == "--post" || flag == "--group-only" => {
            let id = env::var("PEPPER_DESTINATION_ID").map_err(|_| "Missing destination ID")?;
            if !id.strip_prefix("cng_").is_some_and(|s| {
                s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            }) {
                return Err("Invalid destination ID");
            }
            if flag == "--post" {
                Mode::Post(id)
            } else {
                Mode::GroupOnly(id)
            }
        }
        _ => return Err("Usage: trail-guide [--post | --group-only | --reactions]"),
    };
    let id = env::var("PEPPER_NODE_ID").map_err(|_| "Missing node ID")?;
    let node: EndpointId = id.parse().map_err(|_| "Invalid node ID")?;
    if node.to_string() != id || id.len() != 64 {
        return Err("Expected a full lowercase hex node ID");
    }
    let token = env::var("PEPPER_BOT_TOKEN").map_err(|_| "Missing bot token")?;
    if token.trim().is_empty() {
        return Err("Empty bot token");
    }
    let custom = match env::var("PEPPER_RELAY_URLS") {
        Ok(value) => Some(value),
        Err(env::VarError::NotPresent) => None,
        Err(_) => return Err("Invalid relay configuration"),
    };
    Ok(Config {
        mode,
        node,
        token,
        relays: relays(custom.as_deref()).ok_or("Invalid relay configuration")?,
    })
}

// Never print a frame, token, transport error or server-supplied string.
#[derive(Debug, PartialEq)]
enum Failure {
    Retry(&'static str),
    Stop(&'static str),
}
use Failure::{Retry, Stop};
const LOST: Failure = Retry("Connection interrupted");
const INVALID: Failure = Stop("Unexpected protocol response");

async fn send(out: &mut (impl AsyncWrite + Unpin), value: Value) -> Result<(), Failure> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| INVALID)?;
    if bytes.len() > MAX {
        return Err(Stop("Frame too large"));
    }
    bytes.push(b'\n');
    timeout(HEARTBEAT, out.write_all(&bytes))
        .await
        .map_err(|_| LOST)?
        .map_err(|_| LOST)
}

async fn session(
    token: &str,
    mode: &Mode,
    input: impl AsyncRead + Unpin,
    mut out: impl AsyncWrite + Unpin,
) -> Result<(), Failure> {
    let mut input = BufReader::new(input);
    let reactions = matches!(mode, Mode::WithReactions);
    let mut auth = json!({"type":"auth","token":token});
    if reactions {
        auth["capabilities"] = json!(["reactions"]);
    }
    send(&mut out, auth).await?;
    let mut expected = "ready";
    let mut event_id = String::new();
    let mut request_id = String::new();
    let mut awaiting_pong = false;
    let mut deferred_event = false;
    loop {
        let mut bytes = Vec::new();
        // Keep partial bytes across the idle ping, even in the middle of a UTF-8 character.
        {
            let mut bounded = (&mut input).take((MAX + 1) as u64);
            let read = bounded.read_until(b'\n', &mut bytes);
            tokio::pin!(read);
            match timeout(HEARTBEAT, &mut read).await {
                Ok(result) => result.map_err(|_| LOST)?,
                Err(_) if expected == "event" && !awaiting_pong => {
                    send(&mut out, json!({"type":"ping"})).await?;
                    awaiting_pong = true;
                    timeout(HEARTBEAT, read)
                        .await
                        .map_err(|_| LOST)?
                        .map_err(|_| LOST)?
                }
                Err(_) => return Err(LOST),
            };
        }
        if bytes.len() > MAX && bytes.last() != Some(&b'\n') {
            return Err(INVALID);
        }
        if bytes.pop() != Some(b'\n') {
            return Err(LOST);
        }
        let frame: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        let kind = frame["type"].as_str().ok_or(INVALID)?;
        if kind == "error" {
            return Err(match frame["code"].as_str() {
                Some("busy") => Retry("Another worker is connected"),
                Some("unavailable") => Retry("Node temporarily unavailable"),
                Some("unauthorized") => Stop("Check or replace the bot token"),
                Some("forbidden") => Stop("Request denied. Check permissions and request ID"),
                Some("invalid_frame") => Stop("Node rejected a frame"),
                _ => INVALID,
            });
        }
        if kind == "pong" && awaiting_pong {
            awaiting_pong = false;
            continue;
        }
        // Leave a pending event unacknowledged for the reply worker.
        if kind == "event" && expected == "posted" && !deferred_event {
            deferred_event = true;
            continue;
        }
        if kind != expected {
            return Err(INVALID);
        }
        match kind {
            "ready" => {
                let caps = frame["capabilities"].as_array().ok_or(INVALID)?;
                if frame["botId"].as_str().is_none_or(str::is_empty)
                    || !["reply", "ack"].iter().all(|c| caps.iter().any(|v| v == c))
                {
                    return Err(INVALID);
                }
                if reactions && !caps.iter().any(|v| v == "reactions") {
                    return Err(Stop("Node lacks reaction support"));
                }
                eprintln!("Trail guide connected");
                if let Mode::Post(id) = mode {
                    if !caps.iter().any(|v| v == "post") {
                        return Err(Stop("Node lacks group posting support"));
                    }
                    // One logical demo update. Persist all three fields together in a real queue.
                    send(
                        &mut out,
                        json!({"type":"post","destinationId":id,"requestId":POST_ID,
                               "text":"Pine Loop reopens Saturday."}),
                    )
                    .await?;
                    expected = "posted";
                } else {
                    expected = "event";
                }
            }
            "posted"
                if matches!(mode, Mode::Post(id) if frame["destinationId"] == *id)
                    && frame["requestId"] == POST_ID =>
            {
                eprintln!("Group update committed");
                return Ok(());
            }
            "event" => {
                if ["eventId", "chatId", "senderId", "messageId"]
                    .iter()
                    .any(|key| frame[key].as_str().is_none_or(str::is_empty))
                {
                    return Err(INVALID);
                }
                event_id = frame["eventId"].as_str().ok_or(INVALID)?.to_owned();
                let feedback = frame["kind"] == "reaction";
                if feedback {
                    if !reactions
                        || ["emoji", "previousEmoji"].iter().any(|key| {
                            !matches!(frame.get(*key), Some(Value::String(_) | Value::Null))
                        })
                    {
                        return Err(INVALID);
                    }
                    // Save feedback idempotently by eventId here before acknowledging.
                    if frame["emoji"].is_null() {
                        eprintln!("Reaction removed");
                    } else {
                        eprintln!("Reaction received");
                    }
                } else if !matches!(frame["kind"].as_str(), Some("dm" | "mention" | "reply"))
                    || frame["text"].as_str().is_none_or(str::is_empty)
                {
                    return Err(INVALID);
                }
                if feedback || !mode.accepts(&frame) {
                    send(&mut out, json!({"type":"ack","eventId":event_id})).await?;
                    expected = "acked";
                    continue;
                }
                // Recompute this same ID on every redelivery, even on another host.
                request_id = Sha256::digest(event_id.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect();
                send(
                    &mut out,
                    json!({"type":"reply","eventId":event_id,"requestId":request_id,"text":ANSWER}),
                )
                .await?;
                expected = "replied";
            }
            "replied" if frame["eventId"] == event_id && frame["requestId"] == request_id => {
                send(&mut out, json!({"type":"ack","eventId":event_id})).await?;
                expected = "acked";
            }
            "acked" if frame["eventId"] == event_id => {
                eprintln!("Event acknowledged");
                expected = "event";
            }
            _ => return Err(INVALID),
        }
    }
}

async fn connect(cfg: &Config) -> Result<(), Failure> {
    let endpoint = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::custom(cfg.relays.iter().cloned()))
        .bind()
        .await
        .map_err(|_| Retry("Could not bind endpoint"))?;
    let address = cfg
        .relays
        .iter()
        .cloned()
        .fold(EndpointAddr::new(cfg.node), EndpointAddr::with_relay_url);
    let conn = timeout(Duration::from_secs(30), endpoint.connect(address, ALPN))
        .await
        .map_err(|_| Retry("Node unreachable"))?
        .map_err(|_| Retry("Could not connect to configured node"))?;
    if conn.remote_id() != cfg.node || conn.alpn() != ALPN {
        return Err(Stop("Wrong peer or protocol"));
    }
    let (out, input) = timeout(HEARTBEAT, conn.open_bi())
        .await
        .map_err(|_| LOST)?
        .map_err(|_| LOST)?;
    session(&cfg.token, &cfg.mode, input, out).await
}

#[tokio::main]
async fn main() -> ExitCode {
    let cfg = match config() {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::FAILURE;
        }
    };
    let mut delay = 1;
    loop {
        let start = tokio::time::Instant::now();
        match connect(&cfg).await {
            Err(Stop(message)) => {
                eprintln!("{message}");
                return ExitCode::FAILURE;
            }
            Err(Retry(message)) => {
                if start.elapsed() > Duration::from_secs(60) {
                    delay = 1;
                }
                eprintln!("{message}. Retrying in {delay}s");
                sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(30);
            }
            Ok(()) => return ExitCode::SUCCESS,
        }
    }
}

#[cfg(test)]
mod tests;
