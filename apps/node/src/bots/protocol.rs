//! The bot opens one bidirectional stream on the node owner's endpoint.
//! This protocol grants no device session or free-form destination selector.
use super::{Hub, Session, profiles};
use crate::store::{
    Denied, Shared,
    bot_messages::{BotPhoto, valid_bot_request, valid_bot_request_id},
    images::MAX_JPEG,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, BufReader},
    time::{Instant, timeout, timeout_at},
};
use uuid::Uuid;

pub(crate) const ALPN: &[u8] = b"pepper/bot/1";
const MAX_LINE: usize = 65536;
const MEDIA_CHUNK: usize = 32 * 1024;
const AUTH: Duration = Duration::from_secs(10);
const IDLE: Duration = Duration::from_secs(60);
const PROCESSING: Duration = Duration::from_secs(300);

// Never return parser errors, offending input, tokens or store diagnostics.
#[derive(Debug, PartialEq)]
enum End {
    Closed,
    Invalid,
    Unauthorized,
    Busy,
    Forbidden,
    NotFound,
    EditUnsupported,
    Unavailable,
}
type Result<T> = std::result::Result<T, End>;

// A lost upstream connection should allow the worker to retry the same
// event. An explicit denial (e.g. a stale grant) must end that exchange.
fn action_error(error: anyhow::Error) -> End {
    match error.downcast_ref::<Denied>() {
        Some(Denied::BotPostMissing) => End::NotFound,
        Some(Denied::BotEditUnsupported) => End::EditUnsupported,
        Some(_) => End::Forbidden,
        None => End::Unavailable,
    }
}

struct Options {
    group_typing: bool,
    ui: bool,
    apps: bool,
    packs: bool,
    activity: bool,
    personal: bool,
    group: bool,
    group_changes: bool,
    instances: bool,
    tiles: bool,
    owner_photos: bool,
    owner_voice: bool,
    owner_times: bool,
    edit: bool,
    delete: bool,
}

fn feedback<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Pack(crate::store::bot_ui::packs::Frame),
    Auth {
        token: String,
        #[serde(default)]
        capabilities: Vec<String>,
        #[serde(default)]
        owner_photos: bool,
    },
    #[serde(rename = "groupApp")]
    GroupApp {
        view_id: String,
        name: String,
        description: String,
        #[serde(default)]
        instances: bool,
        #[serde(default, deserialize_with = "feedback")]
        creation: Option<Value>,
    },
    Ui {
        request_id: String,
        target: String,
        view: Value,
        #[serde(default)]
        notify: bool,
        #[serde(default)]
        change_event_id: Option<Uuid>,
    },
    #[serde(rename = "appNotice")]
    AppNotice {
        request_id: String,
        target: String,
        view_id: String,
        text: String,
        notify: bool,
        #[serde(default, deserialize_with = "feedback")]
        feedback: Option<Value>,
    },
    Withdraw {
        request_id: String,
        target: String,
        surface: String,
        view_id: String,
    },
    Ping {},
    Delivered {
        event_id: Uuid,
    },
    Typing {
        event_id: Uuid,
        active: bool,
    },
    #[serde(rename = "readPhoto")]
    ReadPhoto {
        event_id: Uuid,
        offset: usize,
    },
    #[serde(rename = "readVoice")]
    ReadVoice {
        event_id: Uuid,
        offset: usize,
    },
    Photo {
        request_id: String,
        offset: usize,
        data: String,
    },
    Post {
        destination_id: String,
        request_id: String,
        text: String,
    },
    Edit {
        destination_id: String,
        request_id: String,
        #[serde(with = "uuid::serde::hyphenated")]
        message_id: Uuid,
        text: String,
        #[serde(default)]
        notify: bool,
    },
    Delete {
        destination_id: String,
        request_id: String,
        #[serde(with = "uuid::serde::hyphenated")]
        message_id: Uuid,
    },
    Notify {
        request_id: String,
        text: String,
        #[serde(default, deserialize_with = "photo_hash")]
        photo_sha256: Option<String>,
    },
    Reply {
        event_id: Uuid,
        request_id: String,
        text: String,
        #[serde(default, deserialize_with = "photo_hash")]
        photo_sha256: Option<String>,
    },
    Ack {
        event_id: Uuid,
    },
}

// Only an absent key requests a text-only send. Never silently drop a photo.
fn photo_hash<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

// One bounded, disposable upload per authenticated stream. There are no
// account-wide upload handles and no lookup by a worker-supplied hash.
#[derive(Default)]
struct Upload {
    id: String,
    bytes: Vec<u8>,
}

