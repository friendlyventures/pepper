use anyhow::Result;
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{
        DefaultBodyLimit, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    handler::Handler,
    http::{HeaderMap, HeaderValue, Request, StatusCode, Uri, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use iroh::{EndpointId, endpoint::Connection};
use pepper_relays::device::{MEDIA_IDLE, MEDIA_LIMIT};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{net::SocketAddr, path::PathBuf, time::Duration};
use tokio::time::{Instant, timeout, timeout_at};
use uuid::Uuid;

#[path = "node_updates.rs"]
pub(crate) mod updates;

use crate::store::{
    Denied, MessageRef, Page, SessionFinish, Shared, group_device, images, valid_display_name,
};

struct Failure(StatusCode, std::borrow::Cow<'static, str>);

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        use Denied::*;
        let Some(reason) = error.downcast_ref::<Denied>() else {
            eprintln!("Node database operation failed");
            return Self(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Node storage unavailable".into(),
            );
        };
        let status = match reason {
            Auth | Invite | Passkey => StatusCode::UNAUTHORIZED,
            Closed => StatusCode::GONE,
            MediaUpdating | GroupBotUnreachable => StatusCode::SERVICE_UNAVAILABLE,
            NoImage | BotPostMissing => StatusCode::NOT_FOUND,
            StaleForward | GroupBotStale => StatusCode::PRECONDITION_FAILED,
            UploadRequired | GroupBotApproval => StatusCode::PRECONDITION_REQUIRED,
            BotTextOnly
            | ReactionLimit
            | GroupBotIncompatible
            | BotAppOnly
            | AttachmentsUnavailable
            | PngPhotosUnavailable
            | ExtendedMediaUnavailable => StatusCode::UNPROCESSABLE_ENTITY,
            GroupBotAuthority | Unknown | Owner | NodeOwner | BotOwner | Password => {
                StatusCode::FORBIDDEN
            }
            Body | Contact | Name | Invalid => StatusCode::BAD_REQUEST,
            BotUnavailable
            | BotEditUnsupported
            | GroupBotsUnavailable
            | GroupBotConflict
            | CaptionReactionsUnavailable
            | ForwardsUnavailable
            | Conflict
            | CallUnavailable
            | StaleBotProfile
            | StaleEdit
            | NameTaken
            | Registered => StatusCode::CONFLICT,
            Full | ContactLimit | Capacity => StatusCode::TOO_MANY_REQUESTS,
        };
        // Domain errors contain only static messages, no user data.
        Self(status, reason.to_string().into())
    }
}

fn bearer(headers: &HeaderMap) -> Result<String, Failure> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::to_owned)
        .ok_or(Failure(
            StatusCode::UNAUTHORIZED,
            "Device token required".into(),
        ))
}

const ACCOUNT_ROUTES: &[&str] = &[
    "/v1/node/updates",
    "/v1/bots/block",
    "/v1/bots/group",
    "/v1/bots/group-posting",
    "/v1/bots/profile",
    "/v1/bots/ui",
    "/v1/logout",
    "/v1/link/start",
    "/v1/link/finish",
    "/v1/link/redeem",
    "/v1/push",
    "/v1/account/delete/start",
    "/v1/account/delete/finish",
    "/v1/activity",
    "/v1/presence",
    "/v1/mutes",
    "/v1/pins",
    "/v1/pin-layout",
    "/v1/drafts",
    "/v1/calls",
    "/v1/profile",
    "/v1/photo",
    "/v1/image",
    "/v1/file-preview",
    "/v1/forward",
    "/v1/forwarding",
    "/v1/news",
    "/v1/media-quality",
    "/v1/messages/transcript-sharing",
    "/v1/messages/transcript",
    "/v1/messages/edit",
    "/v1/messages/delete",
    "/v1/guests/invite",
    "/v1/guests/cancel",
    "/v1/guests/start",
    "/v1/guests/finish",
    "/v1/recover/start",
    "/v1/recover/finish",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signup {
    password: Option<String>,
    code: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LinkStart {
    verifier: String,
    platform: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LinkRedeem {
    grant: String,
    secret: String,
}

fn account_body<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, Failure> {
    serde_json::from_value(value)
        .map_err(|_| Failure(StatusCode::BAD_REQUEST, "Invalid account request".into()))
}

// Mark the response after authorization so the device envelope can expose
// a transfer length without parsing the group's action or payload again.
#[derive(Clone)]
struct MediaDownload;

fn media_response(value: Value) -> Response {
    (axum::Extension(MediaDownload), Json(value)).into_response()
}

async fn account_request(
    State(db): State<Shared>,
    uri: Uri,
    headers: HeaderMap,
    request: Result<Json<Value>, JsonRejection>,
) -> Result<Response, Failure> {
    let Json(body) =
        request.map_err(|_| Failure(StatusCode::BAD_REQUEST, "Invalid account request".into()))?;
    let result = match uri.path() {
        "/v1/node/updates" => {
            let token = bearer(&headers)?;
            updates::request(&db, body, updates::Caller::Device(token))
                .await
                .map_err(|(code, message)| Failure(code, message.into()))?
        }
        "/v1/push" => {
            use crate::store::push::Reply;
            let token = bearer(&headers)?;
            let action = account_body(body)?;
            match db.run(move |s| s.push(&token, action)).await? {
                Reply::BotTarget(target) => {
                    json!({"ok":true,"target":target.map(|(peer,id)| json!({"peer":peer,"id":id}))})
                }
                Reply::Ticket(ticket) => ticket.fetch().await.map_err(|_| {
                    Failure(
                        StatusCode::BAD_GATEWAY,
                        "Push registration unavailable".into(),
                    )
                })?,
                Reply::Updated(Some(inbox)) => json!({"ok":true,"inbox":inbox}),
                Reply::Updated(None) => json!({"ok": true}),
            }
        }
        "/v1/bots/ui" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.bot_ui_request(&token, request)).await?
        }
        "/v1/bots/block" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Block {
                id: EndpointId,
                blocked: bool,
            }
            let token = bearer(&headers)?;
            let Block { id, blocked } = account_body(body)?;
            let revision = db
                .run(move |s| {
                    s.authorize(&token)?;
                    s.block_bot(id, blocked)?;
                    s.bot_access_revision(id)
                })
                .await?;
            json!({"ok":true,"accessRevision":revision})
        }
        "/v1/bots/profile" => {
            let token = bearer(&headers)?;
            let edit = account_body(body)?;
            let (hub, version) = db
                .run(move |s| {
                    s.authorize(&token)?;
                    let hub = s.owned_bot_registry()?.cloned().ok_or(Denied::BotOwner)?;
                    let version = hub.edit_profile(s.account.id, edit)?;
                    Ok((hub, version))
                })
                .await?;
            // The edit has committed. The profile watcher retries unavailable
            // archives, so never ask a device to repeat a successful write.
            if hub.refresh().await.is_err() {
                eprintln!("Bot profile sync pending, will retry");
            }
            json!({"ok":true,"profileVersion":version})
        }
        "/v1/bots/group-posting" => {
            db.change_group_posting(Some(bearer(&headers)?), account_body(body)?)
                .await?
        }
        "/v1/bots/group" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Add {
                id: EndpointId,
                group: String,
                request_id: Uuid,
                access_revision: String,
            }
            let token = bearer(&headers)?;
            let Add {
                id,
                group,
                request_id,
                access_revision,
            } = account_body(body)?;
            db.add_group_bot(token, id, group, request_id, access_revision)
                .await?
        }
        "/v1/logout" => {
            let token = bearer(&headers)?;
            db.run(move |s| s.logout(&token)).await?;
            json!({"ok":true})
        }
        "/v1/link/start" => {
            let token = bearer(&headers)?;
            let input: LinkStart = account_body(body)?;
            db.run(move |s| s.start_link(&token, &input.verifier, &input.platform))
                .await?
        }
        "/v1/link/finish" => {
            let token = bearer(&headers)?;
            let proof = account_body(body)?;
            db.run(move |s| s.finish_link(&token, proof)).await?
        }
        "/v1/link/redeem" => {
            let input: LinkRedeem = account_body(body)?;
            db.run(move |s| s.redeem_link(&input.grant, &input.secret))
                .await?
        }
        "/v1/account/delete/start" => {
            let token = bearer(&headers)?;
            db.run(move |s| s.start_deletion(&token)).await?
        }
        "/v1/account/delete/finish" => {
            db.delete_account(bearer(&headers)?, account_body(body)?)
                .await?;
            json!({"deleted":true})
        }
        "/v1/messages/delete" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| {
                s.authorize(&token)?;
                s.delete_message(request)
            })
            .await?;
            json!({"ok":true})
        }
        "/v1/forward" => {
            db.forward(bearer(&headers)?, account_body(body)?).await?;
            json!({"ok":true})
        }
        "/v1/news" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_news(&token, request)).await?;
            json!({"ok":true})
        }
        "/v1/pin-layout" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_pin_layout(&token, request))
                .await?;
            json!({"ok":true})
        }
        "/v1/forwarding" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_forwarding(&token, request))
                .await?;
            json!({"ok":true})
        }
        "/v1/media-quality" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_media_quality(&token, request))
                .await?;
            json!({"ok":true})
        }
        "/v1/messages/transcript-sharing" => {
            let token = bearer(&headers)?;
            let change = account_body(body)?;
            let state = db
                .run(move |s| {
                    s.authorize(&token)?;
                    s.set_transcript_sharing(change)
                })
                .await?;
            json!(state)
        }
        "/v1/messages/transcript" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            let transcript = db
                .run(move |s| {
                    s.authorize(&token)?;
                    s.publish_transcript(request)
                })
                .await?;
            json!({"voiceTranscript":transcript})
        }
        "/v1/messages/edit" => {
            let token = bearer(&headers)?;
            let edit: crate::store::EditRequest = account_body(body)?;
            let message = db
                .run(move |s| {
                    s.authorize(&token)?;
                    s.edit_message(edit)
                })
                .await?;
            json!({"message":message})
        }
        "/v1/image" => {
            let token = bearer(&headers)?;
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct ReadImage {
                sender: EndpointId,
                id: Uuid,
                #[serde(default)]
                paired: bool,
            }
            let ReadImage { sender, id, paired } = account_body(body)?;
            let jpeg = db
                .with_store(move |s| {
                    s.authorize(&token)?;
                    s.device_image(None, MessageRef { sender, id }, paired)
                })
                .await?;
            return Ok(media_response(json!({"jpeg":jpeg})));
        }
        "/v1/file-preview" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct ReadFile {
                sender: EndpointId,
                id: Uuid,
                group: Option<String>,
                #[serde(default)]
                voice: bool,
            }
            let token = bearer(&headers)?;
            let ReadFile {
                sender,
                id,
                group,
                voice,
            } = account_body(body)?;
            let target = MessageRef { sender, id };
            if voice {
                let waveform = db
                    .with_store(move |s| {
                        s.authorize(&token)?;
                        s.voice_waveform(group.as_deref(), target)
                    })
                    .await?;
                json!({"waveform":waveform})
            } else {
                db.file_preview(token, group, target).await?
            }
        }
        "/v1/calls" => db.calls(bearer(&headers)?, account_body(body)?).await?,
        "/v1/drafts" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.sync_drafts(&token, request)).await?
        }
        "/v1/mutes" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_mutes(&token, request)).await?;
            json!({"ok":true})
        }
        "/v1/pins" => {
            let token = bearer(&headers)?;
            let request = account_body(body)?;
            db.run(move |s| s.update_pins(&token, request)).await?;
            json!({"ok":true})
        }
        "/v1/presence" => {
            let token = bearer(&headers)?;
            let active = body["active"]
                .as_bool()
                .ok_or(Denied::Invalid)
                .map_err(anyhow::Error::from)?;
            db.with_store(move |s| s.device_presence(&token, active))
                .await?;
            json!({"ok":true})
        }
        "/v1/profile" if body.get("name").is_some() => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Rename {
                name: String,
            }
            let token = bearer(&headers)?;
            let Rename { name } = account_body(body)?;
            let name = name.trim().to_owned();
            if !valid_display_name(&name) {
                return Err(anyhow::Error::from(Denied::Name).into());
            }
            db.rename_account(token, name.clone()).await?;
            json!({"ok":true, "name":name})
        }
        "/v1/activity" | "/v1/profile" | "/v1/photo" => {
            let token = bearer(&headers)?;
            db.run(move |s| s.authorized_activity(&token, uri.path(), body))
                .await?
        }
        "/v1/guests/invite" => {
            let token = bearer(&headers)?;
            db.run(move |s| {
                s.authorize(&token)?;
                s.guest_invite()
            })
            .await?
        }
        "/v1/guests/cancel" => {
            let token = bearer(&headers)?;
            let code = body["code"]
                .as_str()
                .ok_or(Failure(StatusCode::BAD_REQUEST, "Missing code".into()))?
                .to_owned();
            db.run(move |s| {
                s.authorize(&token)?;
                anyhow::ensure!(s.people.is_some(), Denied::Owner);
                s.cancel_guest(&code)
            })
            .await?;
            json!({"ok":true})
        }
        "/v1/guests/start" => {
            let Signup {
                code,
                name,
                password,
            } = account_body(body)?;
            let name = name.trim().to_owned();
            if !valid_display_name(&name) {
                return Err(anyhow::Error::from(Denied::Name).into());
            }
            let check = code.clone();
            let people = db
                .run(move |s| {
                    s.check_registration(&check, password)?;
                    s.people.clone().ok_or_else(|| Denied::Invite.into())
                })
                .await?;
            people.available(name.clone()).await?;
            db.run(move |s| s.start_guest(code, name)).await?
        }
        "/v1/guests/finish" => {
            let proof: SessionFinish = account_body(body)?;
            let (people, account) = db
                .run(move |s| {
                    Ok((
                        s.people.clone().ok_or(Denied::Invite)?,
                        s.verify_guest(proof)?,
                    ))
                })
                .await?;
            let (person, token) = people.join(account).await?;
            json!({"account":person,"token":token})
        }
        "/v1/recover/start" => db.run(|s| s.start_recovery()).await?,
        "/v1/recover/finish" => {
            let proof = account_body(body)?;
            let (node, people, login) = db
                .run(move |s| {
                    Ok((
                        s.account.id,
                        s.people.clone().ok_or(Denied::Passkey)?,
                        s.identify(proof)?,
                    ))
                })
                .await?;
            // A user handle merely locates the verification key. Only a valid
            // assertion can mint a new device token for that account.
            let target = if login.id == node {
                db
            } else {
                people
                    .lookup(login.id)
                    .await?
                    .ok_or_else(|| anyhow::Error::from(Denied::Passkey))?
            };
            target.run(move |s| s.recover(login)).await?
        }
        _ => {
            return Err(Failure(
                StatusCode::NOT_FOUND,
                "Unknown account action".into(),
            ));
        }
    };
    Ok(Json(result).into_response())
}

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
enum Submission {
    Transfer {
        large_file: images::Transfer,
    },
    Message {
        voice_transcript_revision: Option<i64>,
        submission_id: Uuid,
        peer: EndpointId,
        body: String,
        #[serde(default)]
        mentions: Vec<crate::store::Mention>,
        reply_to: Option<MessageRef>,
        image: Option<images::Upload>,
        access_revision: Option<String>,
    },
}

