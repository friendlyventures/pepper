//! A contact link authorizes review and enrollment by a second node. That
//! node owns its assignments and durable event queues. The hosting node
//! never receives a chat, a group grant, a roster, or even a device token.
use super::{Access, BotProfile, Hub, Session, access::GroupMode};
use crate::store::{Shared, Store, bot_messages::ActivityLease, digest, valid_display_name};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use iroh::{
    Endpoint, EndpointId, SecretKey, Signature,
    endpoint::{Connection, RecvStream, SendStream},
};
use pepper_relays::Relays;
use rusqlite::{Connection as Db, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot},
    time::timeout,
};
use uuid::Uuid;

pub(crate) const ALPN: &[u8] = b"pepper/bot-contact/1";
pub(crate) const PNG_ALPN: &[u8] = b"pepper/bot-contact/2";
const PREFIX: &str = "https://peppermessenger.com/bot#";
const DOMAIN: &[u8] = b"pepper/bot-link/1\0";
const LIMIT: usize = 65_536;
const DEADLINE: Duration = Duration::from_secs(10);
const OFFER: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(super) struct Remotes {
    network: OnceLock<(Endpoint, Relays)>,
    offers: Mutex<VecDeque<Offer>>,
    working: Mutex<HashSet<EndpointId>>,
}

pub(super) fn initialize(db: &Db) -> Result<()> {
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS bot_links(
          bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE, revision TEXT NOT NULL, preview BLOB NOT NULL);
        CREATE TRIGGER IF NOT EXISTS bot_link_removed AFTER UPDATE OF removed ON bots
          WHEN NEW.removed BEGIN DELETE FROM bot_links WHERE bot=NEW.id; END;
        CREATE TABLE IF NOT EXISTS bot_hosts(
          bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
          node TEXT NOT NULL, remote TEXT NOT NULL, UNIQUE(node,remote));
        CREATE TABLE IF NOT EXISTS bot_subscribers(
          bot TEXT REFERENCES bots(id) ON DELETE CASCADE, node TEXT NOT NULL, PRIMARY KEY(bot,node));")?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Link {
    node: EndpointId,
    id: EndpointId,
    revision: Uuid,
    name: String,
    description: String,
    operator: String,
}

fn parse(url: &str) -> Result<Link> {
    ensure!(url.len() <= 4096);
    let (data, signature) = url
        .strip_prefix(PREFIX)
        .and_then(|s| s.split_once('.'))
        .context("Invalid bot link")?;
    let data = B64.decode(data)?;
    let signature: [u8; 64] = B64
        .decode(signature)?
        .try_into()
        .ok()
        .context("Invalid signature")?;
    let link: Link = serde_json::from_slice(&data)?;
    link.node.verify(
        &[DOMAIN, &data].concat(),
        &Signature::from_bytes(&signature),
    )?;
    Ok(link)
}

