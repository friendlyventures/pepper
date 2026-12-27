//! Private setup operations and a separate owner-device profile edit.
//! Devices never accept admin commands or return deployment credentials.
use super::{Hub, State, connect, digest, now, secrets};
use crate::store::{Denied, Store, valid_display_name};
use anyhow::{Context, Result, ensure};
use iroh::{EndpointId, SecretKey};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

pub(crate) fn issue_code(data: &Path) -> Result<String> {
    // Don't run human archive startup maintenance from a second process.
    let account =
        Connection::open_with_flags(data.join("node.sqlite"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Store::require_archive(&account)?;
    ensure!(
        account.query_row(
            "SELECT EXISTS(SELECT 1 FROM passkey) AND NOT EXISTS(SELECT 1 FROM retirement)",
            [],
            |r| r.get::<_, bool>(0)
        )?,
        "claim the node with a human owner first"
    );
    let mut db = connect(data)?;
    let code = secrets::secret()?;
    let tx = db.transaction()?;
    // Issuing a new code is also console recovery for a lost browser.
    tx.execute("DELETE FROM admin_access", [])?;
    tx.execute(
        "INSERT INTO admin_access VALUES ('code',?,?,NULL)",
        params![digest(code.as_bytes()), now() + 600_000],
    )?;
    tx.commit()?;
    Ok(code)
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    List {},
    Status {
        id: EndpointId,
    },
    Detail {
        id: EndpointId,
    },
    Create {
        request_id: Uuid,
        name: String,
        description: String,
        photo: Option<String>,
    },
    Edit {
        id: EndpointId,
        name: String,
        description: String,
        photo: Option<String>,
    },
    Pause {
        id: EndpointId,
        paused: bool,
    },
    Assign {
        id: EndpointId,
        people: Vec<EndpointId>,
        assigned: bool,
    },
    Revoke {
        id: EndpointId,
        request_id: Uuid,
    },
    Remove {
        id: EndpointId,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProfileEdit {
    id: EndpointId,
    name: String,
    description: String,
    profile_version: i64,
    // An omitted photo preserves the portrait, explicit null removes it.
    #[serde(default, deserialize_with = "present_photo")]
    photo: Option<Option<String>>,
}

fn present_photo<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(Some)
}

fn validate(name: &str, description: &str, photo: &Option<String>) -> Result<()> {
    ensure!(
        valid_display_name(name.trim())
            && description.chars().count() <= 300
            && !description.chars().any(char::is_control),
        "invalid bot profile"
    );
    Store::validate_bot_photo(photo)
}

impl State {
    fn update_profile(
        &self,
        id: EndpointId,
        name: &str,
        description: &str,
        photo: Option<Option<String>>,
        expected_version: Option<i64>,
    ) -> Result<i64> {
        validate(name, description, photo.as_ref().unwrap_or(&None))
            .map_err(|_| Denied::Invalid)?;
        let version = self
            .db
            .query_row(
                "UPDATE bots SET name=?1,description=?2,photo=CASE WHEN ?3 THEN ?4 ELSE photo END,
             version=version+1 WHERE id=?5 AND NOT removed AND external IS NULL
             AND (?6 IS NULL OR version=?6) RETURNING version",
                params![
                    name.trim(),
                    description.trim(),
                    photo.is_some(),
                    photo.flatten(),
                    id.to_string(),
                    expected_version
                ],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(version) = version {
            return Ok(version);
        }
        let local: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM bots WHERE id=? AND NOT removed AND external IS NULL)",
            [id.to_string()],
            |row| row.get(0),
        )?;
        ensure!(local, Denied::BotOwner);
        Err(Denied::StaleBotProfile.into())
    }

    fn summary(&self, id: EndpointId) -> Result<Value> {
        let profile = self.profile(id)?.context("unknown bot")?;
        let (first, route, waiting, external) = self.db.query_row(
            "SELECT first_connected,route,waiting,external IS NOT NULL FROM bots WHERE id=?",
            [id.to_string()],
            |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )?;
        Ok(
            json!({"id":id,"name":profile.name,"photo":profile.photo,"description":profile.description,
            "status":profile.status,"operator":profile.operator,"external":external,"firstConnected":first,"route":route,"waiting":waiting}),
        )
    }

    fn list(&self, owner: EndpointId) -> Result<Value> {
        let mut stmt = self
            .db
            .prepare("SELECT id FROM bots WHERE NOT removed ORDER BY name COLLATE NOCASE,id")?;
        let bots = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|row| self.summary(row?.parse()?))
            .collect::<Result<Vec<_>>>()?;
        let mut stmt = self
            .db
            .prepare("SELECT bot,person FROM assignments ORDER BY epoch")?;
        let assignments = stmt
            .query_map([], |r| {
                Ok(json!({"bot":r.get::<_,String>(0)?,"person":r.get::<_,String>(1)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"nodeId":owner,"name":self.operator,"bots":bots,"assignments":assignments}))
    }

    fn detail(&self, hub: &Hub, id: EndpointId) -> Result<Value> {
        let (generation, credential) = self.db.query_row(
            "SELECT generation,verifier,key_id,sealed FROM bots
             WHERE id=? AND NOT removed AND external IS NULL",
            [id.to_string()],
            |r| {
                Ok((
                    r.get(0)?,
                    secrets::Credential {
                        verifier: r.get(1)?,
                        key_id: r.get(2)?,
                        sealed: r.get(3)?,
                    },
                ))
            },
        )?;
        // Missing key or interrupted rotation: offer replacement, never invent
        // a different value in response to a read.
        let token = secrets::retrieve(&hub.0.keys, hub.owner(), id, generation, credential).ok();
        Ok(
            json!({"bot":self.summary(id)?,"nodeId":hub.owner(),"token":token,"relays":hub.0.relays}),
        )
    }
}

impl Hub {
    pub(crate) fn edit_profile(&self, person: EndpointId, edit: ProfileEdit) -> Result<i64> {
        let state = self.state()?;
        ensure!(person == self.owner() && !state.retired, Denied::BotOwner);
        ensure!(edit.profile_version > 0, Denied::Invalid);
        let version = state.update_profile(
            edit.id,
            &edit.name,
            &edit.description,
            edit.photo,
            Some(edit.profile_version),
        )?;
        self.changed();
        Ok(version)
    }

    pub(crate) fn authorize_admin(&self, session: &str, origin: &str, logout: bool) -> Result<i64> {
        let state = self.state()?;
        ensure!(!state.retired, "retired owner");
        let proof = digest(session.as_bytes());
        let expires: i64 = state.db.query_row(
            "SELECT expires FROM admin_access WHERE kind='session' AND origin=? AND proof=?",
            params![origin, proof],
            |r| r.get(0),
        )?;
        let remaining = expires - now();
        ensure!(remaining > 0, "expired session");
        if logout {
            state.db.execute(
                "DELETE FROM admin_access WHERE kind='session' AND proof=?",
                [proof],
            )?;
        }
        Ok(remaining / 1000)
    }

    pub(crate) fn admin(
        &self,
        action: &str,
        mut body: Value,
        accounts: &[EndpointId],
    ) -> Result<Value> {
        let fields = body.as_object_mut().context("expected object")?;
        ensure!(
            fields
                .insert("action".into(), Value::String(action.to_string()))
                .is_none(),
            "invalid action"
        );
        let command: Command = serde_json::from_value(body)?;
        let mut state = self.state()?;
        ensure!(!state.retired, "retired owner");
        let mut result = json!({});
        match command {
            Command::List {} => return state.list(self.owner()),
            Command::Status { id } => return Ok(json!({"bot":state.summary(id)?})),
            Command::Detail { id } => return state.detail(self, id),
            Command::Create {
                request_id,
                name,
                description,
                photo,
            } => {
                validate(&name, &description, &photo)?;
                let request = request_id.to_string();
                let tx = state.db.transaction()?;
                if let Some(id) = tx
                    .query_row(
                        "SELECT id FROM bots WHERE creation=? AND external IS NULL AND NOT removed",
                        [&request],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                {
                    return Ok(json!({"id":id}));
                }
                ensure!(
                    tx.query_row("SELECT count(*)<128 FROM bots WHERE NOT removed", [], |r| r
                        .get::<_, bool>(0))?,
                    "bot limit reached"
                );
                let id = SecretKey::generate().public();
                tx.execute(
                    "INSERT INTO bots (id,creation,name,description,photo) VALUES (?,?,?,?,?)",
                    params![
                        id.to_string(),
                        request,
                        name.trim(),
                        description.trim(),
                        photo
                    ],
                )?;
                if request_id.get_version_num() == 4
                    && request_id.get_variant() == uuid::Variant::RFC4122
                    && name == format!("Bot pilot {request_id}")
                {
                    tx.execute("INSERT INTO pilot_bots VALUES (?)", [id.to_string()])?;
                }
                let c = secrets::replace(&self.0.keys, self.owner(), id, 1)?;
                tx.execute(
                    "UPDATE bots SET verifier=?,key_id=?,sealed=? WHERE id=?",
                    params![c.verifier, c.key_id, c.sealed, id.to_string()],
                )?;
                tx.commit()?;
                result = json!({"id":id});
            }
            Command::Edit {
                id,
                name,
                description,
                photo,
            } => {
                state.update_profile(id, &name, &description, Some(photo), None)?;
            }
            Command::Assign {
                id,
                people,
                assigned,
            } => {
                ensure!(
                    !people.is_empty()
                        && people.len() <= accounts.len()
                        && people.iter().all(|person| accounts.contains(person)),
                    "unknown account"
                );
                let tx = state.db.transaction()?;
                let available = tx.query_row(
                    "SELECT NOT removed FROM bots WHERE id=?",
                    [id.to_string()],
                    |r| r.get::<_, bool>(0),
                )?;
                ensure!(available, "unknown bot");
                for person in people {
                    if assigned {
                        tx.execute(
                            "INSERT INTO assignments(bot,person) VALUES (?,?)
                             ON CONFLICT(person,bot) DO NOTHING",
                            params![id.to_string(), person.to_string()],
                        )?;
                        if person != self.owner() {
                            tx.execute("UPDATE bots SET shared=1 WHERE id=?", [id.to_string()])?;
                        }
                    } else {
                        tx.execute(
                            "DELETE FROM assignments WHERE bot=? AND person=?",
                            params![id.to_string(), person.to_string()],
                        )?;
                    }
                }
                tx.commit()?;
            }
            Command::Pause { id, paused } => {
                let count = state.db.execute(
                    "UPDATE bots SET epoch=epoch+(?1 AND NOT paused),paused=?1
                     WHERE id=?2 AND NOT removed AND external IS NULL",
                    params![paused, id.to_string()],
                )?;
                ensure!(count == 1, "unknown bot");
                if paused {
                    state.disconnect(id);
                }
            }
            Command::Revoke { id, request_id } => {
                let tx = state.db.transaction()?;
                let generation: i64 = tx.query_row(
                    "SELECT generation+1 FROM bots WHERE id=? AND NOT removed AND external IS NULL",
                    [id.to_string()],
                    |r| r.get(0),
                )?;
                if tx.execute(
                    "INSERT OR IGNORE INTO rotations VALUES (?,?)",
                    params![id.to_string(), request_id.to_string()],
                )? == 0
                {
                    return Ok(result);
                }
                let c = secrets::replace(&self.0.keys, self.owner(), id, generation)?;
                tx.execute("UPDATE bots SET generation=?,epoch=epoch+1,verifier=?,key_id=?,sealed=?,waiting=1,route=NULL WHERE id=?",
                    params![generation,c.verifier,c.key_id,c.sealed,id.to_string()])?;
                tx.commit()?;
                state.disconnect(id);
            }
            Command::Remove { id } => {
                let tx = state.db.transaction()?;
                let count = tx.execute(
                    "UPDATE bots SET removed=1,epoch=epoch+1,version=version+1,
                        verifier=NULL,key_id=NULL,sealed=NULL,photo=NULL,description=''
                     WHERE id=? AND external IS NULL",
                    [id.to_string()],
                )?;
                ensure!(count == 1, "unknown bot");
                tx.execute("DELETE FROM assignments WHERE bot=?", [id.to_string()])?;
                tx.execute("DELETE FROM bot_policies WHERE bot=?", [id.to_string()])?;
                secrets::remove(&self.0.keys, id)?;
                tx.commit()?;
                state.disconnect(id);
            }
        }
        self.changed();
        Ok(result)
    }
}