async fn groups(
    State(db): State<Shared>,
    headers: HeaderMap,
    bytes: axum::body::Bytes,
) -> Result<Response, Failure> {
    let token = bearer(&headers)?;
    let invalid = || Failure(StatusCode::BAD_REQUEST, "Invalid group request".into());
    // A tagged action can buffer arbitrary JSON before type checking it.
    // Only the base64 string gets a larger allowance, even over direct HTTP.
    if bytes.len() > MAX_REQUEST {
        #[derive(Deserialize)]
        struct Media<'a> {
            jpeg: &'a str,
        }
        #[derive(Deserialize)]
        struct Send<'a> {
            action: &'a str,
            #[serde(borrow)]
            image: Media<'a>,
        }
        let request: Send = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if request.action != "send" || bytes.len() - request.image.jpeg.len() > MAX_REQUEST {
            return Err(invalid());
        }
    }
    let action: group_device::Action = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    let download = matches!(action, group_device::Action::Image { .. });
    let result = db.group_action(token, action).await?;
    if download {
        return Ok(media_response(result));
    }
    Ok(Json(result).into_response())
}

async fn submit(
    State(db): State<Shared>,
    uri: Uri,
    headers: HeaderMap,
    request: Result<Json<Submission>, JsonRejection>,
) -> Result<Response, Failure> {
    let token = bearer(&headers)?;
    let invalid = || {
        Failure(
            StatusCode::BAD_REQUEST,
            "Invalid message or attachment".into(),
        )
    };
    let Json(request) = request.map_err(|_| invalid())?;
    let (submission_id, peer, mut content, access_revision) = match request {
        Submission::Transfer { large_file } => {
            if uri.path() != IMAGE_SUBMIT {
                return Err(invalid());
            }
            if let images::Transfer::Probe {
                peer,
                group,
                motion,
                hdr,
                large_video,
            } = large_file
            {
                db.probe_extended_media(token, peer, group, motion || hdr, large_video)
                    .await?;
                let mut result = json!({"supported":true});
                if large_video {
                    result["largeVideo"] = json!(true);
                }
                if motion {
                    result["motion"] = json!(true);
                }
                if hdr {
                    result["hdr"] = json!(true);
                }
                return Ok(Json(result).into_response());
            }
            let download = matches!(large_file, images::Transfer::Get { .. });
            // Upload staging is private. A chunk must not wake every paired
            // client or cause a sync before the actual message is committed.
            let response = db
                .with_store(move |store| {
                    store.authorize(&token)?;
                    store.transfer_file(large_file)
                })
                .await?;
            return Ok(if download {
                media_response(response)
            } else {
                Json(response).into_response()
            });
        }
        Submission::Message {
            voice_transcript_revision,
            submission_id,
            peer,
            body,
            reply_to,
            image,
            mentions,
            access_revision,
        } => (
            submission_id,
            peer,
            crate::store::Outgoing {
                voice_transcript_revision,
                body,
                reply_to,
                image,
                mentions,
            },
            access_revision,
        ),
    };
    if uri.path() == IMAGE_SUBMIT && content.image.is_none() {
        return Err(Failure(
            StatusCode::BAD_REQUEST,
            "Missing attachment".into(),
        ));
    }
    if let Some(upload) = content.image.take() {
        upload.check_submission(submission_id)?;
        content.image = Some(if upload.needs_media_check() {
            db.check_attachment(token.clone(), peer, submission_id, upload)
                .await?
        } else {
            upload
        });
    }
    let message = db
        .run(move |store| {
            store.authorize(&token)?;
            store.submit_direct(peer, submission_id, content, access_revision.as_deref())
        })
        .await?;
    Ok(Json(json!({"message":message})).into_response())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ContactAction {
    Invite,
    InviteProtected,
    ListInvites,
    RevokeInvite {
        id: String,
    },
    RequestProtected {
        peer: EndpointId,
        name: String,
        code: String,
        pin: String,
    },
    RequestGroup {
        peer: EndpointId,
        group: String,
    },
    Request {
        peer: EndpointId,
        name: String,
        code: String,
    },
    Approve {
        peer: EndpointId,
    },
    Decline {
        peer: EndpointId,
    },
}

async fn contacts(
    State(db): State<Shared>,
    headers: HeaderMap,
    request: Result<Json<ContactAction>, JsonRejection>,
) -> Result<Json<Value>, Failure> {
    let token = bearer(&headers)?;
    let Json(action) =
        request.map_err(|_| Failure(StatusCode::BAD_REQUEST, "Invalid contact action".into()))?;
    let result = db
        .run(move |store| {
            store.authorize(&token)?;
            match action {
                ContactAction::Invite => return Ok(serde_json::to_value(store.contact_invite()?)?),
                ContactAction::InviteProtected => {
                    return Ok(serde_json::to_value(store.protected_contact_invite()?)?);
                }
                ContactAction::ListInvites => {
                    return Ok(json!({"invitations":store.contact_invites()?}));
                }
                ContactAction::RevokeInvite { id } => store.revoke_contact_invite(&id)?,
                ContactAction::RequestGroup { peer, group } => {
                    store.request_group_contact(peer, &group)?
                }
                ContactAction::RequestProtected {
                    peer,
                    code,
                    name,
                    pin,
                } => store.request_protected_contact(peer, &code, &name, &pin)?,
                ContactAction::Request { peer, code, name } => {
                    store.request_contact(peer, &code, &name)?
                }
                ContactAction::Approve { peer } => store.respond_contact(peer, true)?,
                ContactAction::Decline { peer } => store.respond_contact(peer, false)?,
            }
            Ok(json!({"ok": true}))
        })
        .await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cursor {
    #[serde(default)]
    after: i64,
    unread_revision: Option<i64>,
}

#[derive(serde::Serialize)]
struct SyncResponse {
    #[serde(flatten)]
    page: Page,
    #[serde(rename = "canSendLargeFiles")]
    large_files: bool,
    #[serde(rename = "canPreviewFiles")]
    file_previews: bool,
    #[serde(rename = "canSendExtendedMedia")]
    extended_media: bool,
    #[serde(rename = "canSendLargeVideo")]
    large_video: bool,
    #[serde(rename = "canSendMotionPhotos")]
    motion_photos: bool,
    #[serde(rename = "canSendHdrVideo")]
    hdr_video: bool,
}

async fn sync(
    State(db): State<Shared>,
    headers: HeaderMap,
    query: Result<Query<Cursor>, QueryRejection>,
) -> Result<Json<SyncResponse>, Failure> {
    let token = bearer(&headers)?;
    let invalid = Failure(StatusCode::BAD_REQUEST, "Invalid sync cursor".into());
    let Ok(Query(cursor)) = query else {
        return Err(invalid);
    };
    if cursor.after < 0
        || cursor
            .unread_revision
            .is_some_and(|n| !(0..=9_007_199_254_740_991).contains(&n))
    {
        return Err(invalid);
    }
    let page = db
        .sync_device(token, cursor.after, cursor.unread_revision)
        .await?;
    let writes = updates::MediaWrites::current();
    Ok(Json(SyncResponse {
        page,
        large_files: true,
        file_previews: true,
        extended_media: writes >= updates::MediaWrites::Extended,
        large_video: writes >= updates::MediaWrites::LargeVideo,
        motion_photos: writes >= updates::MediaWrites::Paired,
        hdr_video: writes >= updates::MediaWrites::Paired,
    }))
}

pub const PROTOCOL: &[u8] = b"pepper/device/1";
pub const WAKE_PROTOCOL: &[u8] = b"pepper/wake/1";
const MAX_REQUEST: usize = 32 * 1024;
// A distinct route keeps older nodes from silently discarding a photo and
// delivering only its caption. Ordinary device requests retain their old cap.
const IMAGE_SUBMIT: &str = "/v1/messages/image";
const GROUPS: &str = "/v1/groups";
const MAX_UPLOAD: usize = MAX_REQUEST + images::MAX_BASE64;
// The same response envelope carries sync pages and individual attachments.
const MAX_REPLY: usize = images::MAX_MEDIA_REPLY;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame<'a> {
    path: String,
    token: Option<String>,
    // Borrow the raw JSON so a full clip doesn't get deserialized and
    // serialized again before the authenticated route can validate it.
    #[serde(borrow)]
    body: Option<&'a serde_json::value::RawValue>,
}

fn sync_route(route: &str) -> bool {
    let Some(query) = route.strip_prefix("/v1/sync?after=") else {
        return false;
    };
    let digits = |s: &str| (1..=19).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    match query.split_once("&unreadRevision=") {
        Some((after, revision)) => digits(after) && digits(revision),
        None => digits(query),
    }
}

// Invoke only the device handlers in-process. A remote device can never select
// a proxy target or access static files, health checks or administrative tools.
async fn dispatch(db: Shared, frame: Frame<'_>) -> Result<Response> {
    let Frame { path, token, body } = frame;
    // Intentionally absent from the HTTP account router and watch protocol.
    if path == "/v1/calls/ring" {
        let Some(value) = body else {
            return Ok(StatusCode::BAD_REQUEST.into_response());
        };
        let Ok(command) = serde_json::from_str(value.get()) else {
            return Ok(StatusCode::BAD_REQUEST.into_response());
        };
        return Ok(
            match db.call_ring(token.unwrap_or_default(), command).await {
                Ok(page) => Json(page).into_response(),
                Err(err) => Failure::from(err).into_response(),
            },
        );
    }
    let mut request = Request::builder().uri(&path);
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = match (path.as_str(), body) {
        (route, Some(value))
            if value.get().starts_with('{')
                && (ACCOUNT_ROUTES.contains(&route)
                    || matches!(
                        route,
                        "/v1/messages" | IMAGE_SUBMIT | "/v1/contacts" | GROUPS
                    )) =>
        {
            let req = request
                .method("POST")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(value.get().to_owned()))?;
            if ACCOUNT_ROUTES.contains(&route) {
                Handler::call(account_request, req, db).await
            } else if route == "/v1/contacts" {
                Handler::call(contacts, req, db).await
            } else if route == GROUPS {
                groups
                    .layer(DefaultBodyLimit::max(MAX_UPLOAD))
                    .call(req, db)
                    .await
            } else {
                submit
                    .layer(DefaultBodyLimit::max(MAX_UPLOAD))
                    .call(req, db)
                    .await
            }
        }
        (route, None) if sync_route(route) => {
            Handler::call(sync, request.body(Body::empty())?, db).await
        }
        _ => anyhow::bail!("invalid device route"),
    };
    Ok(response)
}

