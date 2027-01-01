//! Acceptance over the public setup, device and bot interfaces. Never dump frames,
//! cookies, transcripts or CLI output on failure (including in the opt-in live run).
use super::*;
use iroh::endpoint::{RecvStream, SendStream};
use pepper_relays::Relays;
use reqwest::{Client, header};
use tokio::io::{AsyncBufReadExt, BufReader};

#[path = "bot_acceptance/ui.rs"]
mod ui;

pub(super) struct Admin {
    origin: String,
    http: Client,
    cookie: String,
}

impl Admin {
    pub(super) async fn login(origin: &str, code: &str, owner: EndpointId) -> Result<Self> {
        let _ = iroh_relay::tls::default_provider()
            .as_ref()
            .clone()
            .install_default();
        let url = reqwest::Url::parse(origin)?;
        ensure!(
            url.origin().ascii_serialization() == origin
                && (url.scheme() == "https" || url.host_str() == Some("127.0.0.1")),
            "invalid setup origin"
        );
        let mut admin = Admin {
            origin: origin.to_owned(),
            http: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(12))
                .build()?,
            cookie: String::new(),
        };
        let login = admin.post("login", json!({"code":code})).await?;
        admin.cookie = login
            .headers()
            .get(header::SET_COOKIE)
            .context("login cookie")?
            .to_str()?
            .split(';')
            .next()
            .context("cookie pair")?
            .to_owned();
        let validation = async {
            let list = admin.call("list", json!({})).await?;
            ensure!(
                list["nodeId"] == owner.to_string()
                    && rows(&list, "people")?
                        .iter()
                        .any(|p| p["owner"] == true && p["id"] == owner.to_string()),
                "wrong owner"
            );
            ensure!(!list.to_string().contains("\"token\":"), "secret in list");
            Ok(())
        }
        .await;
        if let Err(error) = validation {
            admin.post("logout", json!({})).await?;
            return Err(error);
        }
        Ok(admin)
    }

    pub(super) async fn post(&self, action: &str, input: Value) -> Result<reqwest::Response> {
        let mut req = self
            .http
            .post(format!("{}/admin/{action}", self.origin))
            .header(header::ORIGIN, &self.origin)
            .header("X-Pepper-Setup", "1")
            .json(&input);
        if !self.cookie.is_empty() {
            req = req.header(header::COOKIE, &self.cookie)
        }
        let result = req.send().await?;
        ensure!(
            result.status().is_success(),
            "admin {action} returned {}",
            result.status()
        );
        Ok(result)
    }

    pub(super) async fn call(&self, action: &str, input: Value) -> Result<Value> {
        Ok(self.post(action, input).await?.json().await?)
    }
}

fn rows<'a>(value: &'a Value, field: &str) -> Result<&'a [Value]> {
    Ok(value[field]
        .as_array()
        .with_context(|| format!("expected {field} list"))?)
}
fn field<'a>(value: &'a Value, field: &str) -> Result<&'a str> {
    value[field]
        .as_str()
        .filter(|s| !s.is_empty())
        .with_context(|| format!("missing {field}"))
}

// Use a separate Iroh client for each agent session, including after delivery interruption.
struct Bot {
    _endpoint: Endpoint,
    link: Connection,
    tx: SendStream,
    rx: BufReader<RecvStream>,
}

async fn connect(
    relays: &Relays,
    owner: EndpointId,
    alpn: &[u8],
) -> Result<(Endpoint, Connection)> {
    let endpoint = Endpoint::builder(presets::Minimal)
        .clear_ip_transports()
        .relay_mode(RelayMode::custom(relays.urls().iter().cloned()))
        .bind()
        .await?;
    timeout(Duration::from_secs(15), endpoint.online()).await?;
    let conn = timeout(
        Duration::from_secs(20),
        endpoint.connect(relays.address(owner), alpn),
    )
    .await??;
    ensure!(conn.remote_id() == owner, "wrong peer");
    Ok((endpoint, conn))
}

impl Bot {
    async fn open(relays: &Relays, owner: EndpointId, token: &str) -> Result<Self> {
        Self::authenticate(relays, owner, json!({"type":"auth","token":token})).await
    }
    async fn authenticate(relays: &Relays, owner: EndpointId, auth: Value) -> Result<Self> {
        let (endpoint, link) = connect(relays, owner, b"pepper/bot/1").await?;
        let (tx, rx) = link.open_bi().await?;
        let mut bot = Self {
            _endpoint: endpoint,
            link,
            tx,
            rx: BufReader::new(rx),
        };
        bot.write(auth).await?;
        Ok(bot)
    }
    async fn write(&mut self, value: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&value)?;
        bytes.push(b'\n');
        self.tx.write_all(&bytes).await?;
        Ok(())
    }
    async fn expect(&mut self, kind: &str) -> Result<Value> {
        let mut line = String::new();
        timeout(
            Duration::from_secs(12),
            (&mut self.rx).take(65537).read_line(&mut line),
        )
        .await
        .with_context(|| format!("waiting for {kind}"))??;
        ensure!(line.ends_with('\n'), "missing complete {kind} frame");
        let frame: Value = serde_json::from_str(&line)?;
        ensure!(frame["type"] == kind, "expected {kind} frame");
        Ok(frame)
    }
    async fn event(&mut self, kind: &str, message: &Value) -> Result<Value> {
        let frame = self.expect("event").await?;
        // All DMs in this pilot originate on a paired owner device. Even
        // that same person's group messages must not grant private commands.
        let owner_dm = kind == "dm";
        ensure!(
            frame["kind"] == kind
                && frame["text"] == message["body"]
                && field(&frame, "senderId")?.len() == 43
                && frame["senderId"] != message["sender"]
                && frame["messageId"] == message["id"]
                && frame.get("owner") == owner_dm.then_some(&Value::Bool(true))
                && frame
                    .as_object()
                    .is_some_and(|o| o.len() == 7 + usize::from(owner_dm))
                && field(&frame, "chatId")?.len() == 43
                && field(&frame, "eventId").is_ok(),
            "unexpected {kind} event or information disclosure"
        );
        Ok(frame)
    }
    async fn reply(&mut self, event: &Value, text: &str, ack: bool) -> Result<()> {
        let id = &event["eventId"];
        self.write(json!({"type":"reply","eventId":id,"requestId":"fixed","text":text}))
            .await?;
        let result = self.expect("replied").await?;
        ensure!(result["eventId"] == *id && result["requestId"] == "fixed");
        if ack {
            self.ack(event).await?;
        }
        Ok(())
    }
    async fn echo(&mut self, frame: &Value) -> Result<()> {
        self.write(frame.clone()).await?;
        ensure!(
            self.expect(field(frame, "type")?).await? == *frame,
            "wrong activity confirmation"
        );
        Ok(())
    }

    async fn ack(&mut self, event: &Value) -> Result<()> {
        let id = &event["eventId"];
        self.write(json!({"type":"ack","eventId":id})).await?;
        ensure!(self.expect("acked").await?["eventId"] == *id);
        Ok(())
    }
}

// Unlike ordinary test fixtures, return errors on status mismatches so that
// cleanup still runs on the live path. No arbitrary post destinations.
async fn api(phone: &Phone, path: &str, body: Value, status: u16) -> Result<Value> {
    let mut frame = json!({"path":path});
    if !phone.token.is_empty() {
        frame["token"] = json!(phone.token)
    }
    if !body.is_null() {
        frame["body"] = body
    }
    let reply: Value = timeout(Duration::from_secs(15), async {
        let (mut tx, mut rx) = phone.link.open_bi().await?;
        tx.write_all(&serde_json::to_vec(&frame)?).await?;
        tx.finish()?;
        Ok::<_, anyhow::Error>(serde_json::from_slice(
            &rx.read_to_end(8 * 1024 * 1024).await?,
        )?)
    })
    .await
    .context("device timeout")??;
    ensure!(
        reply["status"] == status,
        "unexpected device status {} for {path}",
        reply["status"].as_u64().unwrap_or(0)
    );
    Ok(reply["body"].clone())
}

pub(super) async fn sync(phone: &Phone, group: bool, after: i64) -> Result<Value> {
    if group {
        api(phone, GROUP, json!({"action":"sync","after":after}), 200).await
    } else {
        api(phone, &format!("/v1/sync?after={after}"), Value::Null, 200).await
    }
}

