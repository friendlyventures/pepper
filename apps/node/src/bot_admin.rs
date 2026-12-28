//! Served only by the private setup listener. The setup middleware checks
//! Origin, Host, Fetch Metadata and X-Pepper-Setup before this handler runs.
use crate::{
    bots::{
        Access, Hub, profiles,
        roles::Role,
        sign_in::{COOLDOWN, LIFETIME, RetryAfter},
    },
    store::{Denied, Shared, Store},
};
use anyhow::Result;
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use iroh::EndpointId;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

type Failure = (StatusCode, Json<Value>);

fn invalid() -> Failure {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error":"invalid_request"})),
    )
}
fn denied() -> Failure {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({"error":"sign_in_required"})),
    )
}
fn unavailable() -> Failure {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({"error":"try_again"})),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Posting {
    id: EndpointId,
    group: String,
    grant: Uuid,
    enabled: bool,
    #[serde(deserialize_with = "Option::deserialize")]
    previous_destination_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Create {
    id: EndpointId,
    name: String,
    request_id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Add {
    id: EndpointId,
    group: String,
    request_id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Groups {
    id: EndpointId,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Invitation {
    id: EndpointId,
    group: String,
    grant: Uuid,
    destination_id: String,
    contact_id: EndpointId,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Cancellation {
    id: EndpointId,
    group: String,
    request_id: Uuid,
}

// One loop on the owner node, independent of setup sessions, worker
// connections and device presence. The archive owns deadlines and backoff.
pub(crate) async fn deliver_invitations(db: Shared) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tick.tick().await;
        if db.retry_bot_invitations().await.is_err() {
            eprintln!("Could not process pending bot group invitations");
        }
    }
}

impl Invitation {
    fn check(&self, store: &Store) -> Result<()> {
        store.check_bot_invitation(
            &self.group,
            self.id,
            self.grant,
            &self.destination_id,
            self.contact_id,
        )
    }
}

// Only an authenticated setup session or the hosting owner's paired device
// can edit a local destination. A bot token is never a management credential.
fn check_owner(store: &Store, id: EndpointId, device: Option<&str>) -> Result<()> {
    if let Some(token) = device {
        store.authorize(token)?;
    }
    store.require_hosted_bot(id)
}

impl Shared {
    pub(crate) async fn change_group_posting(
        &self,
        device: Option<String>,
        edit: Posting,
    ) -> Result<Value> {
        let Posting {
            id,
            group,
            grant,
            enabled,
            previous_destination_id,
        } = edit;
        // Never delay a revocation on another node being reachable.
        let peers = if enabled {
            let auth = device.clone();
            self.with_store(move |s| check_owner(s, id, auth.as_deref()))
                .await?;
            Some(self.require_group_posting(group.clone()).await?)
        } else {
            None
        };
        self.run(move |s| {
            check_owner(s, id, device.as_deref())?;
            if let Some(peers) = peers {
                anyhow::ensure!(
                    s.posting_peers(&group)? == peers,
                    Denied::GroupBotsUnavailable
                );
            }
            let destination = s.set_group_posting(
                &group,
                id,
                grant,
                enabled,
                previous_destination_id.as_deref(),
            )?;
            Ok(json!({"destinationId":destination}))
        })
        .await
    }
}

fn group_error(error: anyhow::Error) -> Failure {
    match error.downcast_ref::<Denied>() {
        Some(
            Denied::GroupBotsUnavailable
            | Denied::PngPhotosUnavailable
            | Denied::ExtendedMediaUnavailable,
        ) => (
            StatusCode::CONFLICT,
            Json(json!({"error":"incompatible_peer"})),
        ),
        Some(Denied::Conflict) => (StatusCode::CONFLICT, Json(json!({"error":"group_changed"}))),
        Some(_) => invalid(),
        None => unavailable(),
    }
}

pub(crate) fn routes() -> Router<Shared> {
    Router::new()
        .route("/admin/{action}", post(handle))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

fn origin(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::ORIGIN)?.to_str().ok()?;
    let url = value.parse::<axum::http::Uri>().ok()?;
    let host = url.host()?;
    let authority = url.authority()?.as_str();
    // This origin appears on a trusted owner device. Accept only the
    // browser serialization, without userinfo, paths or ambiguous host text.
    if authority.len() > 260
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-[]:".contains(&b))
        || reqwest::Url::parse(value)
            .ok()?
            .origin()
            .ascii_serialization()
            != value
    {
        return None;
    }
    match url.scheme_str()? {
        "https" => Some(value),
        "http" if matches!(host, "127.0.0.1" | "localhost" | "[::1]") => Some(value),
        _ => None,
    }
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut matches = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|v| v.trim().split_once('='))
        .filter(|(key, _)| *key == name);
    let (_, value) = matches.next()?;
    matches.next().is_none().then_some(value)
}

async fn people(hub: &Hub, photos: bool) -> Result<(Vec<EndpointId>, Vec<Value>)> {
    let mut accounts = Vec::new();
    let mut list = Vec::new();
    let owner = hub.owner();
    for store in hub.stores() {
        if let Some((person, photo)) = store
            .with_store(move |s| {
                if s.is_deleted()? {
                    return Ok(None);
                }
                Ok(Some((
                    s.account.clone(),
                    if photos { Some(s.admin_photo()?) } else { None },
                )))
            })
            .await?
        {
            accounts.push(person.id);
            let mut entry = json!({"id":person.id,"name":person.name,"owner":person.id==owner,"role":hub.role(person.id)?});
            if let Some(photo) = photo {
                entry["photo"] = json!(photo);
            }
            list.push(entry);
        }
    }
    list.sort_by_key(|p| {
        (
            !p["owner"].as_bool().unwrap_or(false),
            p["name"].as_str().unwrap_or_default().to_lowercase(),
        )
    });
    Ok((accounts, list))
}

fn owner_registry(s: &Store) -> Result<Hub> {
    s.owned_bot_registry()?
        .cloned()
        .ok_or_else(|| Denied::BotOwner.into())
}

fn login_error(error: anyhow::Error) -> Failure {
    match error.downcast_ref::<RetryAfter>() {
        Some(RetryAfter(seconds)) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"try_later","retryAfter":seconds})),
        ),
        None => denied(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignIn {
    name: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeRole {
    id: EndpointId,
    role: String,
}

async fn notify(store: Shared) {
    let _ = store
        .with_store(|s| {
            s.notify_devices();
            Ok(())
        })
        .await;
}

async fn request_code(
    db: &Shared,
    body: Value,
    origin: String,
    browser: String,
) -> Result<String, Failure> {
    let input: SignIn = serde_json::from_value(body).map_err(|_| invalid())?;
    let named = input.name.is_some();
    let (hub, people) = db
        .with_store(move |s| {
            let hub = owner_registry(s)?;
            if named {
                hub.admit_name_request()?;
            }
            Ok((hub, s.people.clone()))
        })
        .await
        .map_err(login_error)?;
    let actor = if let Some(name) = &input.name {
        let name = name.trim();
        if !crate::store::valid_name(name) {
            return Err(invalid());
        }
        // Joins and renames use this same case-insensitive, unique local index.
        people
            .ok_or_else(unavailable)?
            .by_name(name.to_owned())
            .await
            .map_err(|_| unavailable())?
    } else {
        Some(hub.owner())
    };
    // Named requests have the same response even for a non-existent account,
    // a member, or a throttled request. Never send codes to the entire node.
    let fake = || crate::bots::challenge_key().map_err(|_| unavailable());
    let Some(actor) = actor else { return fake() };
    let Some(target) = hub.store(actor) else {
        return fake();
    };
    let registry = hub.clone();
    let result = target
        .with_store(move |s| {
            if let Some(name) = input.name {
                anyhow::ensure!(
                    name.trim().to_lowercase() == s.account.name.trim().to_lowercase(),
                    Denied::NodeOwner
                );
            }
            anyhow::ensure!(s.node_role()? != Role::Member, Denied::NodeOwner);
            let challenge = registry.request_code(actor, &origin, &browser)?;
            s.notify_devices();
            Ok(challenge)
        })
        .await;
    let (key, id) = match result {
        Ok(pair) => pair,
        Err(_) if named => return fake(),
        Err(e) => return Err(login_error(e)),
    };
    let weak = target.downgrade();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(LIFETIME)).await;
        if let Some(db) = weak.upgrade() {
            let _ = db
                .with_store(move |s| {
                    if let Some(hub) = &s.bots
                        && hub.expire_code(actor, id)?
                    {
                        s.notify_devices();
                    }
                    Ok(())
                })
                .await;
        }
    });
    Ok(key)
}