async fn reply(db: Shared, bytes: &[u8]) -> Result<Vec<u8>> {
    let frame = serde_json::from_slice::<Frame>(bytes);
    let response = match frame {
        Ok(frame)
            if bytes.len() <= MAX_REQUEST || frame.path == IMAGE_SUBMIT || frame.path == GROUPS =>
        {
            dispatch(db, frame).await.ok()
        }
        _ => None,
    };
    let Some(response) = response else {
        return Ok(br#"{"status":400,"body":{"error":"Invalid device request"}}"#.to_vec());
    };
    let status = response.status().as_u16();
    let download = status == 200 && response.extensions().get::<MediaDownload>().is_some();
    let body = to_bytes(response.into_body(), MAX_REPLY).await?;
    #[derive(serde::Serialize)]
    struct Reply<'a> {
        // Keep first so clients know the encoded size before reading the
        // attachment. Older clients only consume status and body.
        #[serde(rename = "bodyBytes", skip_serializing_if = "Option::is_none")]
        body_bytes: Option<usize>,
        status: u16,
        body: &'a serde_json::value::RawValue,
    }
    Ok(serde_json::to_vec(&Reply {
        body_bytes: download.then_some(body.len()),
        status,
        body: serde_json::from_slice(&body)?,
    })?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wait {
    token: String,
    revision: u64,
}

async fn wait(db: &Shared, request: Wait) -> Result<()> {
    let Wait { token, revision } = request;
    let credential = token.clone();
    let mut updates = db.run(move |s| s.subscribe(&credential)).await?;
    // Subscribe before comparing so a commit between sync and wait cannot
    // be missed. Neither the database lock nor a read transaction is held.
    if *updates.borrow_and_update() == revision {
        let _ = timeout(Duration::from_secs(7), updates.changed()).await;
    }
    // A device may have been revoked while this request slept.
    db.run(move |s| s.authorize(&token)).await
}

// A device authenticates only after FIN. A trickle of unauthenticated bytes
// must not reserve one of the node's 16 device slots for the full clip limit.
// Earn more time at 128 kbit/s, while still enforcing a separate idle cutoff.
fn transfer_budget(bytes: usize) -> Duration {
    MEDIA_LIMIT.min(MEDIA_IDLE + Duration::from_millis(bytes as u64 / 16))
}

fn next_read_deadline(started: Instant, last_progress: Instant, bytes: usize) -> Instant {
    (started + transfer_budget(bytes)).min(last_progress + MEDIA_IDLE)
}

#[test]
fn a_slow_progressing_clip_can_finish_but_a_stall_or_trickle_is_bounded() {
    let start = Instant::now();
    let mut deadline = next_read_deadline(start, start, 0);
    // Deliver a base64-encoded 4 MiB clip at 128 kbps, in 64 KiB bursts.
    let mut bytes = 0;
    while bytes < MAX_UPLOAD {
        bytes = (bytes + 65536).min(MAX_UPLOAD);
        let progress = start + Duration::from_millis((bytes as u64).div_ceil(16));
        assert!(progress < deadline);
        deadline = next_read_deadline(start, progress, bytes);
        assert!(deadline <= progress + MEDIA_IDLE);
        assert!(deadline <= start + MEDIA_LIMIT);
    }
    assert!(deadline > start + Duration::from_secs(350));
    assert!(
        next_read_deadline(start, start + Duration::from_secs(44), 1)
            < start + Duration::from_secs(46)
    );
    let fast = start + Duration::from_secs(1);
    assert_eq!(
        next_read_deadline(start, fast, MAX_UPLOAD),
        fast + MEDIA_IDLE
    );
}

async fn read_device_frame(recv: &mut iroh::endpoint::RecvStream) -> Result<Vec<u8>> {
    let started = Instant::now();
    let mut frame = Vec::new();
    loop {
        let until = next_read_deadline(started, Instant::now(), frame.len());
        let Some(bytes) = timeout_at(until, recv.read_chunk(64 * 1024)).await?? else {
            return Ok(frame);
        };
        anyhow::ensure!(
            frame.len() + bytes.len() <= MAX_UPLOAD,
            "oversized device request"
        );
        frame.extend_from_slice(&bytes);
    }
}

pub async fn serve_iroh(db: Shared, connection: Connection) -> Result<()> {
    let watching = connection.alpn() == WAKE_PROTOCOL;
    let mut first_reply = crate::federation::path_summary::start(&connection);
    // One request at a time per connection. Authenticate every stream, even
    // on a connection that predates revocation of the device.
    loop {
        let (mut send, mut recv) =
            timeout(Duration::from_secs(30), connection.accept_bi()).await??;
        timeout(
            if watching {
                Duration::from_secs(10)
            } else {
                MEDIA_LIMIT
            },
            async {
                if watching {
                    let bytes = recv.read_to_end(512).await?;
                    wait(&db, serde_json::from_slice(&bytes)?).await?;
                    // No message or account data travels on this connection.
                    send.write_all(b"ok").await?;
                    send.finish()?;
                    send.stopped().await?;
                } else {
                    let bytes = read_device_frame(&mut recv).await?;
                    let _inflight = crate::runtime::admit()?;
                    let response = timeout(MEDIA_IDLE, reply(db.clone(), &bytes)).await??;
                    if let Some(ready) = first_reply.take() {
                        let _ = ready.send(());
                    }
                    crate::federation::log_path(&connection);
                    // QUIC can buffer the entire reply before the first ACK.
                    // Bound the final drain by the actual response size as well.
                    timeout(transfer_budget(response.len()), async {
                        for part in response.chunks(64 * 1024) {
                            timeout(MEDIA_IDLE, send.write_all(part)).await??;
                        }
                        send.finish()?;
                        send.stopped().await?;
                        Ok::<(), anyhow::Error>(())
                    })
                    .await??;
                }
                Ok::<(), anyhow::Error>(())
            },
        )
        .await??;
    }
}

pub(crate) async fn protect(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"));
    response
}

pub async fn prepare(
    db: Shared,
    bind: SocketAddr,
    web: Option<PathBuf>,
    proxy_socket: Option<PathBuf>,
) -> Result<impl Future<Output = Result<()>>> {
    updates::watch(&db);
    let mut app = Router::new()
        .route("/v1/contacts", post(contacts))
        .route("/v1/sync", get(sync))
        .route("/v1/messages", post(submit));
    for route in ACCOUNT_ROUTES {
        app = app.route(route, post(account_request));
    }
    if let Some(root) = web {
        for (url, path, content_type) in [
            ("/", "index.html", "text/html; charset=utf-8"),
            ("/index.html", "index.html", "text/html; charset=utf-8"),
            ("/app.js", "app.js", "text/javascript; charset=utf-8"),
            ("/mark.svg", "mark.svg", "image/svg+xml"),
            ("/wordmark.svg", "wordmark.svg", "image/svg+xml"),
            ("/style.css", "style.css", "text/css; charset=utf-8"),
        ] {
            let bytes = axum::body::Bytes::from(std::fs::read(root.join(path))?);
            app = app.route(
                url,
                get(move || async move { ([(header::CONTENT_TYPE, content_type)], bytes) }),
            );
        }
    }
    let app = app
        .fallback(async || Failure(StatusCode::NOT_FOUND, "Not found".into()))
        .layer(DefaultBodyLimit::max(MAX_REQUEST))
        .route(
            IMAGE_SUBMIT,
            post(submit).layer(DefaultBodyLimit::max(MAX_UPLOAD)),
        )
        .route(
            GROUPS,
            post(groups).layer(DefaultBodyLimit::max(MAX_UPLOAD)),
        )
        .layer(middleware::from_fn(crate::runtime::admit_http))
        .route(
            "/healthz",
            get(async |State(db): State<Shared>| {
                db.run(|store| store.health())
                    .await
                    .map(Json)
                    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
            }),
        )
        .layer(middleware::map_response(protect))
        .with_state(db);
    let listener = tokio::net::TcpListener::bind(bind).await?;
    let addr = listener.local_addr()?;
    Ok(async move {
        eprintln!("Device service listening at http://{addr}");
        tokio::select! {
            result = axum::serve(listener, app) => result?,
            result = crate::proxy::forward(proxy_socket, addr) => result?,
        }
        Ok(())
    })
}

#[cfg(test)]
mod account_tests {
    use super::*;
    use crate::{
        bots::Hub,
        store::{Store, activity::test_png},
    };

    async fn request(db: &Shared, token: &str, path: &str, body: Value) -> Result<Value> {
        let input = json!({"path":path,"token":token,"body":body});
        let bytes = reply(db.clone(), &serde_json::to_vec(&input)?).await?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    #[tokio::test]
    async fn contact_invitations_sync_across_devices_without_disclosing_secrets() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let alice = Store::open(&dir.path().join("a"), Some("Alice"))?;
        let phone = alice.test_device()?;
        let laptop = alice.test_device()?;
        let alice_id = alice.account.id;
        let mut changes = alice.subscribe(&laptop)?;
        let db = Shared::new(alice);
        let path = "/v1/contacts";
        let list = json!({"action":"listInvites"});
        assert_eq!(
            request(&db, "invalid", path, list.clone()).await?["status"],
            401
        );
        let invitation = request(&db, &phone, path, json!({"action":"inviteProtected"})).await?;
        assert_eq!(invitation["status"], 200);
        let body = &invitation["body"];
        let code = body["code"].as_str().unwrap();
        let pin = body["pin"].as_str().unwrap();
        assert!(pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit()));
        assert_ne!(body["id"], body["code"]);
        let details = json!({"id":body["id"],"expiresAt":body["expiresAt"],"protected":true});
        assert!(changes.has_changed()?);
        changes.borrow_and_update();
        let existing = request(&db, &laptop, path, list.clone()).await?;
        assert_eq!(existing["body"]["invitations"], json!([details]));
        assert!(!changes.has_changed()?);

        let bob = Store::open(&dir.path().join("b"), Some("Bob"))?;
        let bob_id = bob.account.id;
        let token = bob.test_device()?;
        let sender = Shared::new(bob);
        let mut invite = json!({"action":"requestProtected","name":"Alice","peer":alice_id,"code":code,"pin":"12345"});
        assert_eq!(
            request(&sender, &token, path, invite.clone()).await?["status"],
            400
        );
        invite["pin"] = json!(pin);
        assert_eq!(request(&sender, &token, path, invite).await?["status"], 200);
        let claim = sender
            .run(move |s| s.contact_request(alice_id))
            .await?
            .unwrap();
        db.with_store(move |s| s.claim_contact(bob_id, claim.proof, &claim.name, claim.lookup))
            .await?;
        assert!(changes.has_changed()?);
        changes.borrow_and_update();
        let claimed = request(&db, &phone, path, list.clone()).await?;
        assert_eq!(claimed["body"]["invitations"][0]["claimedBy"], "Bob");
        let revoke = json!({"action":"revokeInvite","id":body["id"]});
        assert_eq!(
            request(&db, &laptop, path, revoke.clone()).await?["status"],
            200
        );
        assert!(changes.has_changed()?);
        changes.borrow_and_update();
        assert_eq!(request(&db, &laptop, path, revoke).await?["status"], 200);
        assert!(!changes.has_changed()?);
        assert_eq!(
            request(&db, &phone, path, list).await?["body"]["invitations"],
            json!([])
        );
        assert_eq!(
            request(&db, &phone, path, json!({"action":"approve","peer":bob_id})).await?["status"],
            400
        );
        Ok(())
    }

    #[tokio::test]
    async fn png_direct_delivery_preserves_original_or_fallback_across_retries() -> Result<()> {
        use crate::federation;
        use iroh_relay::server::{RelayConfig, Server, ServerConfig};
        use pepper_relays::Relays;
        let root = tempfile::tempdir()?;
        let author = Store::open(&root.path().join("a"), Some("Author"))?;
        let peer = Store::open(&root.path().join("b"), Some("Peer"))?;
        let (a, b) = (author.account.id, peer.account.id);
        author.peer(b, "Peer")?;
        peer.peer(a, "Author")?;
        let phone = author.test_device()?;
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
        let server = Server::spawn(config).await?;
        let relays = Relays::configured(vec![
            format!("http://{}", server.http_addr().unwrap()).parse()?,
        ])
        .unwrap();
        let src = federation::bind(author.key.clone(), relays.clone(), false).await?;
        let dst = federation::bind(peer.key.clone(), relays.clone(), false).await?;
        let db = Shared::new(author).with_federation(src.clone(), relays);
        let reader = Shared::new(peer);
        let receiver = tokio::spawn(federation::listen(reader.clone(), dst.clone()));
        timeout(Duration::from_secs(30), async {
            tokio::join!(src.online(), dst.online());
            let png = test_png(48, 32)?;
            let mut send = json!({"submissionId":Uuid::new_v4(),"peer":b,"body":"",
                "image":{"width":48,"height":32,"jpeg":png}});
            let receipt = request(&db, &phone, IMAGE_SUBMIT, send.clone()).await?;
            assert_eq!(receipt["status"], 200);
            let wire = db.run(move |s| Ok(s.pending(b)?.unwrap())).await?;
            let bytes = reader
                .run(move |s| {
                    let id = s.receive(a, &wire)?;
                    s.message_image(MessageRef { sender: a, id })
                })
                .await?;
            assert_eq!(bytes, png);
            let first = serde_json::from_value(receipt["body"]["message"]["id"].clone())?;
            db.run(move |s| s.delivered(first)).await?;
            // A restored older peer must not strand a new event in the ordered queue.
            dst.set_alpns(vec![b"pepper/federation/1".to_vec()]);
            assert_eq!(
                request(&db, &phone, IMAGE_SUBMIT, send.clone()).await?["status"],
                200
            );
            send["submissionId"] = json!(Uuid::new_v4());
            let fallback = request(&db, &phone, IMAGE_SUBMIT, send.clone()).await?;
            assert_eq!(fallback["status"], 200);
            let id = serde_json::from_value(fallback["body"]["message"]["id"].clone())?;
            let jpeg = db
                .run(move |s| s.message_image(MessageRef { sender: a, id }))
                .await?;
            assert!(jpeg.starts_with("/9j/"));
            let wire = db.run(move |s| Ok(s.pending(b)?.unwrap())).await?;
            let received = reader
                .run(move |s| {
                    assert_eq!(s.receive(a, &wire)?, id);
                    s.message_image(MessageRef { sender: a, id })
                })
                .await?;
            assert_eq!(received, jpeg);
            // A lost response followed by an upgrade must keep the same bytes and ID.
            dst.set_alpns(vec![b"pepper/png-photos/1".to_vec()]);
            assert_eq!(
                request(&db, &phone, IMAGE_SUBMIT, send.clone()).await?,
                fallback
            );
            // The transmitted JPEG is not the original submission.
            send["image"]["jpeg"] = json!(jpeg);
            assert_ne!(
                request(&db, &phone, IMAGE_SUBMIT, send).await?["status"],
                200
            );
            assert_eq!(db.run(|s| Ok(s.sync(0)?.messages.len())).await?, 2);
            Ok::<_, anyhow::Error>(())
        })
        .await??;
        receiver.abort();
        src.close().await;
        dst.close().await;
        server.shutdown().await?;
        Ok(())
    }

    #[tokio::test]
    async fn node_updates_respect_roles_and_wake_other_devices() -> Result<()> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::UnixListener;
        const API: &str = "/v1/node/updates";
        const SYNC: &str = "/v1/sync?after=0";
        // Isolate launcher configuration from concurrently running tests.
        if std::env::var_os("CN_TEST_UPDATER").is_none() {
            let root = tempfile::tempdir_in("/tmp")?;
            let result = std::process::Command::new(std::env::current_exe()?)
                .arg("node_updates_respect_roles_and_wake_other_devices")
                .env("CN_TEST_UPDATER", "1")
                .env("PEPPER_UPDATE_SOCKET", root.path().join("control"))
                .env("PEPPER_UPDATE_STATUS", root.path().join("status"))
                .status()?;
            assert!(result.success());
            return Ok(());
        }
        let root = tempfile::tempdir()?;
        let claimed = |name: &str| -> Result<_> {
            let path = root.path().join(name);
            let store = Store::open(&path, Some(name))?;
            rusqlite::Connection::open(path.join("node.sqlite"))?
                .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
            Ok(store)
        };
        let owner = claimed("Owner")?;
        let guest = claimed("Guest")?;
        let hub = Hub::open(
            &root.path().join("Owner"),
            owner.account.id,
            "Owner",
            vec![],
        )?;
        let revoked = owner.test_device()?;
        owner.revoke(&owner.devices()?[0].0)?;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let mut wake = owner.subscribe(&laptop)?;
        let guest_phone = guest.test_device()?;
        let guest_laptop = guest.test_device()?;
        let mut guest_wake = guest.subscribe(&guest_laptop)?;
        let db = Shared::new(owner);
        let guest = Shared::new(guest);
        hub.attach(&db).await?;
        hub.attach(&guest).await?;
        let edit = json!({"action":"configure","automatic":true,"hour":2});
        assert_eq!(
            request(&db, &revoked, API, edit.clone()).await?["status"],
            401
        );
        assert_eq!(
            request(&guest, &guest_phone, API, edit.clone()).await?["status"],
            403
        );
        for bad in [
            json!({"action":"configure","automatic":true,"hour":24}),
            json!({"action":"check","url":"invalid"}),
            json!({"action":"install","requestId":Uuid::new_v4(),"version":"../v1"}),
        ] {
            assert_eq!(request(&db, &phone, API, bad).await?["status"], 400);
        }
        wake.borrow_and_update();
        let listener = UnixListener::bind(std::env::var("PEPPER_UPDATE_SOCKET")?)?;
        let status = json!({"current":"0.63.0","phase":"idle","automatic":true,"hour":2});
        let mock = async {
            let (mut stream, _) = timeout(Duration::from_secs(5), listener.accept()).await??;
            let mut line = String::new();
            BufReader::new(&mut stream).read_line(&mut line).await?;
            assert_eq!(serde_json::from_str::<Value>(&line)?, edit);
            std::fs::write(std::env::var("PEPPER_UPDATE_STATUS")?, status.to_string())?;
            stream.write_all(format!("{status}\n").as_bytes()).await?;
            Ok::<_, anyhow::Error>(())
        };
        let (reply, ()) = tokio::try_join!(request(&db, &phone, API, edit.clone()), mock)?;
        assert_eq!(reply["body"], status);
        assert!(wake.has_changed()?);
        assert_eq!(
            request(&db, &laptop, SYNC, Value::Null).await?["body"]["nodeUpdates"],
            status
        );
        assert!(
            request(&guest, &guest_phone, SYNC, Value::Null).await?["body"]
                .get("nodeUpdates")
                .is_none()
        );
        let code = crate::bots::issue_code(&root.path().join("Owner"))?;
        let origin = "https://node.example";
        let (key, _) = hub.login(&code, origin, "")?;
        let session = hub.authorize_admin(&key, origin, false)?;
        let apply = |grant| {
            let registry = hub.clone();
            let auth = session.clone();
            guest.with_store(move |s| registry.set_admin(&auth, s, grant))
        };
        guest_wake.borrow_and_update();
        apply(true).await?;
        assert!(guest_wake.has_changed()?);
        for token in [&guest_phone, &guest_laptop] {
            let page = request(&guest, token, SYNC, Value::Null).await?;
            assert_eq!(page["body"]["nodeRole"], "admin");
            assert_eq!(page["body"]["adminNodeUpdates"], status);
            assert!(page["body"].get("nodeUpdates").is_none());
        }
        assert_eq!(
            request(&guest, &guest_phone, API, edit).await?["status"],
            403
        );
        for command in [
            json!({"action":"check"}),
            json!({"action":"install","version":"0.64.0","requestId":Uuid::new_v4()}),
        ] {
            let mock = async {
                let (mut stream, _) = timeout(Duration::from_secs(5), listener.accept()).await??;
                let mut line = String::new();
                BufReader::new(&mut stream).read_line(&mut line).await?;
                assert_eq!(serde_json::from_str::<Value>(&line)?, command);
                stream.write_all(format!("{status}\n").as_bytes()).await?;
                Ok::<_, anyhow::Error>(())
            };
            let (reply, ()) =
                tokio::try_join!(request(&guest, &guest_phone, API, command.clone()), mock)?;
            assert_eq!(reply["body"], status);
        }
        let log = hub.access_log(&session)?;
        assert_eq!(log["entries"][0]["action"], "install");
        assert_eq!(log["entries"][1]["action"], "check");
        guest_wake.borrow_and_update();
        apply(false).await?;
        assert!(guest_wake.has_changed()?);
        let page = request(&guest, &guest_laptop, SYNC, Value::Null).await?;
        assert_eq!(page["body"]["nodeRole"], "member");
        assert!(page["body"].get("adminNodeUpdates").is_none());
        assert_eq!(
            request(&guest, &guest_phone, API, json!({"action":"check"})).await?["status"],
            403
        );
        Ok(())
    }

    #[tokio::test]
    async fn media_quality_syncs_independent_device_edits_without_messages() -> Result<()> {
        const EDIT: &str = "/v1/media-quality";
        const SYNC: &str = "/v1/sync?after=0";
        let root = tempfile::tempdir()?;
        let path = root.path().join("owner");
        let owner = Store::open(&path, Some("Owner"))?;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let mut wake = owner.subscribe(&laptop)?;
        let db = Shared::new(owner);
        let photo = json!({"photoQuality":{"value":"high","seq":3}});
        assert_eq!(
            request(&db, "invalid", EDIT, photo.clone()).await?["status"],
            401
        );
        for invalid in [
            json!({}),
            json!({"photoQuality":{"value":"high","seq":1},"videoQuality":{"value":"raw","seq":1}}),
            json!({"photoQuality":{"value":"high","seq":0}}),
            json!({"videoQuality":{"value":"high","seq":1i64 << 53}}),
        ] {
            assert_eq!(request(&db, &phone, EDIT, invalid).await?["status"], 400);
        }
        let first = request(&db, &phone, SYNC, Value::Null).await?;
        assert_eq!(
            first["body"]["mediaQuality"],
            json!({"photoQuality":"standard","videoQuality":"standard","photoQualityAck":0,"videoQualityAck":0})
        );
        assert_eq!(
            request(&db, &phone, EDIT, photo.clone()).await?["status"],
            200
        );
        assert!(wake.has_changed()?);
        let second = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(second["body"]["mediaQuality"]["photoQuality"], "high");
        assert_eq!(second["body"]["messages"], json!([]));
        assert_eq!(second["body"]["cursor"], first["body"]["cursor"]);

        let edit = json!({"photoQuality":{"value":"dataSaver","seq":1}});
        assert_eq!(request(&db, &laptop, EDIT, edit).await?["status"], 200);
        wake.borrow_and_update();
        assert_eq!(
            request(&db, &phone, EDIT, photo.clone()).await?["status"],
            200
        );
        assert!(!wake.has_changed()?);
        // Retry the stale photo choice alongside a fresh offline video change.
        let mut batch = photo;
        batch["videoQuality"] = json!({"value":"high","seq":1});
        assert_eq!(request(&db, &phone, EDIT, batch).await?["status"], 200);
        drop(db);
        let db = Shared::new(Store::open(&path, None)?);
        for (device, photo_ack, video_ack) in [(&phone, 3, 1), (&laptop, 1, 0)] {
            let page = request(&db, device, SYNC, Value::Null).await?;
            assert_eq!(
                page["body"]["mediaQuality"],
                json!({"photoQuality":"dataSaver","videoQuality":"high","photoQualityAck":photo_ack,"videoQualityAck":video_ack})
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn news_syncs_across_paired_devices_without_messages_or_stale_resubscription()
    -> Result<()> {
        const EDIT: &str = "/v1/news";
        const SYNC: &str = "/v1/sync?after=0";
        let root = tempfile::tempdir()?;
        let path = root.path().join("owner");
        let owner = Store::open(&path, Some("Owner"))?;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let mut wake = owner.subscribe(&laptop)?;
        let db = Shared::new(owner);
        let initial = request(&db, &phone, SYNC, Value::Null).await?;
        assert_eq!(
            initial["body"]["news"],
            json!({"subscribed":true,"readThrough":0,"ack":0})
        );
        let unsubscribe = json!({"subscription":{"subscribed":false,"seq":3}});
        assert_eq!(
            request(&db, "invalid", EDIT, unsubscribe.clone()).await?["status"],
            401
        );
        for invalid in [
            json!({}),
            json!({"subscription":{"subscribed":false,"seq":0}}),
            json!({"readThrough":-1}),
            json!({"readThrough":1i64 << 53}),
        ] {
            assert_eq!(request(&db, &phone, EDIT, invalid).await?["status"], 400);
        }
        let earlier = json!({"subscription":{"subscribed":true,"seq":1},"readThrough":5});
        assert_eq!(
            request(&db, &laptop, EDIT, earlier.clone()).await?["status"],
            200
        );
        wake.borrow_and_update();
        assert_eq!(
            request(&db, &phone, EDIT, unsubscribe).await?["status"],
            200
        );
        assert!(wake.has_changed()?);
        let page = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(page["body"]["cursor"], initial["body"]["cursor"]);
        assert_eq!(page["body"]["messages"], json!([]));
        assert_eq!(
            page["body"]["news"],
            json!({"subscribed":false,"readThrough":5,"ack":1})
        );
        // An offline read can arrive after a phone opt-out, followed by a
        // retry of an earlier request whose response was lost.
        let read = json!({"readThrough":9});
        wake.borrow_and_update();
        assert_eq!(
            request(&db, &laptop, EDIT, read.clone()).await?["status"],
            200
        );
        assert!(wake.has_changed()?);
        wake.borrow_and_update();
        for retry in [earlier, read] {
            assert_eq!(request(&db, &laptop, EDIT, retry).await?["status"], 200);
        }
        assert!(!wake.has_changed()?);
        drop(db);
        let db = Shared::new(Store::open(&path, None)?);
        let page = request(&db, &phone, SYNC, Value::Null).await?;
        assert_eq!(
            page["body"]["news"],
            json!({"subscribed":false,"readThrough":9,"ack":3})
        );
        Ok(())
    }

    #[tokio::test]
    async fn bot_ui_device_selection_and_badges_are_paired_but_not_messages() -> Result<()> {
        const PATH: &str = "/v1/bots/ui";
        const SYNC: &str = "/v1/sync?after=0";
        let (dir, owner, hub, session) = crate::store::bot_messages::tests::fixture()?;
        let bot = session.id;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let mut wake = owner.subscribe(&laptop)?;
        let db = Shared::new(owner);
        let get = json!({"action":"sync","peer":bot});
        let before = request(&db, &laptop, SYNC, Value::Null).await?["body"].clone();
        assert!(before["botUiRevision"].is_number());
        assert_eq!(
            request(&db, "invalid", PATH, get.clone()).await?["status"],
            401
        );
        assert_eq!(
            request(&db, &phone, PATH, get.clone()).await?["body"]["views"],
            json!([])
        );
        wake.borrow_and_update();
        let session = db.run(move |s| {
            let mut tab = json!({"id":"feeds","title":"Feeds","surface":"tab",
                "fallback":"Open feeds","blocks":[{"type":"button","label":"Refresh","actionId":"refresh"}]});
            s.publish_ui(&session, &"a".repeat(64), "owner", &tab, true)?;
            tab["title"] = json!("All feeds");
            s.publish_ui(&session, &"b".repeat(64), "owner", &tab, false)?;
            Ok(session)
        }).await?;
        assert!(wake.has_changed()?);
        let snapshot = request(&db, &laptop, PATH, get.clone()).await?["body"].clone();
        let tab = &snapshot["views"][0];
        let id = &tab["id"];
        assert!(id.is_string());
        assert_eq!(tab["unread"], true);
        assert_eq!(tab["notify"], false);
        assert_eq!(tab["alerts"], false);
        assert_eq!(tab["revision"], 2);
        assert!(snapshot["selected"].is_null());

        let select = json!({"peer":bot,"action":"select","id":id,"seq":3});
        wake.borrow_and_update();
        assert_eq!(
            request(&db, &phone, PATH, select.clone()).await?["body"]["ack"],
            3
        );
        assert!(wake.has_changed()?);
        let after = request(&db, &laptop, SYNC, Value::Null).await?["body"].clone();
        assert_ne!(after["botUiRevision"], snapshot["revision"]);
        assert_eq!(after["cursor"], before["cursor"]);
        assert_eq!(after["messages"], json!([]));
        let other = request(&db, &laptop, PATH, get.clone()).await?["body"].clone();
        assert_eq!(other["selected"], *id);
        assert_eq!(other["ack"], 0);
        assert_eq!(other["revision"], after["botUiRevision"]);
        assert_eq!(other["views"][0]["unread"], true);

        let missing = json!({"action":"select","peer":bot,"seq":1});
        assert_eq!(request(&db, &laptop, PATH, missing).await?["status"], 400);
        let alerts = json!({"action":"alerts","peer":bot,"seq":1,"id":id,"enabled":true});
        assert_eq!(
            request(&db, &laptop, PATH, alerts).await?["body"]["views"][0]["alerts"],
            true
        );
        let seen = json!({"action":"seen","peer":bot,"id":id,"revision":2});
        assert_eq!(
            request(&db, &laptop, PATH, seen).await?["body"]["views"][0]["unread"],
            false
        );
        let invoke = json!({"action":"invoke","peer":bot,"id":id,"requestId":Uuid::new_v4(),
            "revision":2,"actionId":"refresh","fields":{}});
        assert_eq!(request(&db, &phone, PATH, invoke).await?["status"], 200);
        drop(db);
        let mut restored = Store::open(&dir.path().join("archive"), None)?;
        restored.bots = Some(hub);
        let db = Shared::new(restored);
        let page = request(&db, &phone, PATH, get.clone()).await?["body"].clone();
        assert_eq!(page["selected"], *id);
        assert_eq!(page["views"][0]["unread"], false);
        assert_eq!(page["views"][0]["alerts"], true);
        let chat = json!({"peer":bot,"action":"select","seq":2,"id":null});
        assert_eq!(request(&db, &laptop, PATH, chat).await?["status"], 200);
        wake = db.with_store(move |s| s.subscribe(&laptop)).await?;
        let retry = request(&db, &phone, PATH, select).await?["body"].clone();
        assert_eq!(retry["ack"], 3);
        assert!(retry["selected"].is_null());
        assert!(!wake.has_changed()?);

        let choose = json!({"peer":bot,"action":"select","id":id,"seq":4});
        assert_eq!(
            request(&db, &phone, PATH, choose).await?["body"]["selected"],
            *id
        );
        db.run(move |s| s.withdraw_ui(&session, &"c".repeat(64), "owner", "tab", "feeds"))
            .await?;
        let withdrawn = request(&db, &phone, PATH, get).await?["body"].clone();
        assert_eq!(withdrawn["views"], json!([]));
        assert!(withdrawn["selected"].is_null());
        Ok(())
    }

    #[tokio::test]
    async fn mute_wakes_paired_devices_and_a_retry_cannot_undo_unmute() -> Result<()> {
        const EDIT: &str = "/v1/mutes";
        const SYNC: &str = "/v1/sync?after=0";
        let (_dir, owner, _hub, session) = crate::store::bot_messages::tests::fixture()?;
        let bot = session.id.to_string();
        let phone = owner.test_device()?;
        let desktop = owner.test_device()?;
        let mut wake = owner.subscribe(&desktop)?;
        let db = Shared::new(owner);
        let before = request(&db, &desktop, SYNC, Value::Null).await?;
        let edit = |seq, until| json!({"changes":[{"peer":bot,"seq":seq,"until":until}]});
        let mute = edit(3, -1);
        assert_eq!(
            request(&db, "invalid", EDIT, mute.clone()).await?["status"],
            401
        );
        for invalid in [
            edit(0, -1),
            edit(1, -2),
            json!({"changes":[
                {"peer":bot,"seq":2,"until":-1},{"peer":bot,"seq":1,"until":0}
            ]}),
        ] {
            assert_eq!(request(&db, &phone, EDIT, invalid).await?["status"], 400);
        }
        assert!(!wake.has_changed()?);
        assert_eq!(
            request(&db, &phone, EDIT, mute.clone()).await?["body"],
            json!({"ok":true})
        );
        assert!(wake.has_changed()?);
        let after = request(&db, &desktop, SYNC, Value::Null).await?;
        assert_eq!(
            after["body"]["mutes"],
            json!({"peers":{(bot.clone()):-1},"ack":0})
        );
        assert_eq!(after["body"]["cursor"], before["body"]["cursor"]);
        assert_eq!(after["body"]["messages"], json!([]));

        // Blocking a bot and restoring access cannot turn its alerts back on.
        for blocked in [true, false] {
            let change = json!({"id":bot,"blocked":blocked});
            assert_eq!(
                request(&db, &phone, "/v1/bots/block", change).await?["status"],
                200
            );
        }
        let restored = request(&db, &desktop, SYNC, Value::Null).await?;
        assert_eq!(restored["body"]["mutes"], after["body"]["mutes"]);
        assert_eq!(
            request(&db, &desktop, EDIT, edit(1, 0)).await?["status"],
            200
        );
        wake.borrow_and_update();
        assert_eq!(request(&db, &phone, EDIT, mute).await?["status"], 200);
        assert!(!wake.has_changed()?);
        let page = request(&db, &phone, SYNC, Value::Null).await?;
        assert_eq!(page["body"]["mutes"], json!({"peers":{},"ack":3}));
        Ok(())
    }

    #[tokio::test]
    async fn pin_layout_syncs_without_mutating_pins_or_replaying_edits() -> Result<()> {
        const EDIT: &str = "/v1/pin-layout";
        const SYNC: &str = "/v1/sync?after=0";
        let root = tempfile::tempdir()?;
        let path = root.path().join("owner");
        let owner = Store::open(&path, Some("Owner"))?;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let saved = owner.account.id.to_string();
        let mut wake = owner.subscribe(&laptop)?;
        let db = Shared::new(owner);
        let pin = json!({"changes":[{"peer":saved,"pinned":true,"seq":1}]});
        assert_eq!(request(&db, &phone, "/v1/pins", pin).await?["status"], 200);
        let first = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(first["body"]["pinLayout"], json!({"rows":false,"ack":0}));
        assert_eq!(first["body"]["pins"]["peers"], json!([saved]));
        wake.borrow_and_update();

        let change = json!({"rows":true,"seq":4});
        assert_eq!(
            request(&db, "invalid", EDIT, change.clone()).await?["status"],
            401
        );
        for seq in [0, -1, 1i64 << 53] {
            let invalid = json!({"rows":true,"seq":seq});
            assert_eq!(request(&db, &phone, EDIT, invalid).await?["status"], 400);
        }
        assert!(!wake.has_changed()?);
        assert_eq!(
            request(&db, &phone, EDIT, change.clone()).await?["body"],
            json!({"ok":true})
        );
        assert!(wake.has_changed()?);
        let second = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(second["body"]["pinLayout"], json!({"rows":true,"ack":0}));
        assert_eq!(second["body"]["pins"], first["body"]["pins"]);
        assert_eq!(second["body"]["cursor"], first["body"]["cursor"]);
        assert_eq!(second["body"]["messages"], json!([]));

        // A delayed phone retry cannot undo the laptop's newer choice.
        let reset = json!({"rows":false,"seq":1});
        assert_eq!(request(&db, &laptop, EDIT, reset).await?["status"], 200);
        wake.borrow_and_update();
        for stale in [change, json!({"rows":true,"seq":2})] {
            assert_eq!(request(&db, &phone, EDIT, stale).await?["status"], 200);
        }
        assert!(!wake.has_changed()?);
        drop(db);
        let db = Shared::new(Store::open(&path, None)?);
        let page = request(&db, &phone, SYNC, Value::Null).await?;
        assert_eq!(page["body"]["pinLayout"], json!({"rows":false,"ack":4}));
        assert_eq!(page["body"]["pins"], json!({"peers":[saved],"ack":1}));
        Ok(())
    }

    #[tokio::test]
    async fn forwarding_preference_syncs_without_messages_and_survives_retries() -> Result<()> {
        const EDIT: &str = "/v1/forwarding";
        const SYNC: &str = "/v1/sync?after=0";
        let root = tempfile::tempdir()?;
        let path = root.path().join("owner");
        let owner = Store::open(&path, Some("Owner"))?;
        let phone = owner.test_device()?;
        let laptop = owner.test_device()?;
        let mut wake = owner.subscribe(&laptop)?;
        let db = Shared::new(owner);
        let change = json!({"hideSender":true,"seq":4});
        assert_eq!(
            request(&db, "invalid", EDIT, change.clone()).await?["status"],
            401
        );
        for seq in [0, -1, 1i64 << 53] {
            let invalid = json!({"hideSender":true,"seq":seq});
            assert_eq!(request(&db, &phone, EDIT, invalid).await?["status"], 400);
        }
        let first = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(
            first["body"]["forwarding"],
            json!({"hideSender":false,"ack":0})
        );
        assert_eq!(
            request(&db, &phone, EDIT, change.clone()).await?["body"],
            json!({"ok":true})
        );
        assert!(wake.has_changed()?);
        let second = request(&db, &laptop, SYNC, Value::Null).await?;
        assert_eq!(
            second["body"]["forwarding"],
            json!({"hideSender":true,"ack":0})
        );
        assert_eq!(second["body"]["cursor"], first["body"]["cursor"]);
        assert_eq!(second["body"]["messages"], json!([]));

        // A lost response and delayed offline writes cannot undo the laptop's newer edit.
        let reset = json!({"hideSender":false,"seq":1});
        assert_eq!(request(&db, &laptop, EDIT, reset).await?["status"], 200);
        wake.borrow_and_update();
        for stale in [change, json!({"hideSender":true,"seq":2})] {
            assert_eq!(request(&db, &phone, EDIT, stale).await?["status"], 200);
        }
        assert!(!wake.has_changed()?);
        drop(db);
        let db = Shared::new(Store::open(&path, None)?);
        for (device, ack) in [(&phone, 4), (&laptop, 1)] {
            let page = request(&db, device, SYNC, Value::Null).await?;
            assert_eq!(
                page["body"]["forwarding"],
                json!({"hideSender":false,"ack":ack})
            );
        }
        Ok(())
    }

    #[tokio::test]
    async fn only_owner_devices_can_edit_hosted_bot_profiles_and_sync_without_messages()
    -> Result<()> {
        const EDIT: &str = "/v1/bots/profile";
        const SYNC: &str = "/v1/sync?after=0";
        let tmp = tempfile::tempdir()?;
        let open = |name: &str| -> Result<_> {
            let path = tmp.path().join(name);
            let store = Store::open(&path, Some(name))?;
            rusqlite::Connection::open(path.join("node.sqlite"))?
                .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
            Ok(store)
        };
        let owner = open("Owner")?;
        let guest = open("Guest")?;
        let people = [owner.account.id, guest.account.id];
        let phone = owner.test_device()?;
        let desktop = owner.test_device()?;
        let other = guest.test_device()?;
        let hub = Hub::open(&tmp.path().join("Owner"), people[0], "Owner", vec![])?;
        let bot = hub.admin(
            "create",
            json!({"requestId":Uuid::new_v4(),"name":"Scout","description":"Hikes"}),
            &people,
        )?;
        let id = &bot["id"];
        hub.admin(
            "assign",
            json!({"id":id,"people":people,"assigned":true}),
            &people,
        )?;
        let db = Shared::new(owner);
        let guest = Shared::new(guest);
        hub.attach(&db).await?;
        hub.attach(&guest).await?;
        let sync = async |db: &Shared, token: &str| -> Result<Value> {
            let page = request(db, token, SYNC, Value::Null).await?;
            assert_eq!(page["body"]["messages"], json!([]));
            Ok(page["body"]["contacts"][0].clone())
        };
        let initial = sync(&db, &desktop).await?;
        assert_eq!(initial["bot"]["profileVersion"], 1);
        let photo = test_png(160, 160)?;
        let mut edit = json!({"id":id,"name":" Ranger ","description":" Walks ","profileVersion":1,"photo":photo});
        assert_eq!(
            request(&db, "invalid", EDIT, edit.clone()).await?["status"],
            401
        );
        assert_eq!(
            request(&guest, &other, EDIT, edit.clone()).await?["status"],
            403
        );
        for (field, invalid) in [
            ("name", json!("  ")),
            ("description", json!("multi\nline")),
            ("description", json!("x".repeat(301))),
            ("photo", json!("not a photo")),
            ("profileVersion", json!(0)),
            ("action", json!("detail")),
        ] {
            let mut bad = edit.clone();
            bad[field] = invalid;
            assert_eq!(request(&db, &phone, EDIT, bad).await?["status"], 400);
        }
        let wake = db
            .run({
                let token = desktop.clone();
                move |s| s.subscribe(&token)
            })
            .await?;
        let saved = request(&db, &phone, EDIT, edit.clone()).await?;
        assert_eq!(saved["body"], json!({"ok":true,"profileVersion":2}));
        assert!(wake.has_changed()?);
        let next = sync(&db, &desktop).await?;
        assert_eq!(next["name"], "Ranger");
        assert_eq!(next["bot"]["description"], "Walks");
        assert_eq!(next["bot"]["profileVersion"], 2);
        assert_eq!(
            next["bot"]["accessRevision"],
            initial["bot"]["accessRevision"]
        );
        let shared = sync(&guest, &other).await?;
        assert_eq!(shared["name"], "Ranger");
        assert!(shared["bot"].get("profileVersion").is_none());
        assert_eq!(
            request(&db, &desktop, EDIT, edit.clone()).await?["status"],
            409
        );
        edit.as_object_mut().unwrap().remove("photo");
        edit["name"] = json!("Trail guide");
        edit["profileVersion"] = json!(2);
        assert_eq!(
            request(&db, &desktop, EDIT, edit.clone()).await?["status"],
            200
        );
        assert_eq!(
            request(&db, &phone, "/v1/photo", bot.clone()).await?["body"],
            json!({"version":3,"photo":photo})
        );
        edit["photo"] = Value::Null;
        edit["profileVersion"] = json!(3);
        assert_eq!(
            request(&db, &phone, EDIT, edit.clone()).await?["status"],
            200
        );
        assert_eq!(
            request(&guest, &other, "/v1/photo", bot.clone()).await?["body"],
            json!({"version":4,"photo":null})
        );
        edit["profileVersion"] = json!(4);
        hub.admin(
            "edit",
            json!({"id":id,"name":"Scout","description":"Updated on web"}),
            &people,
        )?;
        assert_eq!(
            request(&db, &phone, EDIT, edit.clone()).await?["status"],
            409
        );
        hub.admin("remove", bot.clone(), &people)?;
        assert_eq!(request(&db, &phone, EDIT, edit).await?["status"], 403);
        Ok(())
    }
}

#[cfg(test)]
mod large_file_tests {
    use super::*;
    use crate::store::{Store, large_files};
    use base64::{Engine, engine::general_purpose::STANDARD};

    #[tokio::test]
    async fn paired_devices_resume_and_read_only_currently_visible_files() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = Store::open(&root.path().join("me"), Some("Jo"))?;
        let sender = store.account.id;
        let phone = store.test_device()?;
        let desktop = store.test_device()?;
        let wake = store.subscribe(&desktop)?;
        let db = Shared::new(store);
        let frame = async |token: &str, path: &str, body: Value| -> Result<Value> {
            let input = json!({"path":path,"token":token,"body":body});
            let bytes = reply(db.clone(), &serde_json::to_vec(&input)?).await?;
            Ok(serde_json::from_slice(&bytes)?)
        };
        let page = frame(&phone, "/v1/sync?after=0", Value::Null).await?;
        assert_eq!(page["body"]["canSendLargeFiles"], true);
        assert_eq!(page["body"]["canSendExtendedMedia"], true);
        assert_eq!(page["body"]["canSendMotionPhotos"], true);
        let motion = json!({"largeFile":{"action":"probe","motion":true,"peer":sender}});
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, motion).await?["body"],
            json!({"supported":true,"motion":true})
        );
        assert_eq!(page["body"]["canSendHdrVideo"], true);
        let both = json!({"largeFile":{"action":"probe","motion":true,"hdr":true,"peer":sender}});
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, both).await?["body"],
            json!({"supported":true,"motion":true,"hdr":true})
        );
        let probe = json!({"largeFile":{"action":"probe","peer":sender}});
        assert_eq!(
            frame("bad", IMAGE_SUBMIT, probe.clone()).await?["status"],
            401
        );
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, probe).await?["body"]["supported"],
            true
        );
        let ambiguous = json!({"largeFile":{"action":"probe","peer":sender,"group":"other"}});
        assert_eq!(frame(&phone, IMAGE_SUBMIT, ambiguous).await?["status"], 400);
        let id = Uuid::new_v4();
        let chunk = large_files::CHUNK_BYTES;
        let size = 4 * chunk + 1;
        let boundary = |size: u64| json!({"largeFile":{"action":"status","id":id,"size":size}});
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, boundary(1 << 32)).await?["status"],
            200
        );
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, boundary((1 << 32) + 1)).await?["status"],
            400
        );
        let status = boundary(size);
        assert_eq!(
            frame("bad", IMAGE_SUBMIT, status.clone()).await?["status"],
            401
        );
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, status.clone()).await?["body"]["offset"],
            0
        );
        let file = json!({"kind":"file","size":size,"name":"movie.mp4","uploadId":id});
        let send = json!({"image":file,"submissionId":id,"peer":sender,"body":"Movie"});
        assert_eq!(
            frame(&phone, IMAGE_SUBMIT, send.clone()).await?["status"],
            428
        );
        for i in 0..=4 {
            let data = STANDARD.encode(vec![i as u8; if i == 4 { 1 } else { chunk as usize }]);
            let put = json!({"largeFile":{"action":"put","id":id,"size":size,"offset":i*chunk,"data":data}});
            let offset = ((i + 1) * chunk).min(size);
            assert_eq!(
                frame(&phone, IMAGE_SUBMIT, put).await?["body"]["offset"],
                offset
            );
            assert_eq!(
                frame(&desktop, IMAGE_SUBMIT, status.clone()).await?["body"]["offset"],
                offset
            );
        }
        let mut mismatch = send.clone();
        mismatch["submissionId"] = json!(Uuid::new_v4());
        assert_eq!(frame(&phone, IMAGE_SUBMIT, mismatch).await?["status"], 400);
        let mut forged = send.clone();
        let mut manifest = b"CNF1".to_vec();
        manifest.extend_from_slice(&size.to_le_bytes());
        manifest.resize(12 + 5 * 32, 0);
        forged["image"] =
            json!({"kind":"file","name":"fake","size":size,"jpeg":STANDARD.encode(manifest)});
        assert_eq!(frame(&phone, IMAGE_SUBMIT, forged).await?["status"], 400);
        assert!(!wake.has_changed()?);
        let sent = frame(&phone, IMAGE_SUBMIT, send.clone()).await?;
        let message = &sent["body"]["message"];
        assert_eq!(
            message["attachment"],
            json!({"kind":"file","name":"movie.mp4","size":size})
        );
        assert!(wake.has_changed()?);
        assert_eq!(
            frame(&desktop, IMAGE_SUBMIT, send).await?["body"]["message"]["id"],
            message["id"]
        );
        let target = json!({"sender":sender,"id":message["id"]});
        let get = json!({"largeFile":{"action":"get","sender":sender,"id":message["id"],"offset":4*chunk}});
        assert_eq!(frame(&desktop, "/v1/image", target).await?["status"], 404);
        assert_eq!(
            frame("bad", IMAGE_SUBMIT, get.clone()).await?["status"],
            401
        );
        let last = frame(&desktop, IMAGE_SUBMIT, get.clone()).await?;
        assert_eq!(last["body"]["data"], STANDARD.encode([4]));
        assert!(last["bodyBytes"].is_number());
        let delete = json!({"sender":sender,"id":message["id"],"scope":"me"});
        assert_eq!(
            frame(&desktop, "/v1/messages/delete", delete).await?["status"],
            200
        );
        assert_eq!(frame(&phone, IMAGE_SUBMIT, get).await?["status"], 404);
        Ok(())
    }

    #[tokio::test]
    async fn group_chunk_reads_require_the_right_live_group_message() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut store = Store::open(&root.path().join("me"), Some("Jo"))?;
        let sender = store.account.id;
        let token = store.test_device()?;
        let group = store.create_group(Some("First"), &[])?;
        let other = store.create_group(Some("Other"), &[])?;
        let id = Uuid::new_v4();
        let chunk = large_files::CHUNK_BYTES;
        let size = 4 * chunk + 1;
        for i in 0..=4 {
            let data = STANDARD.encode(vec![i as u8; if i == 4 { 1 } else { chunk as usize }]);
            store.transfer_file(images::Transfer::Put {
                id,
                size,
                offset: i * chunk,
                data,
            })?;
        }
        let db = Shared::new(store);
        let call = async |path: &str, body: Value| -> Result<Value> {
            let input = json!({"path":path,"token":token,"body":body});
            Ok(serde_json::from_slice(
                &reply(db.clone(), &serde_json::to_vec(&input)?).await?,
            )?)
        };
        let file = json!({"kind":"file","size":size,"name":"movie.mp4","uploadId":id});
        let send = json!({"action":"send","group":group,"body":"","image":file,"submissionId":id});
        let sent = call(GROUPS, send).await?;
        assert_eq!(sent["status"], 200);
        let target = &sent["body"]["message"]["id"];
        let preview = |g: &str| json!({"group":g,"sender":sender,"id":target});
        assert_eq!(
            call("/v1/file-preview", preview(&other)).await?["status"],
            404
        );
        let result = call("/v1/file-preview", preview(&group)).await?;
        assert_eq!(result["status"], 200);
        assert_eq!(result["body"], json!({}));
        let get = |g: &str| json!({"largeFile":{"action":"get","group":g,"sender":sender,"id":target,"offset":4*chunk}});
        assert_eq!(call(IMAGE_SUBMIT, get(&other)).await?["status"], 404);
        let legacy = json!({"action":"image","group":group,"sender":sender,"id":target});
        assert_eq!(call(GROUPS, legacy).await?["status"], 404);
        assert_eq!(
            call(IMAGE_SUBMIT, get(&group)).await?["body"]["data"],
            STANDARD.encode([4])
        );
        let delete =
            json!({"action":"delete","group":group,"sender":sender,"id":target,"scope":"me"});
        assert_eq!(call(GROUPS, delete).await?["status"], 200);
        assert_eq!(call(IMAGE_SUBMIT, get(&group)).await?["status"], 404);
        assert_eq!(
            call("/v1/file-preview", preview(&group)).await?["status"],
            404
        );
        Ok(())
    }
}