// Advance checkpoints without retaining unrelated conversations. Collect
// only the newly created pilot's own rows.
pub(super) async fn drain(
    phone: &Phone,
    group: bool,
    cursor: &mut i64,
    id: &str,
) -> Result<Vec<Value>> {
    let mut messages = vec![];
    loop {
        let page = sync(phone, group, *cursor).await?;
        messages.extend(
            rows(&page, "messages")?
                .iter()
                .filter(|m| {
                    if group {
                        m["recipient"] == id
                    } else {
                        m["sender"] == id
                    }
                })
                .cloned(),
        );
        let next = page["cursor"].as_i64().context("invalid cursor")?;
        ensure!(next > *cursor || page["more"] != true, "sync stalled");
        *cursor = next;
        if page["more"] != true {
            return Ok(messages);
        }
    }
}

pub(super) async fn post(phone: &Phone, group: &str, text: &str, extras: Value) -> Result<Value> {
    let mut args = json!({"action":"send","submissionId":Uuid::new_v4(),"group":group,"body":text});
    args.as_object_mut()
        .unwrap()
        .extend(extras.as_object().unwrap().clone());
    Ok(api(phone, GROUP, args, 200).await?["message"].take())
}

pub(super) struct Pilot {
    uuid: Uuid,
    owner: EndpointId,
    pub(super) bot: EndpointId,
    pub(super) name: String,
}

impl Pilot {
    pub(super) async fn create(admin: &Admin, owner: EndpointId) -> Result<Self> {
        let uuid = Uuid::new_v4();
        let name = format!("Bot pilot {uuid}");
        eprintln!("Pilot request {uuid}");
        let created=admin.call("create",json!({"requestId":uuid,"name":name,"description":"Disposable bot acceptance test","photo":null})).await?;
        let bot = field(&created, "id")?.parse::<EndpointId>()?;
        ensure!(bot != owner);
        eprintln!("Pilot cleanup: --pilot {uuid} --bot {bot} --owner {owner}");
        Ok(Self {
            uuid,
            owner,
            bot,
            name,
        })
    }

    pub(super) async fn detail(&self, admin: &Admin) -> Result<Value> {
        let v = admin.call("detail", json!({"id":self.bot})).await?;
        ensure!(
            v["nodeId"] == self.owner.to_string()
                && v["bot"]["id"] == self.bot.to_string()
                && v["bot"]["name"] == self.name
        );
        Ok(v)
    }

    pub(super) async fn assign(&self, admin: &Admin, assigned: bool) -> Result<()> {
        admin
            .call(
                "assign",
                json!({"id":self.bot,"people":[self.owner],"assigned":assigned}),
            )
            .await?;
        Ok(())
    }

    async fn run(
        &self,
        admin: &Admin,
        phone: &Phone,
        other: &Phone,
        relays: &Relays,
        cursors: &mut (i64, i64, i64),
    ) -> Result<()> {
        let bot = self.bot.to_string();

        let detail = self.detail(admin).await?;
        let token = field(&detail, "token")?;
        ensure!(self.detail(admin).await?["token"] == token);
        let (mut dm_cursor, mut group_cursor, mut phone_cursor) = *cursors;
        ensure!(drain(other, false, &mut dm_cursor, &bot).await?.is_empty());
        drain(other, true, &mut group_cursor, &bot).await?;
        ensure!(
            !rows(&sync(other, false, dm_cursor).await?, "contacts")?
                .iter()
                .any(|c| c["id"] == bot)
        );

        self.assign(admin, true).await?;
        let assigned = sync(other, false, dm_cursor).await?;
        ensure!(
            rows(&assigned, "contacts")?.iter().any(|c| c["id"] == bot
                && c["bot"]["assigned"] == true
                && c["bot"]["pilot"] == true)
                && !assigned.to_string().contains(token),
            "assignment or credential isolation"
        );
        let mut client = Bot::open(relays, self.owner, token).await?;
        let ready = client.expect("ready").await?;
        ensure!(
            ready["botId"] == bot && rows(&ready, "capabilities")?.iter().any(|c| c == "notify")
        );
        let mut competitor = Bot::open(relays, self.owner, token).await?;
        ensure!(competitor.expect("error").await?["code"] == "busy");
        let revision = |snapshot: &Value| -> Result<String> {
            let contact = rows(snapshot, "contacts")?
                .iter()
                .find(|c| c["id"] == bot)
                .context("bot contact")?;
            Ok(field(&contact["bot"], "accessRevision")?.to_owned())
        };
        let stale = revision(&assigned)?;
        for blocked in [true, false] {
            api(
                phone,
                "/v1/bots/block",
                json!({"id":bot,"blocked":blocked}),
                200,
            )
            .await?;
            ensure!(
                rows(&sync(other, false, dm_cursor).await?, "contacts")?
                    .iter()
                    .any(|c| c["id"] == bot && c["bot"]["blocked"] == blocked),
                "block state did not sync"
            );
            if blocked {
                api(
                    phone,
                    "/v1/messages",
                    json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Blocked","accessRevision":stale}),
                    409,
                )
                .await?;
            }
        }

        let fresh = revision(&sync(other, false, dm_cursor).await?)?;
        ensure!(stale != fresh, "unblock restored old send grant");
        // No opening message from either device is required. Retry before
        // reading to check that the second delivery cannot double the badge.
        for _ in 0..2 {
            client
                .write(json!({"type":"notify","requestId":"first","text":"Trail open."}))
                .await?;
            ensure!(client.expect("notified").await?["requestId"] == "first");
        }
        let alerts = drain(other, false, &mut dm_cursor, &bot).await?;
        ensure!(
            alerts.len() == 1
                && alerts[0]["body"] == "Trail open."
                && alerts[0]["replyTo"].is_null()
                && drain(phone, false, &mut phone_cursor, &bot).await? == alerts
                && sync(other, false, dm_cursor).await?["unreadByPeer"][&bot] == 1,
            "expected one standalone alert on both devices"
        );
        api(
            phone,
            "/v1/activity",
            json!({"peer":bot,"receipts":[{"id":alerts[0]["id"],"read":true}]}),
            200,
        )
        .await?;
        ensure!(
            sync(other, false, dm_cursor).await?["unreadByPeer"][&bot]
                .as_u64()
                .unwrap_or(0)
                == 0
        );
        api(
            phone,
            "/v1/messages",
            json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Stale","accessRevision":stale}),
            409,
        )
        .await?;
        let request = json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Trail conditions?","accessRevision":fresh});
        let dm = api(phone, "/v1/messages", request.clone(), 200).await?;
        let event = client.event("dm", &dm["message"]).await?;
        client.reply(&event, "Open today.", false).await?;
        client.link.close(0u32.into(), b"test interrupted delivery");
        client._endpoint.close().await;
        let mut retry = Bot::open(relays, self.owner, token).await?;
        ensure!(retry.expect("ready").await?["botId"] == bot);
        ensure!(
            retry.event("dm", &dm["message"]).await? == event,
            "replay changed event"
        );
        retry.reply(&event, "Open today.", true).await?;
        ensure!(
            api(phone, "/v1/messages", request, 200).await?["message"]["id"] == dm["message"]["id"]
        );
        let replies = drain(other, false, &mut dm_cursor, &bot).await?;
        ensure!(
            replies.len() == 1 && replies[0]["body"] == "Open today.",
            "duplicate or missing DM"
        );
        api(
            phone,
            "/v1/activity",
            json!({"peer":bot,"receipts":[{"id":replies[0]["id"],"read":true}]}),
            200,
        )
        .await?;
        eprintln!(
            "Passed contact sync, competing client, block, DM, interruption, replay and duplicate delivery"
        );

        let created = api(
            phone,
            GROUP,
            json!({"action":"create","members":[],"title":self.name}),
            200,
        )
        .await?;
        let group = field(&created, "id")?;
        ensure!(created["name"] == self.name);
        post(phone, group, "History", json!({})).await?;
        let add = json!({"group":group,"id":bot,"requestId":Uuid::new_v4(),"accessRevision":fresh});
        let added = api(phone, "/v1/bots/group", add.clone(), 200).await?;
        let group_access = field(&added, "botAccessRevision")?;
        ensure!(api(phone, "/v1/bots/group", add, 200).await?["botAccessRevision"] == group_access);
        let ordinary = post(phone, group, "Bot trail?", json!({})).await?;
        let mention = post(
            phone,
            group,
            "Bot trail?",
            json!({"botAccessRevision":group_access,"mentions":[{"id":bot,"start":0,"length":3}],
            "replyTo":{"id":ordinary["id"],"sender":ordinary["sender"]}}),
        )
        .await?;
        let dm_chat = &event["chatId"];
        let sender = &event["senderId"];
        let event = retry.event("mention", &mention).await?;
        ensure!(
            *dm_chat != event["chatId"] && *sender == event["senderId"] && event["chatId"] != group
        );
        retry.reply(&event, "Forest path.", true).await?;
        let messages = drain(other, true, &mut group_cursor, group).await?;
        ensure!(
            messages.iter().filter(|m| m["botNotice"] == true).count() == 1,
            "expected one join notice"
        );
        let response = messages
            .iter()
            .find(|m| m["sender"] == bot && m["body"] == "Forest path.")
            .context("missing bot group reply")?;
        api(
            phone,
            GROUP,
            json!({"action":"read","group":group,"ids":[response["id"]]}),
            200,
        )
        .await?;
        let question = post(
            phone,
            group,
            "How far?",
            json!({"botAccessRevision":group_access,"replyTo":{"id":response["id"],"sender":bot}}),
        )
        .await?;
        let event = retry.event("reply", &question).await?;
        retry.reply(&event, "Two miles.", true).await?;
        let followups = drain(other, true, &mut group_cursor, group).await?;
        let answer = followups
            .iter()
            .find(|m| m["sender"] == bot && m["body"] == "Two miles.")
            .context("missing reply to follow-up")?;
        api(
            phone,
            GROUP,
            json!({"action":"read","group":group,"ids":[answer["id"]]}),
            200,
        )
        .await?;
        api(
            phone,
            GROUP,
            json!({"action":"remove","group":group,"member":bot}),
            200,
        )
        .await?;
        post(phone, group, "After removal", json!({})).await?;
        let renewed = api(
            phone,
            "/v1/bots/group",
            json!({"group":group,"id":bot,"requestId":Uuid::new_v4(),"accessRevision":fresh}),
            200,
        )
        .await?;
        ensure!(
            field(&renewed, "botAccessRevision")? != group_access,
            "re-adding bot revived previous grant"
        );
        api(phone,GROUP,json!({"action":"send","group":group,"submissionId":Uuid::new_v4(),
            "body":"Bot old grant","botAccessRevision":group_access,"mentions":[{"id":bot,"start":0,"length":3}]}),409).await?;
        api(
            phone,
            GROUP,
            json!({"action":"remove","group":group,"member":bot}),
            200,
        )
        .await?;
        for (is_group, cursor, id) in [
            (false, dm_cursor, bot.as_str()),
            (true, group_cursor, group),
        ] {
            let page = sync(other, is_group, cursor).await?;
            ensure!(
                page["unreadByPeer"][id].as_u64().unwrap_or(0) == 0,
                "unexpected pilot unread messages"
            );
        }
        // A subsequent expected event acts as a positive ordering fence for negative checks.
        let fence = api(
            phone,
            "/v1/messages",
            json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Done","accessRevision":fresh}),
            200,
        )
        .await?;
        retry.event("dm", &fence["message"]).await?;
        eprintln!(
            "Passed history exclusion, ordinary text exclusion, single notice, mention, reply, removal, stale grant refusal and read receipts"
        );

        admin
            .call("revoke", json!({"id":bot,"requestId":Uuid::new_v4()}))
            .await?;
        ensure!(retry.expect("error").await?["code"] == "unauthorized");
        let mut expired = Bot::open(relays, self.owner, token).await?;
        ensure!(expired.expect("error").await?["code"] == "unauthorized");
        let replacement = self.detail(admin).await?;
        let renewed = field(&replacement, "token")?;
        ensure!(renewed != token);
        let mut current = Bot::open(relays, self.owner, renewed).await?;
        ensure!(current.expect("ready").await?["botId"] == bot);
        current.write(json!({"type":"ping"})).await?;
        current.expect("pong").await?;
        *cursors = (dm_cursor, group_cursor, phone_cursor);
        eprintln!("Passed active revocation, old-token rejection and token replacement");
        Ok(())
    }