async fn link(hub: &Hub, id: EndpointId, replace: bool) -> Result<String> {
    let owner = hub.owner();
    let info = {
        let state = hub.state()?;
        ensure!(!state.retired);
        let db = &state.db;
        let p = state.profile(id)?.context("Unknown bot")?;
        // Keep the exact same link after edits. The public page is an
        // offline preview, the private review always fetches current data.
        let revision = Uuid::new_v4();
        let preview = serde_json::to_vec(&Link {
            node: owner,
            id,
            revision,
            name: p.name,
            operator: p.operator,
            description: p.description,
        })?;
        db.query_row(
            "INSERT INTO bot_links(bot,revision,preview)
             SELECT id,?1,?2 FROM bots WHERE id=?3 AND external IS NULL AND NOT removed
             ON CONFLICT(bot) DO UPDATE SET
               revision=CASE WHEN ?4 THEN excluded.revision ELSE revision END,
               preview=CASE WHEN ?4 THEN excluded.preview ELSE preview END
             RETURNING preview",
            params![revision.to_string(), preview, id.to_string(), replace],
            |r| r.get::<_, Vec<u8>>(0),
        )?
    };
    let store = hub.store(owner).context("Owner unavailable")?;
    let body = B64.encode(&info);
    let sig = store
        .run(move |s| {
            ensure!(s.key.public() == owner && !s.is_deleted()?);
            Ok(s.key.sign(&[DOMAIN, &info].concat()).to_bytes())
        })
        .await?;
    Ok(format!("{PREFIX}{body}.{}", B64.encode(sig)))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
enum Request {
    Review {
        link: String,
        enroll: bool,
    },
    Refresh {
        id: EndpointId,
    },
    Offer {
        id: EndpointId,
        epoch: i64,
        generation: i64,
        // None is an ordinary offer and retains the original wire shape.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reaction_in_group: Option<bool>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        progress: bool,
    },
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    bot: BotProfile,
    epoch: i64,
    // Never export owner groups or alert settings. A legacy host has no
    // additional restrictions beyond the original assignment/seat model.
    #[serde(default = "legacy_allowed")]
    direct_messages: bool,
    #[serde(default = "legacy_allowed")]
    groups: bool,
    #[serde(default)]
    reactions: bool,
    #[serde(default)]
    progress: bool,
}

fn legacy_allowed() -> bool {
    true
}

impl Snapshot {
    fn permits(&self, event: &Value) -> bool {
        match event["kind"].as_str() {
            Some("dm") => self.direct_messages,
            Some("mention" | "reply") => self.groups,
            _ => false,
        }
    }
}

fn authorize(hub: &Hub, node: EndpointId, request: &Request) -> Result<Snapshot> {
    ensure!(node != hub.owner());
    let state = hub.state()?;
    ensure!(!state.retired);
    let db = &state.db;
    let (id, enroll) = match request {
        Request::Review { link, enroll } => {
            let info = parse(link)?;
            ensure!(info.node == hub.owner());
            ensure!(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_links WHERE bot=? AND revision=?)",
                params![info.id.to_string(), info.revision.to_string()],
                |r| r.get::<_, bool>(0)
            )?);
            (info.id, *enroll)
        }
        Request::Refresh { id } | Request::Offer { id, .. } => {
            ensure!(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bot_subscribers WHERE bot=? AND node=?)",
                params![id.to_string(), node.to_string()],
                |r| r.get::<_, bool>(0)
            )?);
            (*id, false)
        }
    };
    let bot = state.profile(id)?.context("No such bot")?;
    let epoch = db.query_row(
        "SELECT epoch FROM bots WHERE id=? AND external IS NULL",
        [id.to_string()],
        |r| r.get(0),
    )?;
    match request {
        Request::Review { .. } => ensure!(bot.status != "removed"),
        Request::Offer {
            epoch: e,
            generation,
            ..
        } => ensure!(bot.status == "connected" && *e == epoch && *generation == bot.generation),
        Request::Refresh { .. } => {}
    }
    if enroll {
        let tx = db.unchecked_transaction()?;
        tx.execute(
            "UPDATE bots SET shared=1 WHERE id=? AND NOT shared",
            [id.to_string()],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO bot_subscribers VALUES(?,?)",
            params![id.to_string(), node.to_string()],
        )?;
        tx.commit()?;
    }
    let policy = Access::read(db, id)?;
    let groups = policy.group_mode == GroupMode::All;
    let reactions = state.active.get(&id).is_some_and(|c| c.reactions);
    if let Request::Offer {
        reaction_in_group, ..
    } = request
    {
        match reaction_in_group {
            Some(true) => ensure!(reactions && groups),
            Some(false) => ensure!(reactions && policy.direct_messages),
            None => ensure!(policy.direct_messages || groups),
        }
    }
    Ok(Snapshot {
        bot,
        epoch,
        direct_messages: policy.direct_messages,
        groups,
        progress: true,
        reactions,
    })
}

// Remote IDs are never inserted into the local contact namespace. Otherwise
// a malicious host could claim the identity of a human or an existing bot.
#[derive(Clone, Copy)]
struct Remote {
    node: EndpointId,
    id: EndpointId,
}