#[cfg(test)]
mod group_tests {
    use super::*;
    use crate::{federation, store::Store};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_relays::{Relays, device::Client};

    #[tokio::test]
    async fn unread_window_is_private_and_conditional() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = Store::open(&root.path().join("reader"), Some("Reader"))?;
        let token = store.test_device()?;
        let db = Shared::new(store);
        let sync = async |token: &str, query: &str| -> Result<Value> {
            let frame = json!({"path":format!("/v1/sync?after={query}"),"token":token});
            let bytes = reply(db.clone(), &serde_json::to_vec(&frame)?).await?;
            Ok(serde_json::from_slice(&bytes)?)
        };
        assert_eq!(sync("invalid", "0&unreadRevision=0").await?["status"], 401);
        let page = sync(&token, "0").await?;
        assert_eq!(page["body"]["unreadRevision"], 0);
        assert_eq!(page["body"]["unreadIds"], json!({}));
        let cached = sync(&token, "0&unreadRevision=0").await?;
        assert_eq!(cached["body"]["unreadRevision"], 0);
        assert!(cached["body"].get("unreadIds").is_none());
        for invalid in [
            "",
            "-1",
            "1&unreadRevision=1",
            "1&other=1",
            "9007199254740992",
        ] {
            let query = format!("0&unreadRevision={invalid}");
            assert_eq!(sync(&token, &query).await?["status"], 400);
        }
        Ok(())
    }

    #[tokio::test]
    async fn group_device_pages_echo_submissions_and_recheck_auth_for_photos() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = Store::open(&root.path().join("jo"), Some("Jo"))?;
        let sender = store.account.id;
        let token = store.test_device()?;
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
        let relay = Server::spawn(config).await?;
        let relays = Relays::configured(vec![
            format!("http://{}", relay.http_addr().unwrap()).parse()?,
        ])
        .unwrap();
        let endpoint = federation::bind(store.key.clone(), relays.clone(), true).await?;
        let db = Shared::new(store);
        let listener = tokio::spawn(federation::listen(db.clone(), endpoint.clone()));
        timeout(Duration::from_secs(10), endpoint.online()).await?;
        let mut phone = Client::new(PROTOCOL, relays);
        let mut frame = async |token: &str, body: Value| -> Result<Value> {
            let bytes = serde_json::to_vec(&json!({"path":GROUPS,"token":token,"body":body}))?;
            let result = timeout(Duration::from_secs(12), phone.exchange(sender, &bytes))
                .await?
                .map_err(anyhow::Error::from_boxed)?;
            Ok(serde_json::from_slice(&result)?)
        };
        let create = json!({"action":"create","title":" Notes ","members":[]});
        assert_eq!(frame("invalid", create.clone()).await?["status"], 401);
        let chat = frame(&token, create).await?;
        assert_eq!(chat["body"]["name"], "Notes");
        assert_eq!(chat["body"]["group"]["photoVersion"], 0);
        let group = &chat["body"]["id"];

        let mut portrait = Vec::new();
        jpeg_encoder::Encoder::new(&mut portrait, 80).encode(
            &[128; 160 * 160],
            160,
            160,
            jpeg_encoder::ColorType::Luma,
        )?;
        let portrait = STANDARD.encode(portrait);
        let set = |photo: Value| json!({"action":"setPhoto","group":group,"photo":photo});
        let read = json!({"action":"photo","group":group});
        assert_eq!(frame("invalid", read.clone()).await?["status"], 401);
        assert_eq!(frame(&token, set(json!("bad"))).await?["status"], 400);
        assert_eq!(
            frame(&token, set(json!(portrait))).await?["body"]["ok"],
            true
        );
        let missing = json!({"action":"setPhoto","group":group});
        assert_eq!(frame(&token, missing).await?["status"], 400);
        let sync = frame(&token, json!({"action":"sync","after":0})).await?;
        assert!(!sync.to_string().contains(&portrait));
        let version = sync["body"]["groups"][0]["group"]["photoVersion"]
            .as_i64()
            .unwrap();
        assert!((1..=9_007_199_254_740_991).contains(&version));
        assert_eq!(
            frame(&token, read.clone()).await?["body"],
            json!({"photo":portrait,"version":version})
        );
        assert_eq!(frame(&token, set(Value::Null)).await?["status"], 200);
        assert_eq!(
            frame(&token, read).await?["body"],
            json!({"photo":null,"version":0})
        );

        // Real device uploads often exceed the normal request limit.
        let pixels: Vec<u8> = (0..256 * 256)
            .map(|n: u32| (n.wrapping_mul(2654435761) >> 24) as u8)
            .collect();
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 95).encode(
            &pixels,
            256,
            256,
            jpeg_encoder::ColorType::Luma,
        )?;
        let encoded = STANDARD.encode(jpeg);
        assert!(encoded.len() > MAX_REQUEST);
        let send = json!({"action":"send","group":group,"body":"caption",
            "image":{"width":256,"height":256,"jpeg":encoded},"submissionId":Uuid::new_v4()});
        let sent = frame(&token, send.clone()).await?;
        assert_eq!(sent["status"], 200);
        assert_eq!(frame(&token, send).await?, sent);
        let echo = &sent["body"]["message"];
        let photo = json!({"action":"image","group":group,"sender":sender,"id":echo["id"]});
        assert_eq!(frame(&token, photo.clone()).await?["body"]["jpeg"], encoded);
        let id = group.as_str().unwrap().to_owned();
        db.run(move |s| {
            for _ in 0..50 {
                s.send_group(&id, Uuid::new_v4(), "https://example.org/", None, None)?;
            }
            Ok(())
        })
        .await?;
        let page = frame(&token, json!({"action":"sync","after":0})).await?;
        let first = &page["body"];
        assert_eq!(first["groups"].as_array().unwrap().len(), 1);
        assert_eq!(first["messages"].as_array().unwrap().len(), 50);
        assert_eq!(first["messages"][0], *echo);
        assert_eq!(echo["image"], json!({"width":256,"height":256}));
        assert_eq!(first["more"], true);
        let next = frame(&token, json!({"action":"sync","after":first["cursor"]})).await?;
        assert_eq!(next["body"]["messages"].as_array().unwrap().len(), 1);
        assert_eq!(next["body"]["more"], false);

        // Subsequent syncs must refresh existing rows, including photos.
        let edit = json!({"action":"edit","group":group,"id":echo["id"],
            "body":"new caption","expectedEditedAt":0});
        let edited = frame(&token, edit).await?;
        let caption = &edited["body"]["message"];
        assert_eq!(caption["body"], "new caption");
        assert!(caption["editedAt"].is_number());
        let link = &next["body"]["messages"][0]["id"];
        let preview = json!({"href":"https://example.org/","title":"Example"});
        let publish = json!({"action":"preview","group":group,"id":link,"preview":preview});
        assert_eq!(frame(&token, publish).await?["status"], 200);
        let react =
            json!({"action":"reaction","group":group,"id":link,"sender":sender,"emoji":"👍"});
        assert_eq!(frame(&token, react).await?["status"], 200);
        let updates = frame(
            &token,
            json!({"action":"sync","after":next["body"]["cursor"]}),
        )
        .await?;
        let rows = updates["body"]["messages"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], *caption);
        assert_eq!(rows[1]["linkPreview"], preview);
        assert_eq!(rows[1]["reactions"]["mine"], "👍");
        let mut remove = json!({"action":"preview","group":group,"id":link});
        assert_eq!(frame(&token, remove.clone()).await?["status"], 400);
        remove["preview"] = Value::Null;
        assert_eq!(frame(&token, remove).await?["status"], 200);
        let cleared = frame(
            &token,
            json!({"action":"sync","after":updates["body"]["cursor"]}),
        )
        .await?;
        assert_eq!(cleared["body"]["messages"][0]["linkPreviewRemoved"], true);

        // A restored device can remember a later cursor than its node. A
        // second device reaching that number must not hide the missing page.
        let other = db.run(|s| s.test_device()).await?;
        let rewind = frame(
            &other,
            json!({"action":"sync","after":next["body"]["cursor"]}),
        )
        .await?;
        assert_eq!(rewind["body"]["rewindFrom"], next["body"]["cursor"]);
        assert_eq!(rewind["body"]["cursor"], 0);
        assert_eq!(rewind["body"]["more"], true);

        // Files use the same upload field as photos but echo as attachments.
        let file = json!({"action":"send","group":group,"body":"caption","submissionId":Uuid::new_v4(),
            "image":{"kind":"file","name":"file.txt","size":3,"jpeg":"YWJj"}});
        let sent = frame(&token, file).await?;
        let file = &sent["body"]["message"];
        let clear = json!({"action":"edit","group":group,"id":file["id"],
            "body":"","expectedEditedAt":0});
        let edited = frame(&token, clear).await?;
        let message = &edited["body"]["message"];
        assert_eq!(message["body"], "");
        assert!(message["editedAt"].is_number());
        assert_eq!(message["attachment"]["name"], "file.txt");

        // A maximum-size clip must cross both the in-process handler's
        // body limit and the relay's reply limit without entering sync.
        let clip = images::test_clip();
        let send = json!({"action":"send","group":group,"body":"", "submissionId":Uuid::new_v4(),
            "image":{"kind":"gif","width":32,"height":24,"jpeg":clip}});
        let sent = frame(&token, send).await?;
        let echo = &sent["body"]["message"];
        assert_eq!(echo["image"], json!({"kind":"gif","width":32,"height":24}));
        let fetch = json!({"action":"image","group":group,"sender":sender,"id":echo["id"]});
        assert!(frame(&token, fetch).await?["body"]["jpeg"] == clip);
        db.run(|s| s.revoke(&s.devices()?[0].0)).await?;
        assert_eq!(frame(&token, photo).await?["status"], 401);
        listener.abort();
        endpoint.close().await;
        relay.shutdown().await?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "call_tests.rs"]
mod call_tests;