    async fn exercise(
        &self,
        admin: &Admin,
        phone: &Phone,
        other: &Phone,
        relays: &Relays,
        cursors: &mut (i64, i64, i64),
    ) -> Result<()> {
        let result = timeout(
            Duration::from_secs(180),
            self.run(admin, phone, other, relays, cursors),
        )
        .await;
        let pause = admin
            .call("pause", json!({"id":self.bot,"paused":true}))
            .await;
        let unassign = self.assign(admin, false).await;
        pause.context("pause pilot before purge")?;
        unassign.context("unassign pilot before purge")?;
        eprintln!("Pilot paused and unassigned");
        result?
    }

    fn purge(&self, data: &Path, apply: bool) -> Result<()> {
        for (id, success) in [(Uuid::new_v4(), false), (self.uuid, true)] {
            let mut command = Command::new(BIN);
            command
                .arg("pilot-purge")
                .arg("--data")
                .arg(data)
                .arg("--bot")
                .arg(self.bot.to_string())
                .arg("--owner")
                .arg(self.owner.to_string())
                .arg("--pilot")
                .arg(id.to_string());
            if apply {
                command.arg("--apply");
            }
            let output = command.output()?;
            ensure!(
                output.status.success() == success,
                "pilot purge validation failed, apply={apply}"
            );
        }
        Ok(())
    }
}

pub(super) fn purge_all(data: &Path, pilots: &[Pilot]) -> Result<()> {
    for apply in [false, true] {
        for pilot in pilots {
            pilot.purge(data, apply)?;
        }
    }
    Ok(())
}

pub(super) async fn disposable_admin(
    addr: SocketAddr,
    data: &Path,
    owner: EndpointId,
) -> Result<Admin> {
    let output = Command::new(BIN)
        .arg("admin-code")
        .arg("--data")
        .arg(data)
        .output()?;
    ensure!(output.status.success(), "admin-code failed");
    Admin::login(
        &format!("http://{addr}"),
        std::str::from_utf8(&output.stdout)?.trim(),
        owner,
    )
    .await
}

async fn pair(owner: EndpointId, relays: &Relays, grant: &str, secret: &str) -> Result<Phone> {
    let (endpoint, link) = connect(relays, owner, b"pepper/device/1").await?;
    let mut phone = Phone {
        _endpoint: endpoint,
        link,
        token: String::new(),
    };
    let result = api(
        &phone,
        "/v1/link/redeem",
        json!({"grant":grant,"secret":secret}),
        200,
    )
    .await?;
    phone.token = field(&result, "token")?.to_owned();
    if result["account"]["id"] != owner.to_string() {
        api(&phone, "/v1/logout", json!({}), 200).await?;
        anyhow::bail!("wrong account")
    }
    Ok(phone)
}

pub(super) async fn run_paired(
    admin: &Admin,
    relays: &Relays,
    phone: &Phone,
    observer: Option<&Phone>,
) -> Result<Vec<Pilot>> {
    let result = async {
        let mut pilots = Vec::new();
        let mut cursors = (0, 0, 0);
        let other = observer.unwrap_or(phone);
        for _ in 0..2 {
            let pilot = Pilot::create(admin, phone.link.remote_id()).await?;
            pilot
                .exercise(admin, phone, other, relays, &mut cursors)
                .await?;
            pilots.push(pilot);
        }
        Ok(pilots)
    }
    .await;
    api(phone, "/v1/logout", json!({}), 200)
        .await
        .context("temporary device logout failed; verify revocation before purge")?;
    api(phone, SYNC, Value::Null, 401)
        .await
        .context("temporary device still authorized")?;
    eprintln!("Temporary paired device logged out; sync access denied");
    result
}

// This setup uses the same endpoints as a browser. No bot connection,
// message or paired-device operation is needed to learn the destination.
async fn authorize_group(admin: &Admin, pilot: &Pilot) -> Result<(String, Value, String)> {
    let id = pilot.bot;
    pilot.assign(admin, true).await?;
    let create = json!({"id":id,"name":"Synthetic alerts","requestId":Uuid::new_v4()});
    let created = admin.call("create-group", create.clone()).await?;
    ensure!(admin.call("create-group", create).await? == created);
    let group = field(&created, "group")?.to_owned();
    let add = json!({"id":id,"group":group,"requestId":Uuid::new_v4()});
    admin.call("add-group-bot", add.clone()).await?;
    admin.call("add-group-bot", add).await?;
    let list = admin.call("groups", json!({"id":id})).await?;
    let [row] = rows(&list, "groups")? else {
        anyhow::bail!("expected one group")
    };
    ensure!(row["group"] == group && row["destinationId"].is_null());
    let edit = json!({"group":group,"id":id,"grant":field(row,"grant")?,
        "enabled":true,"previousDestinationId":null});
    let enabled = admin.call("group-posting", edit.clone()).await?;
    let destination = field(&enabled, "destinationId")?.to_owned();
    let list = admin.call("groups", json!({"id":id})).await?;
    ensure!(list["groups"][0]["destinationId"] == destination && list.get("token").is_none());
    ensure!(pilot.detail(admin).await?["bot"]["firstConnected"].is_null());
    Ok((group, edit, destination))
}