fn media_digest(bytes: &[u8]) -> String {
    crate::store::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// ownerPhotos v1 only accepts JPEG. Keep the original in the transcript and
// prepare one disposable rendition per pending event, outside the store lock.
fn worker_photo(bytes: Vec<u8>, mut descriptor: Value) -> anyhow::Result<(Value, Vec<u8>)> {
    let jpeg = if bytes.starts_with(&[0xff, 0xd8]) {
        bytes
    } else {
        let mut decoder = png::Decoder::new_with_limits(
            std::io::Cursor::new(bytes),
            png::Limits { bytes: 1024 * 1024 },
        );
        decoder.set_ignore_text_chunk(true);
        decoder.set_ignore_iccp_chunk(true);
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let mut reader = decoder.read_info()?;
        let (width, height) = reader.info().size();
        anyhow::ensure!((1..=1600).contains(&width) && (1..=1600).contains(&height));
        let mut pixels = vec![0; reader.output_buffer_size().ok_or(Denied::Invalid)?];
        let info = reader.next_frame(&mut pixels)?;
        let channels = info.color_type.samples();
        let mut stride = 1;
        loop {
            let w = width.div_ceil(stride) as u16;
            let h = height.div_ceil(stride) as u16;
            let mut rgb = Vec::with_capacity(usize::from(w) * usize::from(h) * 3);
            for row in pixels.chunks_exact(info.line_size).step_by(stride as usize) {
                for pixel in row.chunks_exact(channels).step_by(stride as usize) {
                    let (color, alpha) = match *pixel {
                        [r, g, b, a] => ([r, g, b], a),
                        [v, a] => ([v; 3], a),
                        _ => anyhow::bail!("invalid owner photo"),
                    };
                    // Composite over white so fully transparent pixels reveal no hidden color.
                    rgb.extend(color.map(|c| {
                        (255 - ((255 - u32::from(c)) * u32::from(alpha) + 127) / 255) as u8
                    }));
                }
            }
            let mut jpeg = Vec::new();
            jpeg_encoder::Encoder::new(&mut jpeg, 85).encode(
                &rgb,
                w,
                h,
                jpeg_encoder::ColorType::Rgb,
            )?;
            if jpeg.len() <= MAX_JPEG {
                descriptor["width"] = json!(w);
                descriptor["height"] = json!(h);
                break jpeg;
            }
            anyhow::ensure!(stride < 16);
            stride *= 2;
        }
    };
    descriptor["size"] = json!(jpeg.len());
    descriptor["sha256"] = json!(media_digest(&jpeg));
    Ok((descriptor, jpeg))
}

impl Upload {
    fn append(&mut self, id: &str, offset: usize, data: &str) -> Result<usize> {
        if !valid_bot_request_id(id) || offset != self.bytes.len() || (offset != 0 && id != self.id)
        {
            return Err(End::Invalid);
        }
        let bytes = STANDARD.decode(data).map_err(|_| End::Invalid)?;
        if !(1..=MEDIA_CHUNK).contains(&bytes.len()) || offset + bytes.len() > MAX_JPEG {
            return Err(End::Invalid);
        }
        if offset == 0 {
            self.id = id.to_owned();
        }
        self.bytes.extend_from_slice(&bytes);
        Ok(self.bytes.len())
    }

    async fn finish(
        &mut self,
        id: &str,
        text: &str,
        hash: Option<String>,
    ) -> Result<Option<BotPhoto>> {
        let Some(hash) = hash else {
            return if self.bytes.is_empty() && valid_bot_request(id, text) {
                Ok(None)
            } else {
                Err(End::Invalid)
            };
        };
        if self.id != id || self.bytes.is_empty() || text.len() > 4000 {
            return Err(End::Invalid);
        }
        let upload = std::mem::take(self);
        tokio::task::spawn_blocking(move || {
            if hash != media_digest(&upload.bytes) {
                return Err(End::Invalid);
            }
            BotPhoto::decode(upload.bytes)
                .map(Some)
                .map_err(|_| End::Invalid)
        })
        .await
        .map_err(|_| End::Unavailable)?
    }
}

async fn read(input: &mut (impl AsyncBufRead + Unpin)) -> Result<Request> {
    let mut line = vec![];
    input
        .take(MAX_LINE as u64 + 1)
        .read_until(b'\n', &mut line)
        .await
        .map_err(|_| End::Closed)?;
    match line.pop() {
        None => Err(End::Closed),
        Some(b'\n') => serde_json::from_slice(&line).map_err(|_| End::Invalid),
        Some(_) => Err(End::Invalid),
    }
}

async fn write(out: &mut SendStream, frame: Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(&frame).map_err(|_| End::Unavailable)?;
    if bytes.len() > MAX_LINE {
        return Err(End::Unavailable);
    }
    bytes.push(b'\n');
    timeout(AUTH, out.write_all(&bytes))
        .await
        .map_err(|_| End::Closed)?
        .map_err(|_| End::Closed)
}

pub(crate) async fn serve(
    db: Shared,
    connection: Connection,
    slot: tokio::sync::OwnedSemaphorePermit,
) {
    let deadline = Instant::now() + AUTH;
    let Ok(Ok((mut out, recv))) = timeout_at(deadline, connection.accept_bi()).await else {
        return;
    };
    let mut input = BufReader::new(recv);
    let auth = async {
        let Request::Auth {
            token,
            capabilities,
            owner_photos,
        } = read(&mut input).await?
        else {
            return Err(End::Invalid);
        };
        let hub = db
            .run(|s| {
                if s.is_deleted()? {
                    return Ok(None);
                }
                Ok(s.bots.clone().filter(|hub| hub.owner() == s.key.public()))
            })
            .await
            .map_err(|_| End::Unavailable)?
            .ok_or(End::Unauthorized)?;
        let route = crate::federation::selected_path(&connection);
        tokio::task::spawn_blocking(move || {
            let mut session = hub
                .authenticate_worker(&token, route, capabilities.iter().any(|s| s == "reactions"))
                .map_err(|code| match code {
                    "already_connected" => End::Busy,
                    "unavailable" => End::Unavailable,
                    _ => End::Unauthorized,
                })?;
            let ui = capabilities.iter().any(|s| s == "ui.v1");
            let apps = ui && capabilities.iter().any(|s| s == "ui.apps.v1");
            let activity = apps && capabilities.iter().any(|s| s == "ui.activity.v1");
            let group = apps && capabilities.iter().any(|s| s == "ui.group.v1");
            let options = Options {
                group_typing: capabilities.iter().any(|s| s == "typing.group.v1"),
                ui,
                apps,
                packs: apps && capabilities.iter().any(|s| s == "ui.packs.v1"),
                activity,
                tiles: activity && capabilities.iter().any(|s| s == "ui.tiles.v1"),
                instances: apps && capabilities.iter().any(|s| s == "ui.instances.v1"),
                group,
                group_changes: group
                    && activity
                    && capabilities.iter().any(|s| s == "ui.groupChanges.v1"),
                personal: activity && capabilities.iter().any(|s| s == "ui.personal.v1"),
                owner_photos,
                owner_voice: capabilities.iter().any(|s| s == "ownerVoice"),
                owner_times: capabilities.iter().any(|s| s == "ownerTimes"),
                edit: capabilities.iter().any(|s| s == "edit"),
                delete: capabilities.iter().any(|s| s == "delete"),
            };
            session.direct_cards =
                options.personal && capabilities.iter().any(|s| s == "ui.direct.v1");
            Ok((hub, Arc::new(session), options))
        })
        .await
        .map_err(|_| End::Unavailable)?
    };
    let end = match timeout_at(deadline, auth).await {
        Err(_) => return,
        Ok(Err(end)) => end,
        Ok(Ok((hub, session, options))) => {
            // After authentication the one-consumer lease per bot bounds
            // concurrency. Leave capacity for other bots to authenticate.
            drop(slot);
            tokio::select! {
                biased;
                _ = session.cancelled() => End::Unauthorized,
                _ = connection.closed() => return,
                Err(end) = run(&db, &hub, &session, options, &mut input, &mut out) => end,
            }
        }
    };
    let code = match end {
        End::Closed => return,
        End::Invalid => "invalid_frame",
        End::Unauthorized => "unauthorized",
        End::Busy => "busy",
        End::Forbidden => "forbidden",
        End::NotFound => "not_found",
        End::EditUnsupported => "edit_unsupported",
        End::Unavailable => "unavailable",
    };
    // Keep the connection alive long enough for QUIC to deliver the error.
    if write(&mut out, json!({"type":"error","code":code}))
        .await
        .is_ok()
        && out.finish().is_ok()
    {
        let _ = timeout(Duration::from_secs(2), out.stopped()).await;
    }
}

enum OwnerMedia {
    Photo(Vec<u8>),
    Voice(Vec<u8>),
}

// Bind the reply right to the store and event we actually delivered. Never
// use any sender, account or chat identifier supplied by the bot.
struct Pending {
    store: profiles::Target,
    media: Option<OwnerMedia>,
    group_typing: bool,
    dm: bool,
    owner_dm: bool,
    direct_target: Option<String>,
    feedback: bool,
    action: bool,
    event: Uuid,
    deadline: Instant,
}

// These are the only personal addresses a worker may name. The archive
// rechecks the current grant under lock, including on publication retries.
#[derive(Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Account {
    #[serde(skip)]
    id: iroh::EndpointId,
    sender_id: String,
    target: String,
    owner: bool,
}

async fn accounts(hub: &Hub, session: &Session) -> Result<Vec<Account>> {
    let bot = session.id;
    let owner = hub.owner();
    let mut accounts = Vec::new();
    for store in hub.stores() {
        if let Some(account) = store
            .run(move |s| {
                let id = s.account.id;
                Ok(s.personal_ui_account(bot)?
                    .map(|(sender_id, target)| Account {
                        id,
                        sender_id,
                        target,
                        owner: id == owner,
                    }))
            })
            .await
            .map_err(|_| End::Unavailable)?
        {
            accounts.push(account);
        }
    }
    if !session.valid() {
        return Err(End::Unauthorized);
    }
    Ok(accounts)
}

#[derive(Clone, Copy)]
enum Queue {
    Messages,
    Actions,
    Seen,
}