fn save(hub: &Hub, remote: Remote, snapshot: &Snapshot, import: bool) -> Result<EndpointId> {
    let p = &snapshot.bot;
    ensure!(remote.node != hub.owner() && remote.id == p.id);
    ensure!(valid_display_name(&p.name) && valid_display_name(&p.operator));
    ensure!(p.description.chars().count() <= 300 && !p.description.chars().any(char::is_control));
    ensure!(
        p.generation > 0
            && snapshot.epoch > 0
            && matches!(
                p.status.as_str(),
                "new" | "offline" | "connected" | "paused" | "removed"
            )
    );
    Store::validate_bot_photo(&p.photo)?;
    let state = hub.state()?;
    ensure!(!state.retired);
    let tx = state.db.unchecked_transaction()?;
    let pair = [remote.node.to_string(), remote.id.to_string()];
    let existing = tx
        .query_row(
            "SELECT bot FROM bot_hosts WHERE node=? AND remote=?",
            params![pair[0], pair[1]],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let (local, changed) = if let Some(id) = existing {
        let old = state.profile(id.parse()?)?.context("Missing profile")?;
        let epoch: i64 = tx.query_row("SELECT epoch FROM bots WHERE id=?", [&id], |r| r.get(0))?;
        ensure!(
            old.generation <= p.generation && epoch <= snapshot.epoch && old.status != "removed"
        );
        let changed = tx.execute(
            "UPDATE bots SET name=?1,description=?2,photo=?3,external=?4,external_status=?5,
             generation=?6,epoch=?7,removed=?5='removed',paused=?5='paused',version=version+1
             WHERE id=?8 AND external IS NOT NULL AND
             (name!=?1 OR description!=?2 OR photo IS NOT ?3 OR external!=?4 OR external_status!=?5 OR generation!=?6 OR epoch!=?7)",
            params![p.name,p.description,p.photo,p.operator,p.status,p.generation,snapshot.epoch,id],
        )? > 0;
        if p.status == "removed" {
            tx.execute("DELETE FROM assignments WHERE bot=?", [&id])?;
        }
        (id.parse()?, changed)
    } else {
        ensure!(import && p.status != "removed");
        ensure!(tx.query_row("SELECT count(*)<128 FROM bot_hosts JOIN bots ON bot_hosts.bot=bots.id WHERE NOT removed", [], |r| {
            r.get::<_, bool>(0)
        })?);
        let local = SecretKey::generate().public();
        tx.execute("INSERT INTO bots(id,creation,name,description,photo,external,external_status,generation,epoch,paused,shared)
            VALUES(?1,?1,?2,?3,?4,?5,?6,?7,?8,?6='paused',1)",
            params![local.to_string(),p.name,p.description,p.photo,p.operator,p.status,p.generation,snapshot.epoch])?;
        tx.execute(
            "INSERT INTO bot_hosts VALUES(?,?,?)",
            params![local.to_string(), pair[0], pair[1]],
        )?;
        (local, true)
    };
    Access::imported(snapshot.direct_messages, snapshot.groups).write(&tx, local)?;
    tx.commit()?;
    drop(state);
    if changed {
        hub.changed();
    }
    Ok(local)
}

pub(crate) async fn admin(hub: &Hub, action: &str, body: Value) -> Result<Value> {
    let id = || -> Result<EndpointId> { Ok(body["id"].as_str().context("Missing bot")?.parse()?) };
    match action {
        "link" | "replace-link" => {
            Ok(json!({"link":link(hub,id()?,action=="replace-link").await?}))
        }
        "preview" | "import" => {
            let url = body["link"].as_str().context("Missing link")?.trim();
            let info = parse(url)?;
            let remote = Remote {
                node: info.node,
                id: info.id,
            };
            let enroll = action == "import";
            ensure!(!enroll || id()? == info.id);
            let snapshot = inspect(
                hub,
                remote,
                Request::Review {
                    link: url.to_owned(),
                    enroll,
                },
            )
            .await?;
            let p = &snapshot.bot;
            ensure!(p.id == info.id && p.status != "removed");
            if enroll {
                let local = save(hub, remote, &snapshot, true)?;
                Ok(json!({"id":local}))
            } else {
                Store::validate_bot_photo(&p.photo)?;
                Ok(
                    json!({"nodeId":info.node,"bot":{"id":p.id,"name":p.name,"description":p.description,
                    "operator":p.operator,"status":p.status,"photo":p.photo}}),
                )
            }
        }
        _ => anyhow::bail!("Unknown action"),
    }
}

// Framing is private to the two nodes. No unauthenticated 0-RTT, discovery,
// HTTP redirects, or relay addresses supplied by a link.
async fn write<T: Serialize>(out: &mut SendStream, v: &T) -> Result<()> {
    let bytes = serde_json::to_vec(v)?;
    ensure!(!bytes.is_empty() && bytes.len() <= LIMIT);
    out.write_all(&(bytes.len() as u32).to_be_bytes()).await?;
    out.write_all(&bytes).await?;
    Ok(())
}
async fn read<T: DeserializeOwned>(input: &mut RecvStream) -> Result<T> {
    let mut header = [0; 4];
    input.read_exact(&mut header).await?;
    let size = u32::from_be_bytes(header) as usize;
    ensure!((1..=LIMIT).contains(&size));
    let mut data = vec![0; size];
    input.read_exact(&mut data).await?;
    Ok(serde_json::from_slice(&data)?)
}

async fn call(
    hub: &Hub,
    node: EndpointId,
    request: Request,
) -> Result<(Connection, SendStream, RecvStream)> {
    ensure!(!hub.retired());
    let (ep, relays) = hub
        .0
        .remotes
        .network
        .get()
        .context("Endpoint unavailable")?;
    ensure!(node != ep.id() && ep.id() == hub.owner());
    let conn = crate::federation::connect_peer(ep, relays.address(node), &[PNG_ALPN, ALPN]).await?;
    ensure!(
        conn.remote_id() == node
            && matches!(
                crate::federation::peer_protocol(conn.alpn()),
                ALPN | PNG_ALPN
            )
    );
    let (mut out, input) = conn.open_bi().await?;
    ensure!(!hub.retired());
    write(&mut out, &request).await?;
    Ok((conn, out, input))
}

async fn inspect(hub: &Hub, remote: Remote, request: Request) -> Result<Snapshot> {
    timeout(DEADLINE, async {
        let (_conn, mut out, mut input) = call(hub, remote.node, request).await?;
        out.finish()?;
        let snapshot: Snapshot = read(&mut input).await?;
        ensure!(snapshot.bot.id == remote.id);
        Ok(snapshot)
    })
    .await?
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Command {
    Pull,
    Delivered,
    Typing { active: bool },
    Reply { key: String, text: String },
    Ack,
}

type Channel = mpsc::Sender<(Command, oneshot::Sender<Value>)>;
struct Offer {
    bot: EndpointId,
    epoch: i64,
    generation: i64,
    feedback: bool,
    progress: bool,
    channel: Channel,
}

pub(super) enum Target {
    Local(Shared, Arc<ActivityLease>),
    Remote(Channel, bool),
}
impl From<Shared> for Target {
    fn from(value: Shared) -> Self {
        Self::Local(value, Arc::default())
    }
}

async fn exchange(channel: &Channel, cmd: Command) -> Result<Value> {
    let (tx, rx) = oneshot::channel();
    channel
        .try_send((cmd, tx))
        .map_err(|_| anyhow::anyhow!("Expired offer"))?;
    Ok(timeout(DEADLINE, rx).await??)
}

impl Target {
    pub(super) async fn progress(
        &self,
        bot: EndpointId,
        event: Uuid,
        generation: i64,
        active: Option<bool>,
    ) -> Result<()> {
        match self {
            Self::Local(s, lease) => {
                let lease = lease.clone();
                s.run(move |store| store.bot_progress(bot, event, generation, active, &lease))
                    .await?
            }
            Self::Remote(chan, true) => {
                let cmd = match active {
                    None => Command::Delivered,
                    Some(active) => Command::Typing { active },
                };
                ensure!(exchange(chan, cmd).await? == true);
            }
            // An older archive can only advance delivery on reply/ack.
            // Do not interrupt its outstanding event with unknown commands.
            Self::Remote(_, false) => {}
        }
        Ok(())
    }

    pub(super) async fn reply(
        &self,
        bot: EndpointId,
        event: Uuid,
        id: String,
        text: String,
        generation: i64,
    ) -> Result<()> {
        match self {
            Self::Local(s, _) => {
                s.run(move |store| store.reply_bot_event(bot, event, &id, &text, generation))
                    .await?;
            }
            Self::Remote(chan, _) => {
                ensure!(exchange(chan, Command::Reply { key: id, text }).await? == true)
            }
        }
        Ok(())
    }
    pub(super) async fn ack(&self, bot: EndpointId, event: Uuid, generation: i64) -> Result<()> {
        match self {
            Self::Local(s, _) => {
                s.run(move |store| store.ack_bot_event(bot, event, generation))
                    .await?
            }
            Self::Remote(chan, _) => ensure!(exchange(chan, Command::Ack).await? == true),
        }
        Ok(())
    }
}

// An offer contains no text. The source rechecks its current permission
// immediately before sending the frame, once a consumer actually pulls it.
pub(super) async fn pending(hub: &Hub, session: &Session) -> Option<(Target, Value)> {
    let epoch = hub.epoch(hub.owner(), session.id).ok()?.0;
    let offer = {
        let mut offers = hub.0.remotes.offers.lock().ok()?;
        offers.retain(|o| {
            !o.channel.is_closed()
                && (o.bot != session.id
                    || (o.generation == session.generation
                        && o.epoch == epoch
                        && (!o.feedback || session.reactions)))
        });
        let pos = offers.iter().position(|o| o.bot == session.id)?;
        offers.remove(pos)?
    };
    let result = timeout(
        Duration::from_secs(5),
        exchange(&offer.channel, Command::Pull),
    )
    .await;
    if let Ok(Ok(frame)) = result {
        Some((Target::Remote(offer.channel, offer.progress), frame))
    } else {
        hub.notify_bots();
        None
    }
}

// Scope opaque references to the authenticated exporting node. The sender
// cannot choose another node's idempotency key or chat reference.
fn frame(peer: EndpointId, mut data: Value, feedback: bool) -> Result<Value> {
    let fields = data.as_object().context("Missing event")?;
    ensure!(data["type"] == "event");
    if feedback {
        ensure!(data["kind"] == "reaction");
        // Reject missing nulls, private metadata, non-emoji strings and
        // any attempt to smuggle a reply or posting grant through an offer.
        ensure!(fields.len() == 8 + usize::from(fields.contains_key("requestId")));
        for key in ["emoji", "previousEmoji"] {
            let value = fields.get(key).context("Missing reaction")?;
            ensure!(value.is_null() || value.as_str().and_then(emojis::get).is_some());
        }
        ensure!(data["emoji"] != data["previousEmoji"]);
        if let Some(request) = fields.get("requestId") {
            ensure!(
                request
                    .as_str()
                    .is_some_and(crate::store::bot_messages::valid_bot_request_id)
            );
        }
    } else {
        ensure!(fields.len() == 7);
        ensure!(matches!(
            data["kind"].as_str(),
            Some("dm" | "mention" | "reply")
        ));
        ensure!(
            data["text"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.len() <= 4000)
        );
    }
    for key in ["chatId", "senderId", "eventId", "messageId"] {
        let value = data[key].as_str().context("Missing reference")?;
        ensure!(!value.is_empty() && value.len() <= 128);
        // These opaque identifiers correlate previously delivered chats, events,
        // and messages across node upgrades. Keep the original namespace bytes.
        let scoped = digest(crate::protocol::bot_contact_v1(peer, key, value).as_bytes());
        data[key] = if key == "eventId" || key == "messageId" {
            json!(Uuid::from_bytes(scoped[..16].try_into()?))
        } else {
            json!(B64.encode(scoped))
        };
    }
    Ok(data)
}

pub(crate) async fn serve(db: Shared, conn: Connection) {
    let _ = timeout(Duration::from_secs(350), serve_inner(db, conn)).await;
}

async fn serve_inner(db: Shared, conn: Connection) -> Result<()> {
    let peer = conn.remote_id();
    let (hub, mut out, mut input, request, snapshot) = timeout(DEADLINE, async {
        let (out, mut input) = conn.accept_bi().await?;
        let request: Request = read(&mut input).await?;
        let hub = db
            .run(|s| {
                Ok(s.bots
                    .clone()
                    .filter(|h| h.owner() == s.key.public() && !s.is_deleted().unwrap_or(true)))
            })
            .await?
            .context("Inactive")?;
        let mut snapshot = authorize(&hub, peer, &request)?;
        if crate::federation::peer_protocol(conn.alpn()) == ALPN
            && crate::store::activity::is_png(&snapshot.bot.photo)
        {
            snapshot.bot.photo = None;
        }
        Ok::<_, anyhow::Error>((hub, out, input, request, snapshot))
    })
    .await??;
    if let Request::Offer {
        id,
        epoch,
        generation,
        reaction_in_group,
        progress,
    } = &request
    {
        let (channel, mut rx) = mpsc::channel(1);
        {
            let mut offers = hub.0.remotes.offers.lock().unwrap();
            offers.retain(|o| !o.channel.is_closed());
            ensure!(offers.len() < 16);
            offers.push_back(Offer {
                bot: *id,
                epoch: *epoch,
                generation: *generation,
                feedback: reaction_in_group.is_some(),
                progress: *progress,
                channel,
            });
        }
        hub.notify_bots();
        let mut pulling = true;
        loop {
            let (cmd, result) = tokio::select! {
                biased;
                _=hub.wait_retired()=>return Ok(()),
                value=rx.recv()=>value.context("No consumer")?,
                _=conn.closed()=>return Ok(()),
                _=tokio::time::sleep(OFFER),if pulling=>return Ok(()),
            };
            authorize(&hub, peer, &request)?;
            let done = matches!(cmd, Command::Ack);
            let response = timeout(DEADLINE, async {
                write(&mut out, &cmd).await?;
                let data: Value = read(&mut input).await?;
                if pulling {
                    let event = frame(peer, data, reaction_in_group.is_some())?;
                    // Enforce here too. Older importing nodes won't check
                    // policy and a peer cannot select a local group.
                    ensure!(reaction_in_group.is_some() || snapshot.permits(&event));
                    Ok(event)
                } else {
                    Ok(data)
                }
            })
            .await??;
            authorize(&hub, peer, &request)?;
            ensure!(result.send(response).is_ok());
            if done {
                break;
            }
            pulling = false;
        }
    } else {
        write(&mut out, &snapshot).await?;
    }
    out.finish()?;
    let _ = timeout(Duration::from_secs(2), out.stopped()).await;
    Ok(())
}

// A source opens a short-lived stream per eligible event. Neither the
// destination nor event can be selected by the hosting node.
async fn deliver(
    hub: &Hub,
    local: EndpointId,
    remote: Remote,
    store: Shared,
    event: Uuid,
    reaction_in_group: Option<bool>,
    progress: bool,
) -> Result<()> {
    let generation = hub.profile(local)?.context("Missing import")?.generation;
    let epoch = hub.epoch(hub.owner(), local)?.0;
    let (_conn, mut out, mut input) = timeout(
        DEADLINE,
        call(
            hub,
            remote.node,
            Request::Offer {
                id: remote.id,
                epoch,
                generation,
                reaction_in_group,
                progress,
            },
        ),
    )
    .await??;
    ensure!(matches!(
        timeout(OFFER + DEADLINE, read::<Command>(&mut input)).await??,
        Command::Pull
    ));
    let data = store
        .run(move |s| match reaction_in_group {
            Some(group) => Ok(s
                .next_feedback(local, false)?
                .filter(|(_, g)| *g == group)
                .map(|(frame, _)| frame)),
            None => s.next_bot_event(local),
        })
        .await?
        .context("No longer eligible")?;
    ensure!(data["eventId"] == json!(event));
    ensure!(hub.epoch(hub.owner(), local)?.0 == epoch);
    write(&mut out, &data).await?;
    let target = Target::from(store);
    // Bound the number of activity frames separately from replies. The
    // 300s event deadline allows up to 100 normal 3s typing refreshes.
    let mut updates = 0;
    let mut replies = 0;
    loop {
        match read(&mut input).await? {
            cmd @ (Command::Delivered | Command::Typing { .. }) => {
                updates += 1;
                ensure!(progress && data["kind"] == "dm" && updates <= 256);
                let active = if let Command::Typing { active } = cmd {
                    Some(active)
                } else {
                    None
                };
                target.progress(local, event, generation, active).await?;
                write(&mut out, &true).await?;
            }
            Command::Reply { key, text } => {
                replies += 1;
                ensure!(reaction_in_group.is_none() && replies < 32);
                ensure!(
                    (1..=128).contains(&key.len())
                        && key
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                );
                ensure!(!text.trim().is_empty() && text.len() <= 4000);
                target.reply(local, event, key, text, generation).await?;
                write(&mut out, &true).await?;
            }
            Command::Ack => {
                target.ack(local, event, generation).await?;
                write(&mut out, &true).await?;
                out.finish()?;
                let _ = timeout(Duration::from_secs(2), out.stopped()).await;
                return Ok(());
            }
            _ => anyhow::bail!("Unexpected request"),
        }
    }
}

async fn worker(hub: Hub, local: EndpointId, remote: Remote) -> Result<()> {
    let mut wake = hub.subscribe();
    let mut cursor = 0;
    let mut reactions = false;
    let mut progress = false;
    let mut refresh = tokio::time::Instant::now();
    loop {
        wake.borrow_and_update();
        if tokio::time::Instant::now() >= refresh {
            let Ok(snapshot) = inspect(&hub, remote, Request::Refresh { id: remote.id }).await
            else {
                let changed = {
                    let state = hub.state()?;
                    ensure!(!state.retired);
                    state.db.execute(
                        "UPDATE bots SET external_status='offline' WHERE id=? AND external_status='connected' AND NOT removed",
                        [local.to_string()],
                    )?
                };
                if changed > 0 {
                    hub.changed();
                }
                tokio::time::sleep(OFFER).await;
                continue;
            };
            save(&hub, remote, &snapshot, false)?;
            reactions = snapshot.reactions;
            progress = snapshot.progress;
            if snapshot.bot.status == "removed" {
                return Ok(());
            }
            refresh = tokio::time::Instant::now() + OFFER;
        }
        if hub.profile(local)?.is_some_and(|p| p.status == "connected") {
            let stores = hub.stores();
            let mut offered = false;
            for _ in 0..stores.len() {
                let store = stores[cursor % stores.len()].clone();
                cursor = (cursor + 1) % stores.len();
                if let Some((data, scope)) = store
                    .run(move |s| {
                        if let Some(frame) = s.next_bot_event(local)? {
                            return Ok(Some((frame, None)));
                        }
                        if reactions {
                            return Ok(s
                                .next_feedback(local, false)?
                                .map(|(frame, group)| (frame, Some(group))));
                        }
                        Ok(None)
                    })
                    .await?
                {
                    let event = serde_json::from_value(data["eventId"].clone())?;
                    let result = timeout(
                        Duration::from_secs(360),
                        deliver(&hub, local, remote, store, event, scope, progress),
                    )
                    .await;
                    if !matches!(result, Ok(Ok(()))) {
                        refresh = tokio::time::Instant::now();
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                    offered = true;
                    break;
                }
            }
            if offered {
                continue;
            }
        }
        tokio::select! {
            _=tokio::time::sleep_until(refresh)=>{},
            _=wake.changed()=>{},
        }
    }
}

fn launch(hub: &Hub) -> Result<()> {
    let state = hub.state()?;
    ensure!(!state.retired);
    let mut stmt = state.db.prepare(
        "SELECT bot,node,remote FROM bot_hosts JOIN bots ON bots.id=bot_hosts.bot WHERE NOT removed"
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let local = row.get::<_, String>(0)?.parse()?;
        let remote = Remote {
            node: row.get::<_, String>(1)?.parse()?,
            id: row.get::<_, String>(2)?.parse()?,
        };
        if hub.0.remotes.working.lock().unwrap().insert(local) {
            let hub = hub.clone();
            tokio::spawn(async move {
                tokio::select! {
                    biased;
                    _=hub.wait_retired()=>{},
                    result=worker(hub.clone(),local,remote)=>if result.is_err(){eprintln!("Imported bot refresh interrupted")}
                }
                hub.0.remotes.working.lock().unwrap().remove(&local);
            });
        }
    }
    Ok(())
}

pub(crate) fn start(hub: Hub, ep: Endpoint, relay: Relays) {
    if hub.retired() || hub.0.remotes.network.set((ep, relay)).is_err() {
        return;
    }
    tokio::spawn(async move {
        let mut rx = hub.0.changes.subscribe();
        while !hub.retired() {
            rx.borrow_and_update();
            if launch(&hub).is_err() {
                eprintln!("Imported bot registry unavailable")
            }
            tokio::select! {_=hub.wait_retired()=>break,_=tokio::time::sleep(OFFER)=>{},_=rx.changed()=>{}}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{federation, store::group_device::Action};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};

    #[tokio::test]
    async fn signed_enrollment_and_scoped_remote_delivery() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
        let relay = Server::spawn(config).await?;
        let relays = Relays::configured(vec![
            format!("http://{}", relay.http_addr().unwrap()).parse()?,
        ])
        .unwrap();
        let node = async |name: &str| -> Result<_> {
            let data = tmp.path().join(name);
            let store = Store::open(&data, Some(name))?;
            let ep =
                federation::bind_primary(store.key.clone(), relays.clone(), true, None).await?;
            let hub = Hub::open(&data, ep.id(), name, vec![])?;
            let db = Shared::new(store);
            hub.attach(&db).await?;
            start(hub.clone(), ep.clone(), relays.clone());
            Ok((db, hub, ep))
        };
        let (db, host, ep) = node("Host").await?;
        let (user, home, client) = node("Home").await?;
        let listener = tokio::spawn(federation::listen(db.clone(), ep.clone()));
        let exercise = async {
            tokio::join!(ep.online(), client.online());
            let owner = host.owner();
            let me = home.owner();
            let created = host.admin(
                "create",
                json!({"requestId":Uuid::new_v4(),"name":"Scout","description":"Hikes"}),
                &[owner],
            )?;
            let bot = serde_json::from_value(created["id"].clone())?;
            let detail = host.admin("detail", json!({"id":bot}), &[owner])?;
            let session = host
                .authenticate_worker(detail["token"].as_str().unwrap(), "direct", true)
                .unwrap();
            let old = link(&host, bot, false).await?;
            assert!(parse(&(old.clone() + "x")).is_err());
            let url = link(&host, bot, true).await?;
            let info = parse(&url)?;
            assert_eq!(info.node, owner);
            assert!(admin(&home, "preview", json!({"link":old})).await.is_err());
            let photo = crate::store::activity::test_png(48, 48)?;
            host.admin(
                "edit",
                json!({"id":bot,"name":"Scout","description":"Updated hikes","photo":photo}),
                &[owner],
            )?;
            assert_eq!(link(&host, bot, false).await?, url);
            let preview = admin(&home, "preview", json!({"link":url})).await?;
            assert_eq!(preview["bot"]["photo"], photo);
            assert_eq!(preview["bot"]["operator"], "Host");
            assert_eq!(preview["bot"]["description"], "Updated hikes");
            assert!(preview["bot"].get("token").is_none());
            assert!(authorize(&host, me, &Request::Refresh { id: bot }).is_err());
            let imported = admin(&home, "import", json!({"link":url,"id":bot})).await?;
            let local = serde_json::from_value(imported["id"].clone())?;
            assert_eq!(
                home.profile(local)?.unwrap().photo.as_deref(),
                Some(photo.as_str())
            );
            assert_ne!(local, bot);
            assert!(!home.assigned(me, local)?);
            assert!(home.admin("detail", json!({"id":local}), &[me]).is_err());
            assert!(link(&home, local, false).await.is_err());
            link(&host, bot, true).await?;
            assert!(
                admin(&home, "import", json!({"link":url,"id":bot}))
                    .await
                    .is_err()
            );
            home.admin(
                "assign",
                json!({"id":local,"people":[me],"assigned":true}),
                &[me],
            )?;
            home.refresh().await?;
            let edit = serde_json::from_value(json!({
                "id":local,"profileVersion":1,"name":"Spoof","description":"Imported"
            }))?;
            assert!(matches!(
                home.edit_profile(me, edit)
                    .unwrap_err()
                    .downcast_ref::<crate::store::Denied>(),
                Some(crate::store::Denied::BotOwner)
            ));
            let mut wake = host.subscribe();
            let (token, group, revision) = user
                .run(move |s| {
                    s.submit(local, Uuid::new_v4(), "Which hike?".into(), None)?;
                    let group = s.create_group(Some("Private"), &[])?;
                    s.send_group(&group, Uuid::new_v4(), "Do not disclose", None, None)?;
                    Ok((s.test_device()?, group, s.bot_access_revision(local)?))
                })
                .await?;
            let added = user
                .add_group_bot(
                    token.clone(),
                    local,
                    group.clone(),
                    Uuid::new_v4(),
                    revision.clone(),
                )
                .await?;
            for (body, mentions) in [
                ("Scout", vec![]),
                (
                    "Scout hello",
                    vec![json!({"id":local,"start":0,"length":5})],
                ),
            ] {
                user.group_action(
                    token.clone(),
                    serde_json::from_value::<Action>(json!({
                    "action":"send","group":group,"submissionId":Uuid::new_v4(),"body":body,"mentions":mentions,"botAccessRevision":added["botAccessRevision"]
                    }))?,
                )
                .await?;
            }
            let mut sources = Vec::new();
            for (kind, text) in [("dm", "Which hike?"), ("mention", "Scout hello")] {
                let (target, event) = loop {
                    if let Some(pair) = pending(&host, &session).await {
                        break pair;
                    }
                    wake.changed().await?;
                };
                assert_eq!(event["kind"], kind);
                assert_eq!(event["text"], text);
                assert_eq!(event.as_object().unwrap().len(), 7);
                assert!(!event.to_string().contains(&me.to_string()));
                let id = serde_json::from_value(event["eventId"].clone())?;
                if kind == "dm" {
                    target.progress(bot, id, session.generation, None).await?;
                    target
                        .progress(bot, id, session.generation, Some(true))
                        .await?;
                    let page = user.run(|s| s.sync(0)).await?;
                    assert_eq!(page.messages[0].status, "delivered");
                    assert_eq!(page.typing, vec![local]);
                    target
                        .progress(bot, id, session.generation, Some(false))
                        .await?;
                    assert!(user.run(|s| s.sync(0)).await?.typing.is_empty());
                }
                for _ in 0..2 {
                    target
                        .reply(bot, id, kind.into(), "Pine Loop".into(), session.generation)
                        .await?;
                }
                target.ack(bot, id, session.generation).await?;
                sources.push(event);
            }
            // React to both replies on the importing node and verify the
            // host receives only scoped, correlated feedback, never owner.
            let dm = user
                .run(move |s| {
                    let id = s
                        .sync(0)?
                        .messages
                        .into_iter()
                        .find(|m| m.sender == local)
                        .unwrap()
                        .id;
                    s.device_activity(
                        "/v1/activity",
                        json!({"peer":local,"reaction":{"sender":local,"id":id,"emoji":"🔥"}}),
                    )?;
                    Ok(id)
                })
                .await?;
            let page = user
                .group_action(token.clone(), Action::Sync { after: 0 })
                .await?;
            let reply = page["messages"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["sender"] == json!(local))
                .unwrap();
            user.group_action(
                token.clone(),
                serde_json::from_value(json!({
                    "action":"reaction","group":group,"sender":local,"id":reply["id"],"emoji":"🔥"
                }))?,
            )
            .await?;
            for source in sources {
                let (target, event) = loop {
                    if let Some(pair) = pending(&host, &session).await {
                        break pair;
                    }
                    wake.changed().await?;
                };
                assert_eq!(event["kind"], "reaction");
                assert_eq!(event["chatId"], source["chatId"]);
                assert_eq!(event["senderId"], source["senderId"]);
                assert_eq!(event["requestId"], source["kind"]);
                assert_eq!(event["emoji"], "🔥");
                assert_eq!(event.as_object().unwrap().len(), 9);
                assert_ne!(event["messageId"], json!(dm));
                assert_ne!(event["messageId"], reply["id"]);
                target
                    .ack(
                        bot,
                        serde_json::from_value(event["eventId"].clone())?,
                        session.generation,
                    )
                    .await?;
            }
            assert!(user.run(move |s| s.next_bot_event(local)).await?.is_none());
            assert_eq!(
                user.run(move |s| Ok(s
                    .sync(0)?
                    .messages
                    .iter()
                    .filter(|m| m.sender == local)
                    .count()))
                    .await?,
                1
            );
            host.admin("pause", json!({"id":bot,"paused":true}), &[owner])?;
            assert!(!session.valid());
            assert!(
                authorize(
                    &host,
                    me,
                    &Request::Offer {
                        id: bot,
                        epoch: 1,
                        generation: 1,
                        reaction_in_group: None,
                        progress: false,
                    }
                )
                .is_err()
            );
            let remote = Remote {
                node: owner,
                id: bot,
            };
            let paused = inspect(&home, remote, Request::Refresh { id: bot }).await?;
            save(&home, remote, &paused, false)?;
            assert!(
                user.run(move |s| s.submit(local, Uuid::new_v4(), "No delivery".into(), None))
                    .await
                    .is_err()
            );
            host.admin("pause", json!({"id":bot,"paused":false}), &[owner])?;
            let resumed = inspect(&home, remote, Request::Refresh { id: bot }).await?;
            save(&home, remote, &resumed, false)?;
            home.refresh().await?;
            assert!(
                user.run(move |s| s.check_bot_revision(local, &revision))
                    .await
                    .is_err()
            );
            let stale = serde_json::from_value::<Action>(json!({
                "action":"send","group":group,"submissionId":Uuid::new_v4(),"body":"Scout stale",
                "mentions":[{"id":local,"start":0,"length":5}],"botAccessRevision":added["botAccessRevision"]
            }))?;
            assert!(user.group_action(token, stale).await.is_err());
            let archive = tmp.path().join("Retired");
            let retired = Hub::open(&archive, me, "Retired", vec![])?;
            let imported = save(&retired, remote, &resumed, true)?;
            retired.retire(me)?;
            drop(retired);
            let retired = Hub::open(&archive, me, "Retired", vec![])?;
            assert!(retired.retired());
            assert_eq!(retired.profile(imported)?.unwrap().status, "removed");
            assert!(save(&retired, remote, &resumed, true).is_err());
            assert!(launch(&retired).is_err());
            // A selected group is always local to the hosting owner. Only
            // the two effective booleans travel with an imported profile.
            let restricted = serde_json::from_value(json!({
                "revision":0,"directMessages":false,"ownerAlerts":true,
                "groupMode":"selected","groups":["private-group"]
            }))?;
            host.set_access(bot, restricted)?;
            let lease = host
                .authenticate(detail["token"].as_str().unwrap(), "direct")
                .unwrap();
            let changed = inspect(&home, remote, Request::Refresh { id: bot }).await?;
            assert!(!serde_json::to_string(&changed)?.contains("private-group"));
            assert!(
                authorize(
                    &host,
                    me,
                    &Request::Offer {
                        id: bot,
                        epoch: changed.epoch,
                        generation: lease.generation,
                        reaction_in_group: None,
                        progress: false,
                    }
                )
                .is_err()
            );
            save(&home, remote, &changed, false)?;
            home.refresh().await?;
            assert!(!home.permits_group(local, me, &group)?);
            assert!(
                user.run(move |s| s.submit(local, Uuid::new_v4(), "Denied".into(), None))
                    .await
                    .is_err()
            );
            host.admin("remove", json!({"id":bot}), &[owner])?;
            let removed = inspect(&home, remote, Request::Refresh { id: bot }).await?;
            save(&home, remote, &removed, false)?;
            assert!(!home.assigned(me, local)?);
            Ok::<_, anyhow::Error>(())
        };
        timeout(Duration::from_secs(40), exercise).await??;
        listener.abort();
        client.close().await;
        ep.close().await;
        relay.shutdown().await?;
        Ok(())
    }
}