async fn pair_owner(owner: &Phone, key: &Passkey, relays: &Relays) -> Result<Phone> {
    let verifier = Sha256::digest([42u8; 32])
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let challenge = owner
        .call(
            "/v1/link/start",
            json!({"platform":"macos","verifier":verifier}),
            200,
        )
        .await?;
    let approval = owner
        .call("/v1/link/finish", key.assertion(&challenge, key), 200)
        .await?;
    pair(
        owner.link.remote_id(),
        relays,
        field(&approval, "grant")?,
        &"2a".repeat(32),
    )
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bot_direct_activity() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let other = pair_owner(&owner, &key, &relays).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    pilot.assign(&admin, true).await?;
    let bot = pilot.bot.to_string();
    let detail = pilot.detail(&admin).await?;
    let token = field(&detail, "token")?;
    let mut worker = Bot::open(&relays, id, token).await?;
    let ready = worker.expect("ready").await?;
    let caps = rows(&ready, "capabilities")?;
    ensure!(caps.contains(&json!("delivery")) && caps.contains(&json!("typing")));
    let page = sync(&owner, false, 0).await?;
    let contact = rows(&page, "contacts")?
        .iter()
        .find(|c| c["id"] == bot)
        .context("missing bot")?;
    let request = json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Is the trail open?",
        "accessRevision":contact["bot"]["accessRevision"]});
    let dm = api(&owner, "/v1/messages", request, 200).await?;
    let event = worker.event("dm", &dm["message"]).await?;
    let delivered = json!({"type":"delivered","eventId":event["eventId"]});
    let typing =
        |active: bool| json!({"type":"typing","eventId":event["eventId"], "active":active});
    let check_status = |page: &Value, status: &str| -> Result<i64> {
        let messages = rows(page, "messages")?;
        ensure!(
            messages.len() == 1
                && messages[0]["id"] == dm["message"]["id"]
                && messages[0]["status"] == status
                && messages[0]["readAt"].is_null(),
            "expected only the original DM in state {status}, got {} message(s) in state {:?}",
            messages.len(),
            messages.first().and_then(|m| m["status"].as_str())
        );
        page["cursor"].as_i64().context("missing cursor")
    };
    let check_typing = |page: &Value, active: bool| -> Result<()> {
        let lease = page["typingRemainingMs"][&bot].as_u64();
        ensure!(rows(page, "typing")?.contains(&json!(bot)) == active);
        ensure!(if active {
            matches!(lease, Some(1..=6000))
        } else {
            lease.is_none()
        });
        Ok(())
    };

    // Reading the event from the socket alone cannot establish delivery.
    let saved = sync(&other, false, 0).await?;
    let after = check_status(&saved, "saved")?;
    ensure!(check_status(&sync(&owner, false, 0).await?, "saved")? == after);
    check_typing(&saved, false)?;
    worker.echo(&delivered).await?;
    let received = sync(&other, false, after).await?;
    let cursor = check_status(&received, "delivered").context("incremental secondary")?;
    ensure!(cursor > after);
    check_typing(&received, false)?;
    check_status(&sync(&owner, false, after).await?, "delivered").context("incremental sender")?;
    worker.echo(&delivered).await?;
    for active in [true, false, true] {
        worker.echo(&typing(active)).await?;
        for device in [&owner, &other] {
            let update = sync(device, false, cursor).await?;
            ensure!(
                rows(&update, "messages")?.is_empty(),
                "activity rewrote the message"
            );
            check_typing(&update, active)?;
        }
    }

    // A disconnect must stop typing without waiting for lease expiry.
    worker.link.close(0u32.into(), b"");
    worker._endpoint.close().await;
    timeout(Duration::from_secs(3), async {
        loop {
            let update = sync(&other, false, cursor).await?;
            if check_typing(&update, false).is_ok() {
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .context("typing survived disconnect")??;
    drop(node);
    let (_restored, _) = start(&data, &relay, Some(true)).await?;
    let other = Phone::connect(&relay, &id.to_string(), &other.token).await?;
    let mut worker = Bot::open(&relays, id, token).await?;
    worker.expect("ready").await?;
    ensure!(worker.expect("event").await? == event);
    let history = sync(&other, false, 0).await?;
    check_status(&history, "delivered").context("restarted node")?;
    check_typing(&history, false)?;
    worker.echo(&delivered).await?;
    worker.echo(&typing(true)).await?;
    check_typing(&sync(&other, false, cursor).await?, true)?;
    sleep(Duration::from_millis(6200)).await;
    check_typing(&sync(&other, false, cursor).await?, false)?;
    worker.echo(&typing(true)).await?;
    worker.reply(&event, "The trail is open.", false).await?;
    let update = sync(&other, false, cursor).await?;
    check_typing(&update, false)?;
    let replies = rows(&update, "messages")?;
    ensure!(replies.len() == 1 && replies[0]["sender"] == bot);
    // A reply ends activity even while the event awaits its final ack.
    worker.write(typing(true)).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    check_typing(&sync(&other, false, cursor).await?, false)?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bot_reaction_feedback() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let other = pair_owner(&owner, &key, &relays).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    let bot = pilot.bot.to_string();
    let (group, _, destination) = authorize_group(&admin, &pilot).await?;
    let detail = pilot.detail(&admin).await?;
    let auth = json!({"type":"auth","token":field(&detail,"token")?,"capabilities":["reactions"]});
    let mut worker = Bot::authenticate(&relays, id, auth.clone()).await?;
    ensure!(
        rows(&worker.expect("ready").await?, "capabilities")?
            .iter()
            .any(|c| c == "reactions")
    );
    let page = sync(&owner, false, 0).await?;
    ensure!(page["canReactToBots"] == true);
    let contact = rows(&page, "contacts")?
        .iter()
        .find(|c| c["id"] == bot)
        .context("bot contact")?;
    let request = json!({"submissionId":Uuid::new_v4(),"peer":bot,"body":"Trail conditions?",
        "accessRevision":contact["bot"]["accessRevision"]});
    let dm = api(&owner, "/v1/messages", request.clone(), 200).await?;
    let source = worker.event("dm", &dm["message"]).await?;
    worker.reply(&source, "Open today.", true).await?;
    let mut cursor = 0;
    let replies = drain(&other, false, &mut cursor, &bot).await?;
    ensure!(replies.len() == 1);
    let target = &replies[0]["id"];
    api(
        &owner,
        "/v1/activity",
        json!({"peer":bot,"typing":true,"receipts":[{"id":target,"read":true}]}),
        200,
    )
    .await?;
    let react = |emoji: Option<&str>| json!({"peer":bot,"reaction":{"sender":bot,"id":target,"emoji":emoji}});
    // A retried device mutation must not emit a second event. The next
    // event after acknowledgement must be the actual replacement.
    for _ in 0..2 {
        api(&owner, "/v1/activity", react(Some("👍🏽")), 200).await?;
    }
    let added = worker.expect("event").await?;
    let feedback = |event: &Value, previous: Option<&str>, emoji: Option<&str>| -> Result<()> {
        ensure!(
            *event
                == json!({"type":"event","eventId":field(event,"eventId")?,"kind":"reaction",
            "chatId":source["chatId"],"senderId":source["senderId"],"messageId":target,
            "owner":true,"requestId":"fixed","emoji":emoji,"previousEmoji":previous}),
            "wrong reaction or leaked private activity"
        );
        Ok(())
    };
    feedback(&added, None, Some("👍🏽"))?;
    let updates = drain(&other, false, &mut cursor, &bot).await?;
    ensure!(
        updates.len() == 1
            && updates[0]["id"] == *target
            && updates[0]["reactions"]["mine"] == "👍🏽"
    );

    // Crash before the worker acknowledges. Check the same event and
    // reaction survive a fresh process and a full history fetch.
    drop(node);
    let (_restored, _) = start(&data, &relay, Some(true)).await?;
    let owner = Phone::connect(&relay, &id.to_string(), &owner.token).await?;
    let other = Phone::connect(&relay, &id.to_string(), &other.token).await?;
    // A legacy consumer can still read and acknowledge normal DMs. It
    // must neither receive nor consume the pending reaction.
    let mut legacy = Bot::open(&relays, id, field(&detail, "token")?).await?;
    legacy.expect("ready").await?;
    let mut next = request;
    next["submissionId"] = json!(Uuid::new_v4());
    let dm = api(&owner, "/v1/messages", next, 200).await?;
    let legacy_dm = legacy.event("dm", &dm["message"]).await?;
    legacy.ack(&legacy_dm).await?;
    let legacy_sync = sync(&other, false, 0).await?;
    ensure!(
        rows(&legacy_sync, "messages")?
            .iter()
            .any(|m| m["id"] == dm["message"]["id"] && m["status"] == "delivered")
    );
    ensure!(rows(&legacy_sync, "typing")?.is_empty());
    legacy.link.close(0u32.into(), b"");
    legacy._endpoint.close().await;
    let mut worker = Bot::authenticate(&relays, id, auth).await?;
    worker.expect("ready").await?;
    ensure!(worker.expect("event").await? == added);
    worker.ack(&added).await?;
    let history = drain(&other, false, &mut 0, &bot).await?;
    ensure!(history.len() == 1 && history[0]["reactions"]["mine"] == "👍🏽");
    let mut prior = added;
    for (previous, emoji) in [("👍🏽", Some("🔥")), ("🔥", None)] {
        api(&owner, "/v1/activity", react(emoji), 200).await?;
        let event = worker.expect("event").await?;
        feedback(&event, Some(previous), emoji)?;
        ensure!(event["eventId"] != prior["eventId"]);
        worker.ack(&event).await?;
        prior = event;
        let changed = drain(&other, false, &mut cursor, &bot).await?;
        ensure!(
            changed.len() == 1
                && changed[0]["id"] == *target
                && changed[0]["reactions"]["mine"] == json!(emoji)
        );
    }

    let mut group_cursor = 0;
    drain(&other, true, &mut group_cursor, &group).await?;
    worker.write(json!({"type":"post","destinationId":destination,"requestId":"post1","text":"Weather update"})).await?;
    worker.expect("posted").await?;
    let posts = drain(&other, true, &mut group_cursor, &group).await?;
    ensure!(posts.len() == 1 && posts[0]["sender"] == bot);
    let post = &posts[0]["id"];
    api(
        &owner,
        GROUP,
        json!({"action":"reaction","group":group,"sender":bot,"id":post,"emoji":"🔥"}),
        200,
    )
    .await?;
    let event = worker.expect("event").await?;
    ensure!(
        field(&event, "chatId")?.len() == 43
            && event["chatId"] != group
            && event["chatId"] != source["chatId"]
    );
    ensure!(field(&event, "senderId")?.len() == 43 && event["senderId"] != id.to_string());
    ensure!(
        event
            == json!({"type":"event","eventId":field(&event,"eventId")?,"kind":"reaction",
        "chatId":event["chatId"],"senderId":event["senderId"],"messageId":post,
        "requestId":"post1","emoji":"🔥","previousEmoji":null})
    );
    let updated = drain(&other, true, &mut group_cursor, &group).await?;
    ensure!(
        updated.len() == 1 && updated[0]["id"] == *post && updated[0]["reactions"]["mine"] == "🔥"
    );
    worker.write(json!({"type":"reply","eventId":event["eventId"],"requestId":"no","text":"Unsolicited"})).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    ensure!(
        drain(&other, true, &mut group_cursor, &group)
            .await?
            .is_empty()
    );
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn group_post_changes_are_negotiated_and_replay_without_new_messages() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    let (group, _, destination) = authorize_group(&admin, &pilot).await?;
    let detail = pilot.detail(&admin).await?;
    let token = field(&detail, "token")?;
    let other = pair_owner(&owner, &key, &relays).await?;
    let mut cursor = 0;
    drain(&other, true, &mut cursor, &group).await?;

    let connect_worker = async |capabilities: &[&str]| -> Result<Bot> {
        let mut bot = Bot::authenticate(
            &relays,
            id,
            json!({"type":"auth","token":token,"capabilities":capabilities}),
        )
        .await?;
        let ready = bot.expect("ready").await?;
        ensure!(
            rows(&ready, "capabilities")?
                .iter()
                .any(|v| v == "editNotify")
                == capabilities.contains(&"edit")
        );
        for name in ["edit", "delete"] {
            ensure!(
                rows(&ready, "capabilities")?.iter().any(|v| v == name)
                    == capabilities.contains(&name)
            );
        }
        Ok(bot)
    };
    let mut worker = connect_worker(&["edit"]).await?;
    let post = json!({"type":"post","destinationId":destination,"requestId":"one","text":"Today"});
    worker.write(post.clone()).await?;
    let posted = worker.expect("posted").await?;
    let message = field(&posted, "messageId")?.parse::<Uuid>()?;
    ensure!(
        posted
            == json!({"type":"posted","destinationId":destination,"requestId":"one","messageId":message})
    );
    let first = drain(&other, true, &mut cursor, &group).await?;
    ensure!(first.len() == 1 && first[0]["id"] == json!(message) && first[0]["body"] == "Today");
    let read = json!({"action":"read","group":group,"ids":[message]});
    api(&other, GROUP, read.clone(), 200).await?;

    let edit = json!({"type":"edit","destinationId":destination,"requestId":"two","messageId":message,"text":"Today · 5"});
    let delete = json!({"type":"delete","destinationId":destination,"requestId":"three","messageId":message});
    worker.write(delete.clone()).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    let mut worker = connect_worker(&["delete"]).await?;
    worker.write(edit.clone()).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    let mut worker = connect_worker(&["edit", "delete"]).await?;
    worker.write(post).await?;
    ensure!(worker.expect("posted").await? == posted);
    worker.write(edit.clone()).await?;
    let edited = worker.expect("edited").await?;
    ensure!(
        edited
            == json!({"type":"edited","destinationId":destination,"requestId":"two","messageId":message})
    );
    let updates = drain(&other, true, &mut cursor, &group).await?;
    ensure!(
        updates.len() == 1
            && updates[0]["id"] == json!(message)
            && updates[0]["sender"] == json!(pilot.bot)
            && updates[0]["body"] == "Today · 5"
            && updates[0]["editedAt"].is_number()
    );
    let mut conflict = edit.clone();
    conflict["text"] = json!("Different report");
    worker.write(conflict).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");

    // Recover a lost receipt on a fresh stream without advancing the paired phone.
    let mut worker = connect_worker(&["edit", "delete"]).await?;
    worker.write(edit.clone()).await?;
    ensure!(worker.expect("edited").await? == edited);
    ensure!(drain(&other, true, &mut cursor, &group).await?.is_empty());
    ensure!(sync(&other, true, cursor).await?["unreadByPeer"][&group].is_null());
    let sale = json!({"type":"edit","destinationId":destination,"requestId":"sale","messageId":message,"text":"Today · 6","notify":true});
    worker.write(sale.clone()).await?;
    let receipt = worker.expect("edited").await?;
    let changes = drain(&other, true, &mut cursor, &group).await?;
    ensure!(
        changes.len() == 1
            && changes[0]["id"] == json!(message)
            && changes[0]["body"] == "Today · 6"
    );
    let entry = changes[0]["alertEntry"]
        .as_i64()
        .context("missing edit alert")?;
    worker.write(sale).await?;
    ensure!(worker.expect("edited").await? == receipt);
    api(&owner, GROUP, read.clone(), 200).await?;
    let pending = sync(&other, true, cursor).await?;
    ensure!(pending["unreadByPeer"][&group] == 1 && rows(&pending, "messages")?.is_empty());
    let mut ack = read;
    ack["alertEntries"] = json!({(message.to_string()):entry});
    api(&other, GROUP, ack, 200).await?;
    ensure!(sync(&owner, true, 0).await?["unreadByPeer"][&group].is_null());
    worker.write(delete.clone()).await?;
    let deleted = worker.expect("deleted").await?;
    ensure!(
        deleted
            == json!({"type":"deleted","destinationId":destination,"requestId":"three","messageId":message})
    );
    let page = sync(&other, true, cursor).await?;
    ensure!(page["deletions"] == json!([{"group":group,"sender":pilot.bot,"id":message}]));
    worker.write(delete).await?;
    ensure!(worker.expect("deleted").await? == deleted);
    let mut missing = edit;
    missing["requestId"] = json!("four");
    worker.write(missing).await?;
    ensure!(worker.expect("error").await?["code"] == "not_found");
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn post_before_first_contact() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    let defaults = admin.call("bot-access", json!({"id":pilot.bot})).await?;
    let revision = defaults["revision"].as_i64().context("policy revision")?;
    ensure!(
        defaults
            == json!({"revision":revision,"directMessages":true,
        "personalApps":false,"ownerAlerts":true,"groupMode":"all","groups":[]})
    );
    let (group, edit, destination) = authorize_group(&admin, &pilot).await?;
    let detail = pilot.detail(&admin).await?;
    let token = field(&detail, "token")?;
    let other = pair_owner(&owner, &key, &relays).await?;
    let mut worker = Bot::open(&relays, id, token).await?;
    ensure!(
        rows(&worker.expect("ready").await?, "capabilities")?
            .iter()
            .any(|v| v == "post")
    );
    let request = json!({"type":"post","destinationId":destination,"requestId":"one","text":"Synthetic sale"});
    worker.write(request.clone()).await?;
    // Observe commit on a paired device and drop the stream without reading the receipt.
    timeout(Duration::from_secs(10), async {
        loop {
            let page = sync(&owner, true, 0).await?;
            if rows(&page, "messages")?
                .iter()
                .any(|m| m["body"] == "Synthetic sale")
            {
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(30)).await;
        }
    })
    .await??;
    worker.link.close(0u32.into(), b"");
    timeout(Duration::from_secs(10), async {
        while admin.call("status", json!({"id":pilot.bot})).await?["bot"]["status"] == "connected" {
            sleep(Duration::from_millis(30)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    let mut worker = Bot::open(&relays, id, token).await?;
    worker.expect("ready").await?;
    worker.write(request.clone()).await?;
    ensure!(
        worker.expect("posted").await?
            == json!({"type":"posted","destinationId":destination,"requestId":"one"})
    );
    for device in [&owner, &other] {
        let snapshot = sync(device, true, 0).await?;
        let messages = rows(&snapshot, "messages")?
            .iter()
            .filter(|m| m["sender"] == json!(pilot.bot))
            .collect::<Vec<_>>();
        ensure!(
            messages.len() == 1
                && messages[0]["body"] == "Synthetic sale"
                && messages[0]["recipient"] == group
                && messages[0]["botAuthorName"] == pilot.name
        );
        ensure!(
            snapshot["groups"][0]["group"]["members"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["bot"]["posting"]["destinationId"] == destination)
        );
    }
    let mut disable = edit.clone();
    disable["enabled"] = json!(false);
    disable["previousDestinationId"] = json!(destination);
    api(&other, "/v1/bots/group-posting", disable.clone(), 200).await?;
    ensure!(
        admin.call("groups", json!({"id":pilot.bot})).await?["groups"][0]["destinationId"]
            .is_null()
    );
    let replacement = admin.call("group-posting", edit.clone()).await?;
    ensure!(field(&replacement, "destinationId")? != destination);
    api(&owner, "/v1/bots/group-posting", disable, 409).await?;
    let mut stale = request;
    stale["requestId"] = json!("two");
    worker.write(stale).await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    // Use a second real account endpoint to negotiate group post support.
    let invitation = owner.call(INVITE, json!({}), 200).await?;
    let (guest, _) = public.enroll(&relay, &invitation, "Guest").await?;
    let invite = json!({"id":pilot.bot,"group":group,"grant":edit["grant"],
        "destinationId":replacement["destinationId"],"contactId":guest.link.remote_id()});
    let queued = admin.call("queue-group-contact", invite.clone()).await?;
    ensure!(queued == admin.call("queue-group-contact", invite.clone()).await?);
    let list = admin.call("groups", json!({"id":pilot.bot})).await?;
    let pending = &list["groups"][0]["pendingInvitation"];
    ensure!(
        field(pending, "requestId")? == field(&queued, "requestId")?
            && pending["expiresAt"].is_i64()
            && pending["expiresAt"] == queued["expiresAt"]
            && pending["contactId"] == json!(guest.link.remote_id())
    );
    ensure!(rows(&sync(&guest, true, 0).await?, "invitations")?.is_empty());
    admin
        .call(
            "cancel-group-contact",
            json!({"id":pilot.bot,"group":group,"requestId":queued["requestId"]}),
        )
        .await?;
    let list = admin.call("groups", json!({"id":pilot.bot})).await?;
    ensure!(list["groups"][0]["pendingInvitation"].is_null());
    admin.call("invite-group-contact", invite.clone()).await?;
    ensure!(admin.call("invite-group-contact", invite).await.is_err());
    timeout(Duration::from_secs(15), async {
        loop {
            let page = sync(&guest, true, 0).await?;
            if rows(&page, "invitations")?.iter().any(|i| i["id"] == group) {
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await??;
    api(
        &guest,
        GROUP,
        json!({"action":"respond","group":group,"accept":true}),
        200,
    )
    .await?;
    // Narrow an existing installation, without recreating the bot, rotating
    // its token or enabling posting again. A stale edit cannot reopen DMs.
    let policy = json!({"id":pilot.bot,"revision":revision,"directMessages":false,
        "ownerAlerts":false,"groupMode":"selected","groups":[group]});
    let selected = admin.call("set-bot-access", policy.clone()).await?;
    ensure!(
        selected
            == json!({"revision":revision+1,"directMessages":false,
        "personalApps":false,"ownerAlerts":false,"groupMode":"selected","groups":[group]})
    );
    let mut stale = defaults;
    stale["id"] = json!(pilot.bot);
    ensure!(admin.call("set-bot-access", stale).await.is_err());
    ensure!(admin.call("bot-access", json!({"id":pilot.bot})).await? == selected);
    for device in [&owner, &other] {
        let snapshot = sync(device, false, 0).await?;
        let contacts = rows(&snapshot, "contacts")?;
        ensure!(
            contacts
                .iter()
                .any(|c| c["id"] == json!(guest.link.remote_id()))
        );
        let contact = contacts
            .iter()
            .find(|c| c["id"] == json!(pilot.bot))
            .context("bot contact")?;
        ensure!(contact["bot"]["assigned"] == true && contact["bot"]["status"] == "paused");
        api(device, "/v1/messages", json!({"submissionId":Uuid::new_v4(),
            "peer":pilot.bot,"body":"Blocked","accessRevision":field(&contact["bot"], "accessRevision")?}),409).await?;
        let page = sync(device, true, 0).await?;
        ensure!(
            rows(&page["groups"][0]["group"], "members")?
                .iter()
                .any(|m| m["bot"]["posting"]
                    == json!({"grant":edit["grant"],"destinationId":replacement["destinationId"]}))
        );
    }
    let mut worker = Bot::open(&relays, id, token).await?;
    worker.expect("ready").await?;
    let page = sync(&owner, true, 0).await?;
    let access = field(&page["groups"][0]["group"], "botAccessRevision")?;
    let message = post(
        &owner,
        &group,
        "Bot status?",
        json!({"botAccessRevision":access,
        "mentions":[{"id":pilot.bot,"start":0,"length":3}]}),
    )
    .await?;
    let mention = worker.expect("event").await?;
    ensure!(
        mention["destinationId"] == replacement["destinationId"]
            && mention["kind"] == "mention"
            && mention["messageId"] == message["id"]
            && mention.get("owner").is_none()
            && mention.as_object().is_some_and(|o| o.len() == 8)
    );
    worker.write(json!({"type":"post","destinationId":mention["destinationId"],"requestId":"three","text":"New post"})).await?;
    ensure!(worker.expect("posted").await?["destinationId"] == replacement["destinationId"]);
    worker
        .write(json!({"type":"ack","eventId":mention["eventId"]}))
        .await?;
    ensure!(worker.expect("acked").await?["eventId"] == mention["eventId"]);
    timeout(Duration::from_secs(15), async {
        loop {
            let page = sync(&guest, true, 0).await?;
            ensure!(
                !page
                    .to_string()
                    .contains(field(&replacement, "destinationId")?)
            );
            if rows(&page, "messages")?
                .iter()
                .any(|m| m["body"] == "New post" && m["sender"] == json!(pilot.bot))
            {
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await??;
    let page = sync(&owner, true, 0).await?;
    let access = field(&page["groups"][0]["group"], "botAccessRevision")?;
    let source = rows(&page, "messages")?
        .iter()
        .find(|m| m["body"] == "New post")
        .context("missing group post")?;
    let question = post(
        &owner,
        &group,
        "How far?",
        json!({"botAccessRevision":access,"replyTo":{"id":source["id"],"sender":pilot.bot}}),
    )
    .await?;
    let event = worker.expect("event").await?;
    ensure!(
        event["destinationId"] == replacement["destinationId"]
            && event["kind"] == "reply"
            && event["messageId"] == question["id"]
            && event.get("owner").is_none()
            && event.as_object().is_some_and(|o| o.len() == 8)
    );
    worker.reply(&event, "Two miles.", true).await?;
    worker
        .write(json!({"type":"notify","requestId":"private","text":"Blocked alert"}))
        .await?;
    ensure!(worker.expect("error").await?["code"] == "forbidden");
    ensure!(
        !rows(&sync(&other, false, 0).await?, "messages")?
            .iter()
            .any(|m| m["sender"] == json!(pilot.bot) || m["recipient"] == json!(pilot.bot))
    );

    // Pre-authorizing another group must not grant a seat or a destination.
    let another = admin
        .call(
            "create-group",
            json!({"id":pilot.bot,"name":"Other",
        "requestId":Uuid::new_v4()}),
        )
        .await?;
    let second = field(&another, "group")?;
    let add = json!({"id":pilot.bot,"group":second,"requestId":Uuid::new_v4()});
    ensure!(admin.call("add-group-bot", add.clone()).await.is_err());
    let mut expanded = policy;
    expanded["revision"] = selected["revision"].clone();
    expanded["groups"] = json!([group, second]);
    admin.call("set-bot-access", expanded).await?;
    let list = admin.call("groups", json!({"id":pilot.bot})).await?;
    ensure!(
        rows(&list, "groups")?
            .iter()
            .any(|g| g["group"] == second && g["grant"].is_null() && g["destinationId"].is_null())
    );
    admin.call("add-group-bot", add).await?;
    let list = admin.call("groups", json!({"id":pilot.bot})).await?;
    ensure!(
        rows(&list, "groups")?.iter().any(|g| g["group"] == second
            && g["grant"].is_string()
            && g["destinationId"].is_null())
    );
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bot_pilot() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Pilot").await?;
    let id = owner.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let secret = [42u8; 32];
    use std::fmt::Write;
    let mut verifier = String::new();
    for byte in Sha256::digest(secret) {
        write!(verifier, "{byte:02x}")?;
    }
    let challenge = owner
        .call(
            "/v1/link/start",
            json!({"platform":"macos","verifier":verifier}),
            200,
        )
        .await?;
    let approval = owner
        .call("/v1/link/finish", key.assertion(&challenge, &key), 200)
        .await?;
    let phone = pair(id, &relays, field(&approval, "grant")?, &"2a".repeat(32)).await?;
    let pilots = run_paired(&admin, &relays, &phone, Some(&owner)).await?;
    admin.post("logout", json!({})).await?;
    let owner_token = owner.token;
    drop(node);
    purge_all(&data, &pilots)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    ensure!(rows(&admin.call("list", json!({})).await?, "bots")?.is_empty());
    let restored = Phone::connect(&relay, &id.to_string(), &owner_token).await?;
    restored.expect_contacts(&[]).await?;
    ensure!(rows(&sync(&restored, false, 0).await?, "messages")?.is_empty());
    let groups = sync(&restored, true, 0).await?;
    ensure!(rows(&groups, "groups")?.is_empty() && rows(&groups, "messages")?.is_empty());
    eprintln!("Verified dry run, mismatched ID refusal, purge, restart and original account");
    Ok(())
}

// The helper reuses the actual desktop listener. The socket and QR disappear
// after approval/expiration; the device and bot tokens never leave this process.
#[cfg(target_os = "macos")]
async fn approval(owner: EndpointId) -> Result<Value> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let folder = tempfile::tempdir_in("/private/tmp")?;
    std::fs::set_permissions(folder.path(), std::fs::Permissions::from_mode(0o700))?;
    let socket = folder.path().join("grant");
    let listener = tokio::net::UnixListener::bind(&socket)?;
    let helper = std::env::var_os("PEPPER_PILOT_LINK").context("build bot_pilot_link first")?;
    let _process = Process::new(Command::new(helper).arg(socket).spawn()?);
    let (stream, _) = timeout(Duration::from_secs(10), listener.accept()).await??;
    let mut reader = BufReader::new(stream).lines();
    let first = reader
        .next_line()
        .await?
        .context("listener startup failed")?;
    let begin: Value = serde_json::from_str(&first)?;
    let endpoint = field(&begin, "endpoint")?.parse::<EndpointId>()?;
    let url = format!("https://peppermessenger.com/pair#link={endpoint}");
    let svg = qrcode::QrCode::new(url.as_bytes())?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(512, 512)
        .build();
    let path = folder.path().join("link.svg");
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)?
        .write_all(svg.as_bytes())?;
    eprintln!(
        "Scan {} from Link Desktop within 120 seconds. Wait for the matching code.",
        path.display()
    );
    let mut code = None;
    while let Some(line) = reader.next_line().await? {
        let message: Value = serde_json::from_str(&line)?;
        match message["state"].as_str() {
            Some("waiting") => continue,
            Some("scanned") => {
                let digits = field(&message, "code")?;
                ensure!(digits.len() == 6 && digits.bytes().all(|c| c.is_ascii_digit()));
                eprintln!("Approve only if the phone shows {digits}");
                code = Some(digits.to_owned());
            }
            Some("approved") => {
                ensure!(
                    code.as_deref() == Some(field(&message, "code")?)
                        && message["accountId"] == owner.to_string(),
                    "approval mismatch"
                );
                return Ok(message);
            }
            _ => break,
        }
    }
    anyhow::bail!("desktop approval expired")
}

#[cfg(target_os = "macos")]
// An operator must explicitly opt in, provide a one-use admin login and approve a
// new Desktop Link. Never accept an existing user's device token. Run the scoped
// CLI purge offline after this test (including after an interrupted run).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires explicit operator approval, private setup and a fresh Desktop Link"]
async fn live_bot_pilot() -> Result<()> {
    let owner = std::env::var("PEPPER_PILOT_OWNER")?.parse::<EndpointId>()?;
    let origin = std::env::var("PEPPER_PILOT_ORIGIN")?;
    use std::io::IsTerminal;
    ensure!(
        !std::io::stdin().is_terminal(),
        "pipe a one-time admin-code to stdin"
    );
    let mut code = String::new();
    std::io::stdin().read_line(&mut code)?;
    let admin = Admin::login(&origin, code.trim(), owner).await?;
    let outcome = async {
        let input = timeout(Duration::from_secs(145), approval(owner)).await??;
        let relays = Relays::default();
        let device = pair(
            owner,
            &relays,
            field(&input, "grant")?,
            field(&input, "secret")?,
        )
        .await?;
        run_paired(&admin, &relays, &device, None).await?;
        Ok(())
    }
    .await;
    admin
        .post("logout", json!({}))
        .await
        .context("owner sign-out failed")?;
    outcome
}

// Use real device, CLI and private HTTP paths. Never print responses, cookies or codes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn owner_sign_in_code_is_private_and_single_use() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let verifier = Sha256::digest([42u8; 32])
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let challenge = owner
        .call(
            "/v1/link/start",
            json!({"platform":"macos","verifier":verifier}),
            200,
        )
        .await?;
    let approval = owner
        .call("/v1/link/finish", key.assertion(&challenge, &key), 200)
        .await?;
    let desktop = pair(id, &relays, field(&approval, "grant")?, &"2a".repeat(32)).await?;
    let invite = owner.call(INVITE, json!({}), 200).await?;
    let (guest, guest_key) = public.enroll(&relay, &invite, "Guest").await?;
    let second = public.recover(&relay, &guest_key, &guest).await?;
    let before = sync(&owner, false, 0).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let request = |action: &str, browser: &str, body: Value| {
        admin
            .http
            .post(format!("{}/admin/{action}", admin.origin))
            .header(header::ORIGIN, &admin.origin)
            .header("X-Pepper-Setup", "1")
            .header(header::COOKIE, browser)
            .json(&body)
            .send()
    };
    let request_code = request("request-code", "", json!({})).await?;
    ensure!(
        request_code.status() == 200 && request_code.headers()[header::CACHE_CONTROL] == "no-store"
    );
    let cookie = request_code.headers()[header::SET_COOKIE]
        .to_str()?
        .to_owned();
    ensure!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
    let browser = cookie.split(';').next().context("missing browser")?;
    ensure!(request_code.json::<Value>().await? == json!({"expiresIn":300,"retryAfter":60}));
    ensure!(request("request-code", "", json!({})).await?.status() == 429);
    admin.call("list", json!({})).await?;
    let phone = sync(&owner, false, 0).await?;
    let message = &phone["adminSignIn"];
    let code = field(message, "code")?;
    ensure!(
        message["origin"] == admin.origin
            && code.len() == 8
            && code.bytes().all(|b| b.is_ascii_digit())
    );
    ensure!(
        phone["wakeRevision"] != before["wakeRevision"] && phone["messages"] == before["messages"]
    );
    ensure!(
        sync(&desktop, false, 0).await?["adminSignIn"] == *message,
        "paired desktop did not receive the same system message"
    );
    ensure!(sync(&guest, false, 0).await?.get("adminSignIn").is_none());
    let login = json!({"code": code});
    ensure!(request("login", "", login.clone()).await?.status() == 401);
    let signed_in = request("login", browser, login.clone()).await?;
    ensure!(signed_in.status() == 200);
    let session = signed_in.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("session")?;
    ensure!(request("list", session, json!({})).await?.status() == 200);
    ensure!(request("login", browser, login).await?.status() == 401);
    for paired in [&owner, &desktop] {
        let cleared = sync(paired, false, 0).await?;
        ensure!(
            cleared.get("adminSignIn").is_none()
                && cleared["wakeRevision"] != phone["wakeRevision"]
        );
    }

    // The CLI owner session and the paired owner session must coexist.
    let guest_id = guest.link.remote_id();
    let change = |role: &str| json!({"id":guest_id,"role":role});
    ensure!(admin.call("registration", json!({})).await?["code"] == grant["code"]);
    ensure!(
        request("set-role", session, json!({"id":id,"role":"member"}))
            .await?
            .status()
            == 400
    );
    ensure!(
        request(
            "set-role",
            session,
            json!({"id":iroh::SecretKey::generate().public(),"role":"admin"})
        )
        .await?
        .status()
            == 400
    );
    let member = sync(&guest, false, 0).await?;
    ensure!(member["nodeRole"] == "member");
    let named = json!({"name":"gUeSt"});
    ensure!(request("request-code", "", named.clone()).await?.status() == 200);
    ensure!(sync(&guest, false, 0).await?.get("adminSignIn").is_none());
    let remote = EndpointAddr::new(guest_id).with_relay_url(relay.clone());
    let watch = second._endpoint.connect(remote, b"pepper/wake/1").await?;
    let idle = |revision: Value| {
        let request = json!({"token":second.token,"revision":revision});
        let watch = &watch;
        async move {
            let (mut tx, mut rx) = watch.open_bi().await?;
            tx.write_all(&serde_json::to_vec(&request)?).await?;
            tx.finish()?;
            ensure!(rx.read_to_end(2).await? == b"ok");
            Ok::<_, anyhow::Error>(())
        }
    };
    let mut waiting = Box::pin(idle(sync(&second, false, 0).await?["wakeRevision"].clone()));
    ensure!(
        timeout(Duration::from_millis(100), &mut waiting)
            .await
            .is_err()
    );
    admin.call("set-role", change("admin")).await?;
    timeout(Duration::from_secs(4), waiting).await??;
    ensure!(sync(&second, false, 0).await?["nodeRole"] == "admin");
    let elevated = sync(&guest, false, 0).await?;
    ensure!(elevated["nodeRole"] == "admin" && elevated["wakeRevision"] != member["wakeRevision"]);
    ensure!(elevated.get("nodeUpdates").is_none() && elevated.get("adminNodeUpdates").is_some());
    let issued = request("request-code", "", named).await?;
    let challenge = issued.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("browser")?;
    let msg = sync(&guest, false, 0).await?;
    let pin = field(&msg["adminSignIn"], "code")?;
    ensure!(sync(&second, false, 0).await?["adminSignIn"] == msg["adminSignIn"]);
    ensure!(sync(&owner, false, 0).await?.get("adminSignIn").is_none());
    let login = json!({"code":pin});
    ensure!(request("login", browser, login.clone()).await?.status() == 401);
    let response = request("login", challenge, login).await?;
    let delegated = response.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("delegated session")?;
    let roster = request("list", delegated, json!({}))
        .await?
        .json::<Value>()
        .await?;
    ensure!(roster["role"] == "admin" && roster["actorId"] == guest_id.to_string());
    ensure!(roster.get("bots").is_none() && roster.get("assignments").is_none());
    ensure!(
        rows(&roster, "people")?
            .iter()
            .all(|person| person.get("photo").is_none())
    );
    for (action, body) in [
        ("registration", json!({})),
        ("access-log", json!({})),
        ("set-role", change("member")),
        ("detail", json!({})),
        ("groups", json!({})),
        ("assign", json!({})),
        ("bot-access", json!({})),
        (
            "updates",
            json!({"action":"configure","hour":2,"automatic":true}),
        ),
    ] {
        ensure!(
            request(action, delegated, body).await?.status() == 403,
            "allowed {action}"
        );
    }
    ensure!(
        request("updates", delegated, json!({"action":"status"}))
            .await?
            .status()
            == 200
    );
    let mut waiting = Box::pin(idle(sync(&second, false, 0).await?["wakeRevision"].clone()));
    ensure!(
        timeout(Duration::from_millis(100), &mut waiting)
            .await
            .is_err()
    );
    ensure!(
        request("set-role", session, change("member"))
            .await?
            .status()
            == 200
    );
    timeout(Duration::from_secs(4), waiting).await??;
    ensure!(sync(&second, false, 0).await?["nodeRole"] == "member");
    let demoted = sync(&guest, false, 0).await?;
    ensure!(demoted["nodeRole"] == "member" && demoted.get("adminNodeUpdates").is_none());
    ensure!(request("list", delegated, json!({})).await?.status() == 401);
    let log = admin.call("access-log", json!({})).await?;
    let events = rows(&log, "entries")?;
    ensure!(events.len() == 2 && events[0]["action"] == "revoke" && events[1]["action"] == "grant");
    ensure!(events.iter().all(
        |event| event["actorId"] == id.to_string() && event["targetId"] == guest_id.to_string()
    ));
    // Regrant must never resurrect an old session or an unredeemed code.
    admin.call("set-role", change("admin")).await?;
    ensure!(request("list", delegated, json!({})).await?.status() == 401);
    let issued = request("request-code", "", json!({"name":"Guest"})).await?;
    let challenge = issued.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("browser")?;
    let msg = sync(&guest, false, 0).await?;
    let pin = field(&msg["adminSignIn"], "code")?;
    admin.call("set-role", change("member")).await?;
    admin.call("set-role", change("admin")).await?;
    ensure!(
        request("login", challenge, json!({"code":pin}))
            .await?
            .status()
            == 401
    );
    ensure!(sync(&guest, false, 0).await?.get("adminSignIn").is_none());
    let token = second.token.clone();
    drop(watch);
    drop(second);
    admin.call("set-role", change("member")).await?;
    let connected = Phone::connect(&relay, &guest_id.to_string(), &token).await?;
    ensure!(sync(&connected, false, 0).await?["nodeRole"] == "member");
    admin.call("set-role", change("admin")).await?;
    let issued = request("request-code", "", json!({"name":"Guest"})).await?;
    let challenge = issued.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("browser")?;
    let msg = sync(&guest, false, 0).await?;
    let pin = field(&msg["adminSignIn"], "code")?;
    let response = request("login", challenge, json!({"code":pin})).await?;
    let delegated = response.headers()[header::SET_COOKIE]
        .to_str()?
        .split(';')
        .next()
        .context("session")?;
    ensure!(request("list", delegated, json!({})).await?.status() == 200);
    let recovered = disposable_admin(ui, &data, id).await?;
    for cookie in [session, &admin.cookie, delegated] {
        ensure!(request("list", cookie, json!({})).await?.status() == 401);
    }
    ensure!(recovered.call("list", json!({})).await?["role"] == "owner");
    Ok(())
}