async fn next(
    hub: &Hub,
    session: &Arc<Session>,
    cursor: &mut usize,
    options: &Options,
    addresses: &[Account],
    out: &mut SendStream,
) -> Result<Option<Pending>> {
    // Rotate messages, app actions and progress independently, so traffic
    // from one account cannot starve another. Group actions live at the host.
    let mut queues: Vec<_> = hub
        .stores()
        .into_iter()
        .map(|s| (s, Queue::Messages))
        .collect();
    if options.ui {
        let mut add = |store: Shared| {
            if options.activity {
                queues.push((store.clone(), Queue::Seen));
            }
            queues.push((store, Queue::Actions));
        };
        if let Some(owner) = hub.store(hub.owner()) {
            add(owner);
        }
        for account in addresses.iter().filter(|a| !a.owner) {
            if let Some(store) = hub.store(account.id) {
                add(store);
            }
        }
    }
    let bot = session.id;
    let reactions = session.reactions;
    let personal = options.personal;
    let direct = session.direct_cards;
    // Treat the remote queue as one more entry in the rotation.
    for _ in 0..=queues.len() {
        let index = *cursor % (queues.len() + 1);
        *cursor = (index + 1) % (queues.len() + 1);
        let (store, mut frame) = if let Some((store, queue)) = queues.get(index) {
            let queue = *queue;
            let Some(frame) = store
                .run(move |s| {
                    match queue {
                        Queue::Actions if personal => return s.next_personal_action(bot, direct),
                        Queue::Seen if personal => return s.next_personal_seen(bot),
                        Queue::Actions => return s.next_ui_action(bot),
                        Queue::Seen => return s.next_ui_seen(bot),
                        Queue::Messages => (),
                    }
                    if let Some(mut frame) = s.next_worker_event(bot)? {
                        if direct && frame["kind"] == "dm" {
                            s.route_direct_card(bot, &mut frame)?;
                        }
                        return Ok(Some(frame));
                    }
                    if reactions {
                        return Ok(s.next_feedback(bot, true)?.map(|(frame, _)| frame));
                    }
                    Ok(None)
                })
                .await
                .map_err(|_| End::Unavailable)?
            else {
                continue;
            };
            (store.clone().into(), frame)
        } else if let Some(pair) = profiles::pending(hub, session).await {
            pair
        } else {
            continue;
        };
        // profiles::pending validates and scopes remote frames. Local
        // frames already carry opaque bot-scoped identifiers.
        let event = frame["eventId"]
            .as_str()
            .and_then(|s| s.parse().ok())
            .ok_or(End::Unavailable)?;
        let action = frame["kind"] == "action" || frame["kind"] == "seen";
        if personal
            && (action || frame.get("target").is_some())
            && frame.get("destinationId").is_none()
            && !addresses.iter().any(|a| {
                frame["target"] == a.target
                    && frame["senderId"] == a.sender_id
                    && frame["owner"] == a.owner
            })
        {
            // A grant changed while we scanned. The pending watch update
            // will announce it before we offer the corresponding event.
            continue;
        }
        if action && !options.activity {
            frame
                .as_object_mut()
                .ok_or(End::Invalid)?
                .remove("seenCursor");
        }
        if action && !options.apps {
            frame
                .as_object_mut()
                .ok_or(End::Invalid)?
                .remove("requestId");
        }
        let feedback = frame["kind"] == "reaction";
        if feedback && !reactions {
            return Err(End::Forbidden);
        }
        let dm = frame["kind"] == "dm";
        let group_typing =
            options.group_typing && matches!(frame["kind"].as_str(), Some("mention" | "reply"));
        let owner_dm = frame["owner"] == true && dm;
        if !options.owner_times {
            frame
                .as_object_mut()
                .ok_or(End::Invalid)?
                .remove("createdMs");
        }
        let media = if let Some(descriptor) = frame.get_mut("photo") {
            let profiles::Target::Local(db, _) = &store else {
                return Err(End::Forbidden);
            };
            if !owner_dm || !options.owner_photos {
                return Err(End::Forbidden);
            }
            let lease = Arc::clone(session);
            let bytes = db
                .run(move |s| s.read_bot_photo(&lease, event))
                .await
                .map_err(action_error)?;
            let visual = descriptor.take();
            let (metadata, jpeg) = tokio::task::spawn_blocking(move || worker_photo(bytes, visual))
                .await
                .map_err(|_| End::Unavailable)?
                .map_err(|_| End::Unavailable)?;
            *descriptor = metadata;
            Some(OwnerMedia::Photo(jpeg))
        } else if let Some(descriptor) = frame.get_mut("voice") {
            let profiles::Target::Local(db, _) = &store else {
                return Err(End::Forbidden);
            };
            if !owner_dm || !options.owner_voice {
                return Err(End::Forbidden);
            }
            let lease = Arc::clone(session);
            let bytes = db
                .run(move |s| s.read_bot_voice(&lease, event))
                .await
                .map_err(action_error)?;
            let (bytes, digest) = tokio::task::spawn_blocking(move || {
                let digest = media_digest(&bytes);
                (bytes, digest)
            })
            .await
            .map_err(|_| End::Unavailable)?;
            descriptor["sha256"] = json!(digest);
            Some(OwnerMedia::Voice(bytes))
        } else {
            None
        };
        if !session.valid() {
            return Err(End::Unauthorized);
        }
        let direct_target = frame["target"]
            .as_str()
            .filter(|_| dm && direct)
            .map(str::to_owned);
        write(out, frame).await?;
        return Ok(Some(Pending {
            direct_target,
            group_typing,
            store,
            media,
            dm,
            owner_dm,
            feedback,
            action,
            event,
            deadline: Instant::now() + PROCESSING,
        }));
    }
    Ok(None)
}