async fn handle(
    State(db): State<Shared>,
    Path(action): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Failure> {
    let origin = origin(&headers)
        .ok_or_else(|| {
            (
                StatusCode::FORBIDDEN,
                Json(json!({"error":"https_required"})),
            )
        })?
        .to_owned();
    let secure = origin.starts_with("https://");
    let name = if secure {
        "__Host-cn-owner"
    } else {
        "cn-local-owner"
    };
    let flags = if secure {
        "Secure; Path=/"
    } else {
        "Path=/admin"
    };
    if !headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(invalid());
    }
    let body: Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
    if !body.is_object() {
        return Err(invalid());
    }
    let challenge_name = if secure {
        "__Host-cn-challenge"
    } else {
        "cn-local-challenge"
    };
    let browser = cookie(&headers, challenge_name)
        .unwrap_or_default()
        .to_owned();
    if action == "request-code" {
        let key = request_code(&db, body, origin, browser).await?;
        let value = format!(
            "{challenge_name}={key}; {flags}; HttpOnly; SameSite=Strict; Max-Age={LIFETIME}"
        );
        return Ok((
            [(header::SET_COOKIE, value)],
            Json(json!({"expiresIn":LIFETIME,"retryAfter":COOLDOWN})),
        )
            .into_response());
    }
    let session = cookie(&headers, name).unwrap_or_default().to_owned();
    let login = action == "login";
    let logout = action == "logout";
    let code = body
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let (hub, key, auth, actor) = db
        .with_store(move |s| {
            let hub = owner_registry(s)?;
            if login {
                let (key, actor) = hub.login(&code, &origin, &browser).inspect_err(|err| {
                    // Consuming the last attempt also removes the transient message.
                    if let Some(actor) = err.downcast_ref::<EndpointId>()
                        && let Some(store) = hub.store(*actor)
                    {
                        tokio::spawn(notify(store));
                    }
                })?;
                Ok((hub, key, None, actor))
            } else {
                let auth = hub.authorize_admin(&session, &origin, logout)?;
                let actor = auth.actor;
                Ok((hub, String::new(), Some(auth), actor))
            }
        })
        .await
        .map_err(login_error)?;
    if login || logout {
        if login && let Some(account) = hub.store(actor) {
            notify(account).await;
        }
        let seconds = if logout { 0 } else { 28800 };
        let value = format!("{name}={key}; {flags}; HttpOnly; SameSite=Strict; Max-Age={seconds}");
        return Ok(([(header::SET_COOKIE, value)], Json(json!({}))).into_response());
    }
    let auth = auth.ok_or_else(denied)?;
    let remaining = auth.remaining;
    let owner = actor == hub.owner();
    if !owner {
        let account = hub.store(actor).ok_or_else(denied)?;
        let active = account
            .with_store(|s| Ok(s.node_role()? == Role::Admin))
            .await
            .map_err(|_| denied())?;
        if !active {
            return Err(denied());
        }
        if !matches!(action.as_str(), "list" | "updates") {
            return Err((StatusCode::FORBIDDEN, Json(json!({"error":"forbidden"}))));
        }
    }
    match action.as_str() {
        "set-role" => {
            let change: ChangeRole = serde_json::from_value(body).map_err(|_| invalid())?;
            let grant = match change.role.as_str() {
                "admin" => true,
                "member" => false,
                _ => return Err(invalid()),
            };
            let target = hub.store(change.id).ok_or_else(invalid)?;
            target
                .with_store(move |s| hub.set_admin(&auth, s, grant))
                .await
                .map_err(|_| invalid())?;
            return Ok(Json(json!({"ok":true})).into_response());
        }
        "access-log" => {
            if body != json!({}) {
                return Err(invalid());
            }
            let log = db
                .with_store(move |_| hub.access_log(&auth))
                .await
                .map_err(|_| denied())?;
            return Ok(Json(log).into_response());
        }
        "registration" => {
            if body != json!({}) {
                return Err(invalid());
            }
            let info = db
                .with_store(|s| Ok(s.setup_info()))
                .await
                .map_err(|_| unavailable())?;
            return crate::setup::qr(info, true).map_err(|_| unavailable());
        }
        "list" => {
            if body != json!({}) {
                return Err(invalid());
            }
            let (_, people) = people(&hub, owner).await.map_err(|_| unavailable())?;
            let mut result = if owner {
                db.with_store(move |_| hub.admin("list", body, &[]))
                    .await
                    .map_err(|_| unavailable())?
            } else {
                json!({})
            };
            result["people"] = people.into();
            result["role"] = if owner { "owner" } else { "admin" }.into();
            result["actorId"] = json!(actor);
            result["version"] = env!("CARGO_PKG_VERSION").into();
            result["expiresIn"] = remaining.into();
            return Ok(Json(result).into_response());
        }
        "updates" => {
            let status = crate::device::updates::request(
                &db,
                body,
                crate::device::updates::Caller::Web(auth),
            )
            .await
            .map_err(|(code, message)| (code, Json(json!({"error":message}))))?;
            return Ok(Json(status).into_response());
        }
        "bot-access" | "set-bot-access" => {
            let Value::Object(mut fields) = body else {
                return Err(invalid());
            };
            let id: EndpointId = serde_json::from_value(fields.remove("id").ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
            let edit = action == "set-bot-access";
            let next: Option<Access> = if edit {
                Some(serde_json::from_value(Value::Object(fields)).map_err(|_| invalid())?)
            } else {
                if !fields.is_empty() {
                    return Err(invalid());
                }
                None
            };
            let registry = hub.clone();
            let policy = db
                .with_store(move |s| {
                    s.require_hosted_bot(id)?;
                    if let Some(next) = next {
                        for g in &next.groups {
                            s.owner(g)?;
                        }
                        registry.set_access(id, next)
                    } else {
                        registry.access(id)
                    }
                })
                .await
                .map_err(group_error)?;
            if edit {
                hub.refresh().await.map_err(|_| unavailable())?;
            }
            return Ok(Json(policy).into_response());
        }
        "groups" => {
            let Groups { id } = serde_json::from_value(body).map_err(|_| invalid())?;
            let mut result = db
                .with_store(move |s| s.bot_groups(id))
                .await
                .map_err(group_error)?;
            result["expiresIn"] = remaining.into();
            return Ok(Json(result).into_response());
        }
        "create-group" => {
            let Create {
                id,
                name,
                request_id,
            } = serde_json::from_value(body).map_err(|_| invalid())?;
            let group = db
                .run(move |s| s.create_bot_group(id, &name, request_id))
                .await
                .map_err(group_error)?;
            return Ok(Json(json!({"group":group})).into_response());
        }
        "add-group-bot" => {
            let Add {
                id,
                group,
                request_id,
            } = serde_json::from_value(body).map_err(|_| invalid())?;
            db.admin_add_group_bot(id, group, request_id)
                .await
                .map_err(group_error)?;
            return Ok(Json(json!({"ok":true})).into_response());
        }
        "group-posting" => {
            let edit = serde_json::from_value(body).map_err(|_| invalid())?;
            let result = db
                .change_group_posting(None, edit)
                .await
                .map_err(group_error)?;
            return Ok(Json(result).into_response());
        }
        "cancel-group-contact" => {
            let Cancellation {
                id,
                group,
                request_id,
            } = serde_json::from_value(body).map_err(|_| invalid())?;
            db.run(move |s| s.cancel_bot_invitation(id, &group, request_id))
                .await
                .map_err(group_error)?;
            return Ok(Json(json!({"ok":true})).into_response());
        }
        "queue-group-contact" => {
            let invite: Invitation = serde_json::from_value(body).map_err(|_| invalid())?;
            let pending = db
                .run(move |s| {
                    s.queue_bot_invitation(
                        &invite.group,
                        invite.id,
                        invite.grant,
                        &invite.destination_id,
                        invite.contact_id,
                    )
                })
                .await
                .map_err(group_error)?;
            return Ok(Json(pending).into_response());
        }
        "invite-group-contact" => {
            // Bootstrap one existing contact in a new owner + bot group.
            // Never expose the address book or accept a display-name match.
            let invite: Invitation = serde_json::from_value(body).map_err(|_| invalid())?;
            let (invite, capability) = db
                .with_store(move |s| {
                    invite.check(s)?;
                    let capability = s.bot_invitation_capability(&invite.group)?;
                    Ok((invite, capability))
                })
                .await
                .map_err(group_error)?;
            db.require_capability(vec![invite.contact_id], capability)
                .await
                .map_err(group_error)?;
            db.run(move |s| {
                invite.check(s)?;
                anyhow::ensure!(
                    capability == s.bot_invitation_capability(&invite.group)?,
                    Denied::GroupBotsUnavailable
                );
                s.add_group(&invite.group, &[invite.contact_id])
            })
            .await
            .map_err(group_error)?;
            return Ok(Json(json!({"ok":true})).into_response());
        }
        _ => {}
    }
    if matches!(
        action.as_str(),
        "link" | "replace-link" | "preview" | "import"
    ) {
        let result = profiles::admin(&hub, &action, body)
            .await
            .map_err(|_| invalid())?;
        return Ok(Json(result).into_response());
    }
    let read = action == "detail" || action == "status";
    let accounts = if action == "assign" {
        people(&hub, false).await.map_err(|_| unavailable())?.0
    } else {
        Default::default()
    };
    let worker = hub.clone();
    let mut result = tokio::task::spawn_blocking(move || worker.admin(&action, body, &accounts))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| invalid())?;
    if read {
        result["expiresIn"] = remaining.into();
    } else {
        hub.refresh().await.map_err(|_| unavailable())?;
    }
    Ok(Json(result).into_response())
}