fn valid_destination(destination: &str) -> bool {
    destination.strip_prefix("cng_").is_some_and(|suffix| {
        suffix.len() == 32
            && suffix
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

async fn change_post(
    owner_db: &Shared,
    session: &Arc<Session>,
    destination: String,
    request: String,
    message: Uuid,
    text: Option<String>,
    notify: bool,
) -> Result<Value> {
    let valid = match &text {
        Some(body) => valid_bot_request(&request, body),
        None => valid_bot_request_id(&request),
    };
    if !valid || !valid_destination(&destination) {
        return Err(End::Invalid);
    }
    let kind = if text.is_some() { "edited" } else { "deleted" };
    let receipt =
        json!({"type":kind,"destinationId":destination,"requestId":request,"messageId":message});
    let lease = Arc::clone(session);
    owner_db
        .run(move |s| {
            s.mutate_group_bot(
                &lease,
                &destination,
                &request,
                message,
                text.as_deref(),
                notify,
            )
        })
        .await
        .map_err(action_error)?;
    Ok(receipt)
}

async fn group_apps(owner: &Shared, session: &Arc<Session>) -> Result<Value> {
    let lease = Arc::clone(session);
    owner
        .with_store(move |s| s.shared_app_targets(&lease))
        .await
        .map_err(action_error)
}

async fn run(
    owner_db: &Shared,
    hub: &Hub,
    session: &Arc<Session>,
    mut options: Options,
    input: &mut BufReader<RecvStream>,
    out: &mut SendStream,
) -> Result<()> {
    let bot = session.id;
    let generation = session.generation;
    let mut updates = hub.subscribe();
    let mut cursor = 0;
    let lease = Arc::clone(session);
    options.owner_voice = owner_db
        .run(move |s| s.set_owner_inputs(&lease, options.owner_photos, options.owner_voice))
        .await
        .map_err(action_error)?;
    let mut capabilities = vec![
        "reply",
        "ack",
        "notify",
        "post",
        "photo",
        "photoPng",
        "reactions",
        "delivery",
        "typing",
    ];
    if options.group_typing {
        capabilities.push("typing.group.v1");
    }
    if options.owner_photos {
        capabilities.push("ownerPhotos");
    }
    if options.owner_voice {
        capabilities.push("ownerVoice");
    }
    if options.owner_times {
        capabilities.push("ownerTimes");
    }
    if options.ui {
        capabilities.push("ui.v1");
        if options.apps {
            capabilities.push("ui.apps.v1");
            if options.packs {
                capabilities.push("ui.packs.v1");
            }
            if options.instances {
                capabilities.push("ui.instances.v1");
            }
            if options.group {
                capabilities.push("ui.group.v1");
                if options.group_changes {
                    capabilities.push("ui.groupChanges.v1");
                }
            }
            if options.activity {
                capabilities.push("ui.activity.v1");
                if options.tiles {
                    capabilities.push("ui.tiles.v1");
                }
                if options.personal {
                    capabilities.push("ui.personal.v1");
                    if session.direct_cards {
                        capabilities.push("ui.direct.v1");
                    }
                }
            }
        }
    }
    if options.edit {
        capabilities.push("edit");
        capabilities.push("editNotify");
    }
    if options.delete {
        capabilities.push("delete");
    }
    write(
        out,
        json!({"type":"ready","botId":bot,"capabilities":capabilities}),
    )
    .await?;
    let mut addresses = Vec::new();
    if options.personal {
        addresses = accounts(hub, session).await?;
        write(out, json!({"type":"accounts","accounts":addresses})).await?;
    }
    // A .19 node ignores the new capability. Only a negotiated worker
    // sends a declaration and receives the authoritative target snapshot.
    let (meta, creation) = if options.group {
        let Request::GroupApp {
            view_id,
            name,
            description,
            instances,
            creation,
        } = timeout(AUTH, read(input))
            .await
            .map_err(|_| End::Unavailable)??
        else {
            return Err(End::Invalid);
        };
        if instances && !options.instances {
            return Err(End::Invalid);
        }
        (Some((view_id, name, description, instances)), creation)
    } else {
        (None, None)
    };
    let lease = Arc::clone(session);
    owner_db
        .run(move |s| s.declare_group_app(&lease, meta, creation))
        .await
        .map_err(action_error)?;
    let mut shared = Value::Null;
    if options.group {
        shared = group_apps(owner_db, session).await?;
        write(out, shared.clone()).await?;
    }
    let mut pack_upload = None;
    let mut pending = next(hub, session, &mut cursor, &options, &addresses, out).await?;
    let mut upload = Upload::default();
    loop {
        // Keep the same read alive across queue wakeups, including partial UTF-8.
        let idle = Instant::now() + IDLE;
        let request = read(input);
        tokio::pin!(request);
        let request = loop {
            let deadline = pending.as_ref().map_or(idle, |p| idle.min(p.deadline));
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => return Err(End::Unavailable),
                changed = updates.changed(), if pending.is_none() || options.personal || options.group => {
                    changed.map_err(|_| End::Unavailable)?;
                    if options.group {
                        let latest=group_apps(owner_db,session).await?;
                        if shared != latest {
                            shared=latest;
                            write(out,shared.clone()).await?;
                        }
                    }
                    if options.personal {
                        let latest = accounts(hub, session).await?;
                        if latest != addresses {
                            addresses = latest;
                            write(out, json!({"type":"accounts","accounts":addresses})).await?;
                        }
                    }
                    if pending.is_none() {
                        pending = next(hub, session, &mut cursor, &options, &addresses, out).await?;
                    }
                }
                result = &mut request => break result?,
            }
        };
        if !session.valid() {
            return Err(End::Unauthorized);
        }
        match request {
            Request::Auth { .. } | Request::GroupApp { .. } => return Err(End::Invalid),
            Request::Ping {} => write(out, json!({"type":"pong"})).await?,
            Request::Pack(frame) => {
                if !options.packs || !upload.bytes.is_empty() {
                    return Err(End::Forbidden);
                }
                let db = if frame.target.starts_with("cnp_") {
                    addresses
                        .iter()
                        .find(|a| a.target == frame.target)
                        .and_then(|a| hub.store(a.id))
                        .ok_or(End::Forbidden)?
                } else {
                    owner_db.clone()
                };
                let lease = Arc::clone(session);
                let (next, ack) = db
                    .run(move |s| s.upload_pack(&lease, pack_upload, frame))
                    .await
                    .map_err(action_error)?;
                pack_upload = next;
                write(out, ack).await?;
            }
            Request::Typing { event_id, active }
                if pending.as_ref().is_some_and(|p| p.group_typing) =>
            {
                let p = pending
                    .as_ref()
                    .filter(|p| p.event == event_id)
                    .ok_or(End::Forbidden)?;
                // An imported bot has no local group activity route. Never
                // send a legacy federation peer an unsupported command.
                if let profiles::Target::Local(db, lease) = &p.store {
                    timeout_at(
                        p.deadline,
                        db.group_bot_progress(bot, event_id, generation, active, lease.clone()),
                    )
                    .await
                    .map_err(|_| End::Unavailable)?
                    .map_err(action_error)?;
                }
                write(
                    out,
                    json!({"type":"typing","eventId":event_id,"active":active}),
                )
                .await?;
            }
            Request::Delivered { event_id } | Request::Typing { event_id, .. } => {
                let p = pending
                    .as_ref()
                    .filter(|p| p.dm && p.event == event_id)
                    .ok_or(End::Forbidden)?;
                let active = if let Request::Typing { active, .. } = request {
                    Some(active)
                } else {
                    None
                };
                timeout_at(
                    p.deadline,
                    p.store.progress(bot, event_id, generation, active),
                )
                .await
                .map_err(|_| End::Unavailable)?
                .map_err(action_error)?;
                let receipt = match active {
                    None => json!({"type":"delivered","eventId":event_id}),
                    Some(active) => json!({"type":"typing","eventId":event_id,"active":active}),
                };
                write(out, receipt).await?;
            }
            Request::ReadPhoto { event_id, offset } | Request::ReadVoice { event_id, offset } => {
                let voice = matches!(request, Request::ReadVoice { .. });
                let p = pending
                    .as_ref()
                    .filter(|p| p.owner_dm && p.event == event_id)
                    .ok_or(End::Forbidden)?;
                let profiles::Target::Local(db, _) = &p.store else {
                    return Err(End::Forbidden);
                };
                let (kind, data) = match (&p.media, voice) {
                    (Some(OwnerMedia::Photo(bytes)), false) => ("readPhoto", bytes),
                    (Some(OwnerMedia::Voice(bytes)), true) => ("readVoice", bytes),
                    _ => return Err(End::Forbidden),
                };
                if (!voice && offset >= MAX_JPEG) || !offset.is_multiple_of(MEDIA_CHUNK) {
                    return Err(End::Invalid);
                }
                let lease = Arc::clone(session);
                db.run(move |s| {
                    if voice {
                        s.authorize_bot_voice(&lease, event_id)
                    } else {
                        s.authorize_bot_photo(&lease, event_id)
                    }
                })
                .await
                .map_err(action_error)?;
                let remaining = data
                    .get(offset..)
                    .filter(|data| !data.is_empty())
                    .ok_or(End::Forbidden)?;
                let chunk = &remaining[..remaining.len().min(MEDIA_CHUNK)];
                if Instant::now() >= p.deadline {
                    return Err(End::Unavailable);
                }
                if !session.valid() {
                    return Err(End::Unauthorized);
                }
                write(out, json!({"type":kind,"eventId":event_id,"offset":offset,"data":STANDARD.encode(chunk)})).await?;
            }
            Request::Photo {
                request_id,
                offset,
                data,
            } => {
                let next = upload.append(&request_id, offset, &data)?;
                write(
                    out,
                    json!({"type":"photo","requestId":request_id,"offset":next}),
                )
                .await?;
            }
            Request::Ui { .. }
            | Request::AppNotice { .. }
            | Request::Withdraw { .. }
            | Request::Post { .. }
            | Request::Edit { .. }
            | Request::Delete { .. }
            | Request::Ack { .. }
                if !upload.bytes.is_empty() =>
            {
                return Err(End::Invalid);
            }
            command @ (Request::Ui { .. }
            | Request::AppNotice { .. }
            | Request::Withdraw { .. }) => {
                if !options.ui {
                    return Err(End::Forbidden);
                }
                let (target, request_id) = match &command {
                    Request::Ui {
                        target, request_id, ..
                    }
                    | Request::AppNotice {
                        target, request_id, ..
                    }
                    | Request::Withdraw {
                        target, request_id, ..
                    } => (target, request_id),
                    _ => unreachable!(),
                };
                let db = if target.starts_with("cnp_") {
                    let Some(db) = addresses
                        .iter()
                        .find(|a| a.target == *target)
                        .and_then(|a| hub.store(a.id))
                    else {
                        write(
                            out,
                            json!({"type":"rejected","requestId":request_id,"code":"forbidden"}),
                        )
                        .await?;
                        continue;
                    };
                    db
                } else {
                    owner_db.clone()
                };
                let lease = Arc::clone(session);
                let response=db.run(move |s|{
                    let (request_id,result)=match command {
                        Request::Ui{request_id,target,view,notify,change_event_id}=>{
                            let result=if (!options.apps && crate::store::bot_ui::requires_apps(&view))
                                 || (!options.packs && crate::store::bot_ui::app_pack_hash(&view).is_some())
                                 || (!options.activity && crate::store::bot_ui::requires_activity(&view))
                                 || (!options.instances && crate::store::bot_ui::requires_instances(&view))
                                 || (!options.tiles && crate::store::bot_ui::requires_tiles(&view)) {
                                Err(Denied::Invalid.into())
                            } else if let Some(event) = change_event_id {
                                if options.group_changes && !notify {
                                    s.publish_group_change(&lease,&request_id,&target,&view,event)
                                } else {
                                    Err(Denied::Invalid.into())
                                }
                            } else {
                                s.publish_ui(&lease,&request_id,&target,&view,notify)
                            };
                            (request_id,result)
                        }
                        Request::AppNotice{request_id,target,view_id,text,notify,feedback}=>{
                            let result=if options.activity && feedback.as_ref().is_none_or(|f|f.get("selectViewId").is_none()) {
                                let mut body=json!({"noticeFor":view_id,"text":text});
                                if let Some(f)=feedback { body["feedback"]=f; }
                                s.publish_app_notice(&lease,&request_id,&target,&body,notify)
                            } else {
                                Err(Denied::Invalid.into())
                            };
                            (request_id,result)
                        }
                        Request::Withdraw{request_id,target,surface,view_id}=>{
                            let result=s.withdraw_ui(&lease,&request_id,&target,&surface,&view_id);
                            (request_id,result)
                        }
                        _=>unreachable!(),
                    };
                    match result {
                        Ok(revision)=>Ok(json!({"type":"published","requestId":request_id,"revision":revision})),
                        Err(e)=>match e.downcast_ref::<Denied>(){
                            Some(denied)=>{
                                let code=match denied {
                                    Denied::Invalid|Denied::Conflict=>"invalid",
                                    Denied::Capacity if options.instances=>"capacity",
                                    _=>"forbidden",
                                };
                                Ok(json!({"type":"rejected","requestId":request_id,"code":code}))
                            }
                            None=>Err(e),
                        },
                    }
                }).await.map_err(action_error)?;
                write(out, response).await?;
            }
            Request::Post {
                destination_id,
                request_id,
                text,
            } => {
                if !valid_destination(&destination_id) || !valid_bot_request(&request_id, &text) {
                    return Err(End::Invalid);
                }
                // Independent of the in-flight event, including its ack deadline.
                let mut receipt =
                    json!({"type":"posted","destinationId":destination_id,"requestId":request_id});
                let lease = Arc::clone(session);
                let message = owner_db
                    .run(move |s| s.post_group_bot(&lease, &destination_id, &request_id, &text))
                    .await
                    .map_err(action_error)?;
                // Some legacy workers require the original three-field receipt.
                if options.edit || options.delete {
                    // A deleted legacy post can have a receipt but no recoverable ID.
                    if message.is_nil() {
                        return Err(End::NotFound);
                    }
                    receipt["messageId"] = json!(message);
                }
                write(out, receipt).await?;
            }
            Request::Edit {
                destination_id,
                request_id,
                message_id,
                text,
                notify,
            } => {
                if !options.edit {
                    return Err(End::Forbidden);
                }
                let receipt = change_post(
                    owner_db,
                    session,
                    destination_id,
                    request_id,
                    message_id,
                    Some(text),
                    notify,
                )
                .await?;
                write(out, receipt).await?;
            }
            Request::Delete {
                destination_id,
                request_id,
                message_id,
            } => {
                if !options.delete {
                    return Err(End::Forbidden);
                }
                let receipt = change_post(
                    owner_db,
                    session,
                    destination_id,
                    request_id,
                    message_id,
                    None,
                    false,
                )
                .await?;
                write(out, receipt).await?;
            }
            Request::Notify {
                request_id,
                text,
                photo_sha256,
            } => {
                let photo = upload.finish(&request_id, &text, photo_sha256).await?;
                // The authenticated endpoint owns this archive. A pending
                // event may belong to someone else and keeps its deadline.
                let id = request_id.clone();
                let lease = Arc::clone(session);
                owner_db
                    .run(move |s| s.notify_bot_message(&lease, &id, &text, photo))
                    .await
                    .map_err(action_error)?;
                write(out, json!({"type":"notified","requestId":request_id})).await?;
            }
            Request::Reply {
                event_id,
                request_id,
                text,
                photo_sha256,
            } => {
                let p = pending
                    .as_ref()
                    .filter(|p| !p.feedback && !p.action && p.event == event_id)
                    .ok_or(End::Forbidden)?;
                if photo_sha256.is_some() && !p.owner_dm {
                    return Err(End::Forbidden);
                }
                let photo = upload.finish(&request_id, &text, photo_sha256).await?;
                if Instant::now() >= p.deadline {
                    return Err(End::Unavailable);
                }
                if let Some(photo) = photo {
                    let profiles::Target::Local(db, _) = &p.store else {
                        return Err(End::Forbidden);
                    };
                    let id = request_id.clone();
                    db.run(move |s| {
                        s.reply_bot_message(bot, event_id, &id, &text, generation, Some(photo))
                    })
                    .await
                    .map_err(action_error)?;
                } else {
                    p.store
                        .reply(bot, event_id, request_id.clone(), text, generation)
                        .await
                        .map_err(action_error)?;
                }
                if p.group_typing
                    && let profiles::Target::Local(_, lease) = &p.store
                {
                    lease.wake();
                }
                write(
                    out,
                    json!({"type":"replied","eventId":event_id,"requestId":request_id}),
                )
                .await?;
            }
            Request::Ack { event_id } => {
                let p = pending
                    .take()
                    .filter(|p| p.event == event_id)
                    .ok_or(End::Forbidden)?;
                if p.action {
                    let profiles::Target::Local(db, _) = &p.store else {
                        return Err(End::Forbidden);
                    };
                    let lease = Arc::clone(session);
                    db.run(move |s| s.ack_ui_action(&lease, event_id))
                        .await
                        .map_err(action_error)?;
                } else if let Some(target) = p.direct_target {
                    let profiles::Target::Local(db, _) = &p.store else {
                        return Err(End::Forbidden);
                    };
                    // A block or reassignment may have removed this exact
                    // pending event while the worker was processing it.
                    // Drain its ACK without touching the new recipient queue.
                    db.run(move |s| {
                        if s.personal_ui_account(bot)?
                            .is_none_or(|(_, live)| live != target)
                        {
                            return Ok(());
                        }
                        s.ack_bot_event(bot, event_id, generation)
                    })
                    .await
                    .map_err(action_error)?;
                } else {
                    p.store
                        .ack(bot, event_id, generation)
                        .await
                        .map_err(action_error)?;
                }
                write(out, json!({"type":"acked","eventId":event_id})).await?;
                pending = next(hub, session, &mut cursor, &options, &addresses, out).await?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        federation,
        store::{MessageRef, Store},
    };
    use iroh::{Endpoint, EndpointId, SecretKey};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_relays::Relays;

    #[tokio::test]
    async fn frames_require_lf_and_refuse_truncation_or_extra_fields() {
        let mut lines = &b"{\"type\":\"ping\"}\n{\"type\":\"auth\",\"token\":\"example\"}\n"[..];
        assert!(matches!(read(&mut lines).await, Ok(Request::Ping {})));
        assert!(matches!(read(&mut lines).await, Ok(Request::Auth { .. })));
        for mut line in [
            &b"{\"type\":\"ping\"}"[..],
            b"{\"type\":\"auth\",\"token\":\"a\",\"botId\":\"choose\"}\n",
            b"{\"type\":\"ping\",\"type\":\"auth\",\"token\":\"a\"}\n",
            b"{\"type\":\"ping\"}\xff\n",
        ] {
            assert!(matches!(read(&mut line).await, Err(End::Invalid)));
        }
        // A missing or misplaced text field must never turn an edit into a deletion.
        let mut change = json!({"type":"edit","destinationId":"cng_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "requestId":"report","messageId":Uuid::new_v4()});
        assert!(serde_json::from_value::<Request>(change.clone()).is_err());
        change["text"] = json!("New sale");
        assert!(matches!(
            serde_json::from_value::<Request>(change.clone()),
            Ok(Request::Edit { notify: false, .. })
        ));
        change["notify"] = json!(true);
        assert!(matches!(
            serde_json::from_value::<Request>(change.clone()),
            Ok(Request::Edit { notify: true, .. })
        ));
        change["notify"] = json!("true");
        assert!(serde_json::from_value::<Request>(change.clone()).is_err());
        change.as_object_mut().unwrap().remove("notify");
        change["type"] = json!("delete");
        change["text"] = Value::Null;
        assert!(serde_json::from_value::<Request>(change).is_err());
        let huge = vec![b'a'; MAX_LINE + 100];
        let mut remaining = huge.as_slice();
        assert!(matches!(read(&mut remaining).await, Err(End::Invalid)));
        assert_eq!(remaining.len(), 99);
    }

    #[tokio::test]
    async fn uploads_reject_cross_request_reuse_gaps_corruption_and_oversize() {
        let mut upload = Upload::default();
        let chunk = STANDARD.encode(vec![0; MEDIA_CHUNK]);
        let too_long = STANDARD.encode(vec![0; MEDIA_CHUNK + 1]);
        assert_eq!(upload.append("a", 0, &too_long), Err(End::Invalid));
        assert_eq!(upload.append("a", 0, &chunk), Ok(MEDIA_CHUNK));
        assert_eq!(upload.append("b", MEDIA_CHUNK, &chunk), Err(End::Invalid));
        assert_eq!(upload.append("a", 0, &chunk), Err(End::Invalid));
        assert_eq!(
            upload.append("a", MEDIA_CHUNK + 1, &chunk),
            Err(End::Invalid)
        );
        for offset in (MEDIA_CHUNK..MAX_JPEG).step_by(MEDIA_CHUNK) {
            assert_eq!(upload.append("a", offset, &chunk), Ok(offset + MEDIA_CHUNK));
        }
        assert_eq!(upload.append("a", MAX_JPEG, "AA=="), Err(End::Invalid));
        let hash = Some(media_digest(&upload.bytes));
        assert!(matches!(
            upload.finish("b", "", hash.clone()).await,
            Err(End::Invalid)
        ));
        assert!(matches!(
            upload.finish("a", "caption", None).await,
            Err(End::Invalid)
        ));
        assert!(matches!(
            upload.finish("a", "", hash.clone()).await,
            Err(End::Invalid)
        ));
        assert!(matches!(
            Upload::default().finish("a", "", hash).await,
            Err(End::Invalid)
        ));
    }

    // Independent client framing exercises the real handshake and dispatcher.
    struct Client(Connection, SendStream, BufReader<RecvStream>);
    impl Client {
        async fn dial(
            endpoint: &Endpoint,
            relays: &Relays,
            owner: EndpointId,
            token: &str,
            owner_photos: bool,
            capabilities: &[&str],
        ) -> anyhow::Result<Self> {
            let conn = endpoint
                .connect(relays.address(owner), b"pepper/bot/1")
                .await?;
            assert_eq!(conn.remote_id(), owner);
            let (mut send, recv) = conn.open_bi().await?;
            let auth = format!(
                "{}\n",
                json!({"type":"auth","token":token,"ownerPhotos":owner_photos,"capabilities":capabilities})
            );
            send.write_all(&auth.as_bytes()[..3]).await?;
            send.write_all(&auth.as_bytes()[3..]).await?;
            Ok(Self(conn, send, BufReader::new(recv)))
        }

        async fn receive(&mut self) -> anyhow::Result<Value> {
            let mut line = String::new();
            self.2.read_line(&mut line).await?;
            Ok(serde_json::from_str(&line)?)
        }

        async fn send(&mut self, frame: &Value) -> anyhow::Result<()> {
            self.1.write_all(format!("{frame}\n").as_bytes()).await?;
            Ok(())
        }

        async fn send_photo(&mut self, frame: &Value, bytes: &[u8]) -> anyhow::Result<Value> {
            let mut offset = 0;
            for chunk in bytes.chunks(512) {
                self.send(&json!({"type":"photo","requestId":frame["requestId"],"offset":offset,"data":STANDARD.encode(chunk)})).await?;
                offset += chunk.len();
                assert_eq!(
                    self.receive().await?,
                    json!({"type":"photo","requestId":frame["requestId"],"offset":offset})
                );
            }
            self.send(frame).await?;
            self.receive().await
        }
    }

    fn photo(color: u8) -> anyhow::Result<Vec<u8>> {
        let mut bytes = vec![];
        jpeg_encoder::Encoder::new(&mut bytes, 80).encode(
            &[color; 18],
            3,
            2,
            jpeg_encoder::ColorType::Rgb,
        )?;
        assert!(bytes.len() > 512);
        Ok(bytes)
    }

    fn graphic(alpha: u8, metadata: bool) -> anyhow::Result<Vec<u8>> {
        let mut bytes = vec![];
        let mut encoder = png::Encoder::new(&mut bytes, 3, 2);
        encoder.set_color(png::ColorType::Rgba);
        if metadata {
            encoder.add_text_chunk("Author".into(), "Private".into())?;
        }
        // Transparent edge, shadow, solid white. Opaque white must survive.
        let row = [0, 0, 0, alpha, 0, 0, 0, 128.max(alpha), 255, 255, 255, 255];
        encoder.write_header()?.write_image_data(&row.repeat(2))?;
        Ok(bytes)
    }

    #[test]
    fn bot_png_requires_real_transparency_and_a_clean_bounded_still() -> anyhow::Result<()> {
        BotPhoto::decode(graphic(128, false)?)?;
        let png = graphic(0, false)?;
        for invalid in [
            graphic(255, false)?,
            graphic(0, true)?,
            [png.as_slice(), png.as_slice()].concat(),
            png[..png.len() - 1].to_vec(),
            STANDARD.decode(crate::store::activity::test_png(1601, 1)?)?,
        ] {
            assert!(BotPhoto::decode(invalid).is_err());
        }
        Ok(())
    }

    async fn exercise_photos(
        client: &mut Client,
        db: &Shared,
        bot: EndpointId,
        owner: EndpointId,
        png: bool,
    ) -> anyhow::Result<()> {
        let after = db.run(|s| Ok(s.sync(0)?.cursor)).await?;
        let source = db
            .run(move |s| Ok(s.submit(bot, Uuid::new_v4(), "Picture?".into(), None)?.id))
            .await?;
        let event = client.receive().await?;
        assert_eq!(event["messageId"], json!(source));
        let (bytes, pic, alert) = if png {
            (graphic(0, false)?, "pic.png", "alert.png")
        } else {
            (photo(120)?, "pic", "alert")
        };
        let hash = media_digest(&bytes);
        let reply = json!({"type":"reply","eventId":event["eventId"],"requestId":pic,"text":"Here","photoSha256":hash});
        let notify = json!({"type":"notify","requestId":alert,"text":"","photoSha256":hash});
        for _ in 0..2 {
            assert_eq!(
                client.send_photo(&reply, &bytes).await?,
                json!({"type":"replied","eventId":event["eventId"],"requestId":pic})
            );
            assert_eq!(
                client.send_photo(&notify, &bytes).await?,
                json!({"type":"notified","requestId":alert})
            );
        }
        client
            .send(&json!({"type":"ack","eventId":event["eventId"]}))
            .await?;
        assert_eq!(client.receive().await?["type"], "acked");
        db.run(move |s| {
            let photos: Vec<_> = s
                .sync(after)?
                .messages
                .into_iter()
                .filter(|m| m.sender != owner && m.media.is_some())
                .collect();
            assert_eq!(photos.len(), 2);
            for m in photos {
                assert_eq!(m.sender, bot);
                assert_eq!(m.recipient, owner);
                assert_eq!(
                    serde_json::to_value(&m)?["image"],
                    json!({"width":3,"height":2})
                );
                assert_eq!(
                    m.reply_to,
                    if m.body.is_empty() {
                        None
                    } else {
                        assert_eq!(m.body, "Here");
                        Some(MessageRef {
                            sender: owner,
                            id: source,
                        })
                    }
                );
                assert_eq!(
                    s.message_image(MessageRef {
                        sender: bot,
                        id: m.id
                    })?,
                    STANDARD.encode(&bytes)
                );
            }
            Ok(())
        })
        .await?;
        Ok(())
    }

    #[tokio::test]
    async fn bot_session_rejects_competitors_replays_safely_and_revokes_live() -> anyhow::Result<()>
    {
        let tmp = tempfile::tempdir()?;
        let data = tmp.path().join("node");
        let store = Store::open(&data, Some("Alice"))?;
        let owner = store.account.id;
        let hub = Hub::open(&data, owner, "Alice", vec![])?;
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
        let relay = Server::spawn(config).await?;
        let relays = Relays::configured(vec![
            format!("http://{}", relay.http_addr().unwrap()).parse()?,
        ])
        .unwrap();
        let host = federation::bind_primary(store.key.clone(), relays.clone(), true, None).await?;
        let worker = federation::bind(SecretKey::generate(), relays.clone(), false).await?;
        let db = Shared::new(store);
        hub.attach(&db).await?;
        let created = hub.admin(
            "create",
            json!({
                "requestId":Uuid::new_v4(), "name":"Scout","description":"Hikes"
            }),
            &[owner],
        )?;
        let bot: EndpointId = serde_json::from_value(created["id"].clone())?;
        hub.admin(
            "assign",
            json!({"id":bot,"people":[owner],"assigned":true}),
            &[owner],
        )?;
        hub.refresh().await?;
        let token_for_bot = || -> anyhow::Result<String> {
            let detail = hub.admin("detail", json!({"id":bot}), &[owner])?;
            Ok(serde_json::from_value(detail["token"].clone())?)
        };
        let token = token_for_bot()?;
        let listener = tokio::spawn(federation::listen(db.clone(), host.clone()));
        let exercise = async {
            tokio::join!(host.online(), worker.online());
            assert!(
                worker
                    .connect(relays.address(owner), b"pepper/bot/2")
                    .await
                    .is_err()
            );
            let dial = async |token: String| {
                Client::dial(&worker, &relays, owner, &token, false, &[]).await
            };
            let unauthorized = json!({"type":"error","code":"unauthorized"});
            let ready = json!({"type":"ready","botId":bot,"capabilities":["reply","ack","notify","post","photo","photoPng","reactions","delivery","typing"]});
            assert_eq!(dial("invalid".into()).await?.receive().await?, unauthorized);
            // Without ui.activity.v1 the worker cannot discover or use a
            // personal address, even if it already knows a current target.
            let mut first = Client::dial(
                &worker,
                &relays,
                owner,
                &token,
                true,
                &[
                    "ui.v1",
                    "ui.apps.v1",
                    "ui.packs.v1",
                    "ui.personal.v1",
                    "ui.direct.v1",
                ],
            )
            .await?;
            let mut photo_ready = ready.clone();
            photo_ready["capabilities"].as_array_mut().unwrap().extend([
                json!("ownerPhotos"),
                json!("ui.v1"),
                json!("ui.apps.v1"),
                json!("ui.packs.v1"),
            ]);
            assert_eq!(first.receive().await?, photo_ready);
            let data = br#"{"version":1,"rows":[{"id":"north","label":"North"}]}"#;
            let pack = crate::store::digest(data)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>();
            first.send(&json!({"type":"pack","target":"owner","pack":pack,"size":data.len(),"offset":0,"data":STANDARD.encode(data)})).await?;
            assert_eq!(
                first.receive().await?,
                json!({"type":"pack","target":"owner","pack":pack,"offset":data.len()})
            );
            let (_, target) = db.run(move |s| s.personal_ui_account(bot)).await?.unwrap();
            let request = "a".repeat(64);
            first
                .send(
                    &json!({"type":"withdraw","target":target,"requestId":request,
                "surface":"tab","viewId":"trails"}),
                )
                .await?;
            assert_eq!(
                first.receive().await?,
                json!({"type":"rejected","requestId":request,"code":"forbidden"})
            );
            assert_eq!(
                dial(token.clone()).await?.receive().await?,
                json!({"type":"error","code":"busy"})
            );
            let png = crate::store::activity::test_png(24, 16)?;
            let upload = serde_json::from_value(json!({"width":24,"height":16,"jpeg":png}))?;
            let id = db
                .run(move |s| {
                    Ok(
                        s.submit_message(bot, Uuid::new_v4(), String::new(), None, Some(upload))?
                            .id,
                    )
                })
                .await?;
            let image = first.receive().await?;
            assert_eq!(image["messageId"], json!(id));
            first
                .send(&json!({"type":"readPhoto","eventId":image["eventId"],"offset":0}))
                .await?;
            let chunk = first.receive().await?;
            let jpeg = STANDARD.decode(chunk["data"].as_str().unwrap())?;
            assert_eq!(
                image["photo"],
                json!({"width":24,"height":16,"size":jpeg.len(),"sha256":media_digest(&jpeg)})
            );
            let rgb = jpeg_decoder::Decoder::new(jpeg.as_slice()).decode()?;
            assert!(
                rgb[..3]
                    .iter()
                    .zip([138, 173, 143])
                    .all(|(c, expected)| c.abs_diff(expected) <= 3)
            );
            first
                .send(&json!({"type":"ack","eventId":image["eventId"]}))
                .await?;
            assert_eq!(first.receive().await?["type"], "acked");
            assert_eq!(
                db.run(move |s| s.message_image(MessageRef { sender: owner, id }))
                    .await?,
                png
            );
            let message = db
                .run(move |s| Ok(s.submit(bot, Uuid::new_v4(), "Trail?\n🌲".into(), None)?.id))
                .await?;
            let event = first.receive().await?;
            assert_eq!(event["kind"], "dm");
            assert_eq!(event["owner"], true);
            assert_eq!(event["text"], "Trail?\n🌲");
            assert_eq!(event["messageId"], json!(message));
            let reply = json!({"type":"reply","eventId":event["eventId"],"requestId":"one","text":"Pine Loop"});
            first.send(&reply).await?;
            assert_eq!(first.receive().await?["type"], "replied");
            // Drop without acknowledging. Reconnect once the consumer slot is released.
            first.0.close(0u32.into(), b"");
            while hub.profile(bot)?.unwrap().status == "connected" {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let mut second = dial(token.clone()).await?;
            assert_eq!(second.receive().await?, ready);
            assert_eq!(second.receive().await?, event);
            second.send(&reply).await?;
            assert_eq!(second.receive().await?["type"], "replied");
            second
                .send(&json!({"type":"ack","eventId":event["eventId"]}))
                .await?;
            assert_eq!(second.receive().await?["type"], "acked");
            assert_eq!(
                db.run(move |s| Ok(s
                    .sync(0)?
                    .messages
                    .iter()
                    .filter(|m| m.sender == bot)
                    .count()))
                    .await?,
                1
            );

            // A guest DM carries no owner signal and cannot redirect an
            // alert even while the worker is processing that DM.
            let guest = Store::open(&tmp.path().join("guest"), Some("Bob"))?;
            let guest_id = guest.account.id;
            let guest = Shared::new(guest);
            hub.admin(
                "assign",
                json!({"id":bot,"people":[guest_id],"assigned":true}),
                &[owner, guest_id],
            )?;
            hub.attach(&guest).await?;
            guest
                .run(move |s| s.submit(bot, Uuid::new_v4(), "Report?".into(), None))
                .await?;
            let question = second.receive().await?;
            assert_eq!(question["kind"], "dm");
            assert!(question.get("owner").is_none());
            let notify = json!({"type":"notify","requestId":"sale.1","text":"Sale received"});
            let notified = json!({"type":"notified","requestId":"sale.1"});
            second.send(&notify).await?;
            assert_eq!(second.receive().await?, notified);
            second
                .send(&json!({"type":"ack","eventId":question["eventId"]}))
                .await?;
            assert_eq!(
                second.receive().await?,
                json!({"type":"acked","eventId":question["eventId"]})
            );
            assert_eq!(guest.run(|s| Ok(s.sync(0)?.messages.len())).await?, 1);
            hub.admin(
                "revoke",
                json!({"id":bot,"requestId":Uuid::new_v4()}),
                &[owner],
            )?;
            let replacement = token_for_bot()?;
            assert_eq!(second.receive().await?, unauthorized);
            assert_eq!(dial(token).await?.receive().await?, unauthorized);
            let mut fresh = dial(replacement.clone()).await?;
            assert_eq!(fresh.receive().await?, ready);
            // Retrying without a pending event after token rotation still
            // confirms the original, durable owner delivery.
            fresh.send(&notify).await?;
            assert_eq!(fresh.receive().await?, notified);
            let page = db.run(|s| s.sync(0)).await?;
            assert_eq!(
                page.messages
                    .iter()
                    .filter(|m| m.sender == bot
                        && m.recipient == owner
                        && m.body == "Sale received")
                    .count(),
                1
            );
            // Sync the new access revision before posting another owner DM.
            hub.refresh().await?;
            exercise_photos(&mut fresh, &db, bot, owner, false).await?;
            exercise_photos(&mut fresh, &db, bot, owner, true).await?;
            fresh.send(&reply).await?;
            assert_eq!(
                fresh.receive().await?,
                json!({"type":"error","code":"forbidden"})
            );

            let mut redirected = notify.clone();
            redirected["chatId"] = question["chatId"].clone();
            let mut changed = notify.clone();
            changed["text"] = json!("Another sale");
            for (frame, code) in [(redirected, "invalid_frame"), (changed, "forbidden")] {
                let mut client = dial(replacement.clone()).await?;
                assert_eq!(client.receive().await?, ready);
                client.send(&frame).await?;
                assert_eq!(client.receive().await?, json!({"type":"error","code":code}));
            }
            let other = graphic(0, false)?;
            let mut client = dial(replacement.clone()).await?;
            assert_eq!(client.receive().await?, ready);
            let retry = json!({"type":"notify","requestId":"alert.png","text":"","photoSha256":media_digest(&other)});
            let after = db.run(|s| Ok(s.sync(0)?.cursor)).await?;
            assert_eq!(
                client.send_photo(&retry, &other).await?,
                json!({"type":"notified","requestId":"alert.png"})
            );
            assert!(db.run(move |s| s.sync(after)).await?.messages.is_empty());
            // A PNG cannot replace a JPEG bound to a previous receipt.
            let conflict = json!({"type":"notify","requestId":"alert","text":"","photoSha256":media_digest(&other)});
            assert_eq!(
                client.send_photo(&conflict, &other).await?,
                json!({"type":"error","code":"forbidden"})
            );
            let mut client = dial(replacement.clone()).await?;
            assert_eq!(client.receive().await?, ready);
            assert_eq!(
                client.send_photo(&conflict, &photo(120)?).await?,
                json!({"type":"error","code":"invalid_frame"})
            );
            let mut client = dial(replacement.clone()).await?;
            assert_eq!(client.receive().await?, ready);
            guest
                .run(move |s| s.submit(bot, Uuid::new_v4(), "Photo?".into(), None))
                .await?;
            let denied = client.receive().await?;
            let attempt = json!({"type":"reply","eventId":denied["eventId"],"text":"","requestId":"guest","photoSha256":media_digest(&other)});
            assert_eq!(
                client.send_photo(&attempt, &other).await?,
                json!({"type":"error","code":"forbidden"})
            );
            assert_eq!(guest.run(|s| Ok(s.sync(0)?.messages.len())).await?, 2);
            // Retain the guest assignment. No fallback to the remaining user
            // is allowed when owner access is withdrawn mid-session.
            let mut client = dial(replacement).await?;
            assert_eq!(client.receive().await?, ready);
            assert_eq!(client.receive().await?, denied);
            hub.admin(
                "assign",
                json!({"id":bot,"people":[owner],"assigned":false}),
                &[owner, guest_id],
            )?;
            client.send(&notify).await?;
            assert_eq!(
                client.receive().await?,
                json!({"type":"error","code":"forbidden"})
            );
            anyhow::Ok(())
        };
        timeout(Duration::from_secs(30), exercise).await??;
        listener.abort();
        worker.close().await;
        host.close().await;
        relay.shutdown().await?;
        Ok(())
    }
}
