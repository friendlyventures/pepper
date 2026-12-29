//! Enrollment and recovery are separate capabilities. Guest grants authorize
//! a new identity only. A fresh WebAuthn assertion recovers an existing one.
use super::{Denied, Person, Store, digest, insert_contact, new_token, now};
use anyhow::{Context, Result, ensure};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use iroh::{EndpointId, SecretKey};
use passki::{
    AuthenticationCredential, AuthenticationOptions, AuthenticationState, Passki,
    RegistrationCredential, RegistrationOptions, RegistrationState, ResidentKeyRequirement,
    StoredPasskey, UserVerificationRequirement,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::LazyLock,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Registration {
    pub enabled: bool,
    link: String,
    password: Option<PasswordVerifier>,
    failures: Vec<Instant>,
}

struct PasswordVerifier {
    salt: [u8; 16],
    hash: [u8; 32],
}

impl PasswordVerifier {
    fn derive(password: &str, salt: &[u8; 16]) -> Result<[u8; 32]> {
        // A registration password is chosen by a person. Keep its verifier
        // separate from SHA-256 digests of random tokens and file contents.
        let params = Params::new(19 * 1024, 2, 1, Some(32))
            .map_err(|_| anyhow::anyhow!("invalid registration password KDF parameters"))?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let mut hash = [0; 32];
        argon2
            .hash_password_into(password.as_bytes(), salt, &mut hash)
            .map_err(|_| anyhow::anyhow!("registration password KDF failed"))?;
        Ok(hash)
    }

    fn new(password: &str) -> Result<Self> {
        let mut salt = [0; 16];
        getrandom::fill(&mut salt).map_err(|_| anyhow::anyhow!("no entropy"))?;
        Ok(Self {
            salt,
            hash: Self::derive(password, &salt)?,
        })
    }

    fn matches(&self, password: &str) -> Result<bool> {
        Ok(bool::from(
            self.hash.ct_eq(&Self::derive(password, &self.salt)?),
        ))
    }
}

impl Registration {
    fn matches_node_link(&self, grant: &[u8; 32]) -> bool {
        self.enabled && bool::from(digest(self.link.as_bytes()).ct_eq(grant))
    }
    fn check_password(&mut self, supplied: Option<String>) -> Result<()> {
        let Some(expected) = &self.password else {
            return Ok(());
        };
        let password = supplied.ok_or(Denied::Password)?;
        self.failures
            .retain(|when| when.elapsed() < Duration::from_secs(60));
        ensure!(self.failures.len() < 8, Denied::Capacity);
        if !expected.matches(&password)? {
            self.failures.push(Instant::now());
            return Err(Denied::Password.into());
        }
        Ok(())
    }
}

const RP: &str = "peppermessenger.com";
const LIFETIME: Duration = Duration::from_secs(180);
const LINK_LIFETIME: Duration = Duration::from_secs(60);

// Only Pepper signing certificates verified for this relying party belong
// here. In particular, a different Android app signed by an older certificate
// must not gain access merely because its publisher is the same.
fn trusted_origins(android: Option<&str>) -> Option<Vec<String>> {
    let mut origins = vec![format!("https://{RP}")];
    if let Some(list) = android {
        for origin in list.split(',').map(str::trim) {
            let encoded = origin.strip_prefix("android:apk-key-hash:")?;
            if encoded.len() != 43 || URL_SAFE_NO_PAD.decode(encoded).ok()?.len() != 32 {
                return None;
            }
            origins.push(origin.to_owned());
        }
    }
    Some(origins)
}

// Google Play signing identities for com.friendlyventures.pepper, including
// the prior signing certificate for older devices. An override replaces all.
const OFFICIAL_ANDROID_ORIGINS: Option<&str> = Some(
    "android:apk-key-hash:XnJj8c5nDfWWnNtPdldQuOxFevDuNmBAHhgIYRksPSU,android:apk-key-hash:tek3ECE8jeM8D98KiixInd7wHyqtEMqjmg6SZK53Br0,android:apk-key-hash:uE9u6x639hSO9YhrQDrao5auo5quenUreI3uDvh80fc",
);

static ORIGINS: LazyLock<Option<Vec<String>>> = LazyLock::new(|| {
    let android = std::env::var_os("PEPPER_ANDROID_ORIGINS");
    trusted_origins(match &android {
        Some(value) => Some(value.to_str()?),
        None => OFFICIAL_ANDROID_ORIGINS,
    })
});

fn relying_party() -> Result<Passki> {
    let origins = ORIGINS.as_ref().context("invalid PEPPER_ANDROID_ORIGINS")?;
    Ok(Passki::new(RP, origins, "Pepper"))
}

// The handle is not a credential. It routes a discoverable assertion to one
// archive. The native app also checks the node prefix before sending a proof.
fn handle(node: EndpointId, account: EndpointId) -> [u8; 64] {
    let mut bytes = [0; 64];
    bytes[..32].copy_from_slice(node.as_bytes());
    bytes[32..].copy_from_slice(account.as_bytes());
    bytes
}

enum Challenge {
    Create {
        grant: [u8; 32],
        key: Box<SecretKey>,
        name: String,
        state: RegistrationState,
    },
    Recover(AuthenticationState),
    Delete([u8; 32], AuthenticationState),
    Link(DesktopLink, AuthenticationState),
}

struct DesktopLink {
    device: [u8; 32],
    verifier: [u8; 32],
    label: &'static str,
}

fn link_bytes(value: &str) -> Result<[u8; 32]> {
    ensure!(
        value.len() == 64
            && value
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        Denied::Invalid
    );
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[2 * i..2 * i + 2], 16)?;
    }
    Ok(bytes)
}

#[derive(Default)]
pub(super) struct Challenges {
    sessions: HashMap<Uuid, (Instant, Challenge)>,
    grants: HashMap<[u8; 32], (Instant, DesktopLink)>,
}

impl Challenges {
    fn issue(
        &mut self,
        value: Challenge,
        options: impl serde::Serialize,
        node: EndpointId,
    ) -> Result<Value> {
        self.sessions
            .retain(|_, (expires, _)| *expires > Instant::now());
        // Limit public sign-in work separately so it cannot fill the owner's enrollment slots.
        let kind = std::mem::discriminant(&value);
        ensure!(
            self.sessions
                .values()
                .filter(|(_, c)| std::mem::discriminant(c) == kind)
                .count()
                < 64,
            Denied::Capacity
        );
        let session = Uuid::new_v4();
        self.sessions
            .insert(session, (Instant::now() + LIFETIME, value));
        Ok(json!({"session":session, "nodeId": node, "options":options}))
    }
    fn take(&mut self, session: Uuid) -> Result<Challenge> {
        let (expires, value) = self.sessions.remove(&session).ok_or(Denied::Passkey)?;
        ensure!(expires > Instant::now(), Denied::Passkey);
        Ok(value)
    }

    fn grant_link(&mut self, link: DesktopLink) -> Result<String> {
        let now = Instant::now();
        self.grants.retain(|_, (expires, _)| *expires > now);
        ensure!(self.grants.len() < 32, Denied::Capacity);
        let grant = new_token()?;
        self.grants
            .insert(digest(grant.as_bytes()), (now + LINK_LIFETIME, link));
        Ok(grant)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionFinish {
    session: Uuid,
    credential: Value,
}

impl SessionFinish {
    fn parse<T: serde::de::DeserializeOwned>(self) -> Result<T> {
        ensure!(
            self.credential["type"] == "public-key"
                && self.credential["id"].is_string()
                && self.credential["id"] == self.credential["rawId"],
            Denied::Passkey
        );
        Ok(serde_json::from_value(self.credential).map_err(|_| Denied::Passkey)?)
    }

    fn verify(self, state: RegistrationState) -> Result<StoredPasskey> {
        let credential = self.parse::<RegistrationCredential>()?;
        let stored = relying_party()?
            .finish_passkey_registration(&credential, &state)
            .map_err(|_| Denied::Passkey)?;
        ensure!(
            stored.rk != Some(false) && !stored.credential_id.is_empty(),
            Denied::Passkey
        );
        Ok(stored)
    }
}

pub struct NewAccount {
    pub name: String,
    pub key: SecretKey,
    pub grant: [u8; 32],
    pub credential: StoredPasskey,
}

pub struct Recovery {
    pub id: EndpointId,
    state: AuthenticationState,
    assertion: AuthenticationCredential,
}

fn registration(
    node: EndpointId,
    id: EndpointId,
    name: &str,
) -> Result<(passki::RegistrationChallenge, RegistrationState)> {
    let mut options = RegistrationOptions::default();
    options.timeout = LIFETIME.as_millis() as u64;
    options.user_verification = UserVerificationRequirement::Required;
    options.resident_key = ResidentKeyRequirement::Required;
    let display = format!("Pepper · {name}");
    let label = format!("{display} · {}", &node.to_string()[..8]);
    Ok(
        relying_party()?.start_passkey_registration(
            &handle(node, id),
            &label,
            &display,
            options,
        )?,
    )
}

fn protect(db: &Connection, credential: &StoredPasskey) -> Result<()> {
    let installed = db.execute(
        "INSERT OR IGNORE INTO passkey VALUES(1, ?)",
        [serde_json::to_vec(credential)?],
    )?;
    ensure!(installed == 1, Denied::Registered);
    db.execute("DELETE FROM guest_invites", [])?;
    Ok(())
}

pub(super) fn add_device(db: &Connection, label: &str) -> Result<String> {
    let token = new_token()?;
    db.execute(
        "INSERT INTO devices(id,label,digest) VALUES(?,?,?)",
        params![Uuid::new_v4().to_string(), label, digest(token.as_bytes())],
    )?;
    Ok(token)
}

pub(super) fn queue_owner(db: &Connection, owner: &Person) -> Result<()> {
    insert_contact(db, owner)?;
    db.execute(
        "INSERT INTO pending_owner_contact VALUES (1, ?)",
        [owner.id.to_string()],
    )?;
    Ok(())
}

impl Store {
    pub fn node_id(&self) -> EndpointId {
        self.inviter.as_ref().map_or(self.account.id, |(id, _)| *id)
    }
    pub fn has_passkey(&self) -> Result<bool> {
        Ok(self
            .db
            .query_row("SELECT EXISTS(SELECT 1 FROM passkey)", [], |r| r.get(0))?)
    }
    pub fn configure_registration(&mut self) -> Result<()> {
        // Recovery must remain possible even on registration-closed nodes.
        relying_party()?;
        let read = |key| match std::env::var(key) {
            Ok(s) => Ok(Some(s)),
            Err(std::env::VarError::NotPresent) => Ok(None),
            Err(e) => Err(e),
        };
        self.registration.enabled = read("PEPPER_ALLOW_REGISTRATION")?
            .map(|s| s.parse::<bool>())
            .transpose()
            .map_err(|_| anyhow::anyhow!("PEPPER_ALLOW_REGISTRATION must be true or false"))?
            .unwrap_or(true);
        if !self.registration.enabled {
            return Ok(());
        }
        if let Some(secret) = read("PEPPER_REGISTRATION_PASSWORD")? {
            ensure!(
                !secret.trim().is_empty(),
                "Unset PEPPER_REGISTRATION_PASSWORD or set a non-empty password"
            );
            self.registration.password = Some(PasswordVerifier::new(&secret)?);
        }
        // The published endpoint ID alone is insufficient for enrollment.
        // Keep the reusable QR separate from single-use invitations.
        self.db.execute_batch("CREATE TABLE IF NOT EXISTS node_link (singleton INTEGER PRIMARY KEY CHECK(singleton=1), code TEXT NOT NULL) STRICT;")?;
        self.db.execute(
            "INSERT OR IGNORE INTO node_link VALUES(1,?)",
            [new_token()?],
        )?;
        self.registration.link = self
            .db
            .query_row("SELECT code FROM node_link", [], |r| r.get(0))?;
        Ok(())
    }

    pub fn setup_info(&self) -> Value {
        let mut value =
            json!({"id":self.account.id,"password":self.registration.password.is_some()});
        if self.registration.enabled {
            value["code"] = self.registration.link.clone().into()
        }
        value
    }

    pub fn check_registration(&mut self, code: &str, password: Option<String>) -> Result<()> {
        ensure!(self.registration.enabled, Denied::Closed);
        ensure!(
            self.registration
                .matches_node_link(&digest(code.as_bytes()))
                || self.guest_expiry(code)?.is_some(),
            Denied::Invite
        );
        self.registration.check_password(password)
    }

    pub fn guest_invite(&self) -> Result<Value> {
        ensure!(self.people.is_some() && self.has_passkey()?, Denied::Owner);
        ensure!(self.registration.enabled, Denied::Closed);
        self.issue_invite(86_400_000)
    }
    fn issue_invite(&self, ttl: i64) -> Result<Value> {
        let time = now();
        self.db
            .execute("DELETE FROM guest_invites WHERE expires<=?", [time])?;
        let count: i64 = self
            .db
            .query_row("SELECT COUNT(*) FROM guest_invites", [], |r| r.get(0))?;
        ensure!(count < 32, Denied::Capacity);
        let code = new_token()?;
        let expires = time + ttl;
        self.db.execute(
            "INSERT INTO guest_invites VALUES(?,?)",
            params![digest(code.as_bytes()), expires],
        )?;
        Ok(json!({"id":self.account.id,"code":code,"expiresAt":expires}))
    }
    pub fn guest_expiry(&self, code: &str) -> Result<Option<i64>> {
        Ok(self
            .db
            .query_row(
                "SELECT expires FROM guest_invites WHERE digest=? AND expires>?",
                params![digest(code.as_bytes()), now()],
                |r| r.get(0),
            )
            .optional()?)
    }
    pub fn cancel_guest(&self, code: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM guest_invites WHERE digest=?",
            [digest(code.as_bytes())],
        )?;
        Ok(())
    }
    pub fn consume_guest(&self, grant: [u8; 32]) -> Result<()> {
        ensure!(self.registration.enabled, Denied::Closed);
        if self.registration.matches_node_link(&grant) {
            return Ok(());
        }
        ensure!(
            self.db.execute(
                "DELETE FROM guest_invites WHERE digest=? AND expires>?",
                params![grant, now()]
            )? == 1,
            Denied::Invite
        );
        Ok(())
    }
    pub fn start_guest(&mut self, code: String, name: String) -> Result<Value> {
        ensure!(
            self.registration.enabled && self.people.is_some(),
            Denied::Closed
        );
        let key = if self.has_passkey()? || self.is_deleted()? {
            SecretKey::generate()
        } else {
            self.key.clone()
        };
        let (options, state) = registration(self.account.id, key.public(), &name)?;
        self.challenges.issue(
            Challenge::Create {
                grant: digest(code.as_bytes()),
                key: Box::new(key),
                name,
                state,
            },
            options,
            self.account.id,
        )
    }
    pub fn verify_guest(&mut self, finish: SessionFinish) -> Result<NewAccount> {
        let Challenge::Create {
            grant,
            key,
            name,
            state,
        } = self.challenges.take(finish.session)?
        else {
            return Err(Denied::Passkey.into());
        };
        Ok(NewAccount {
            grant,
            key: *key,
            name,
            credential: finish.verify(state)?,
        })
    }
    // Called only in a private staging directory for a brand new identity.
    pub fn initialize_guest(
        &mut self,
        owner: Option<&Person>,
        credential: &StoredPasskey,
    ) -> Result<String> {
        let tx = self.db.transaction()?;
        protect(&tx, credential)?;
        if let Some(owner) = owner {
            queue_owner(&tx, owner)?;
        }
        let token = add_device(&tx, "Pepper mobile")?;
        tx.commit()?;
        Ok(token)
    }
    pub fn claim_owner(&mut self, account: NewAccount) -> Result<(Person, String)> {
        ensure!(
            !self.is_deleted()?
                && account.key.public() == self.account.id
                && self.registration.matches_node_link(&account.grant),
            Denied::Invite
        );
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        protect(&tx, &account.credential)?;
        tx.execute(
            "UPDATE account SET name=? WHERE singleton=1",
            [&account.name],
        )?;
        let token = add_device(&tx, "Pepper mobile")?;
        tx.commit()?;
        self.account.name = account.name;
        Ok((self.account.clone(), token))
    }
    pub fn start_recovery(&mut self) -> Result<Value> {
        ensure!(self.people.is_some(), Denied::Passkey);
        self.authenticate(Challenge::Recover)
    }
    fn authenticate(
        &mut self,
        purpose: impl FnOnce(AuthenticationState) -> Challenge,
    ) -> Result<Value> {
        let mut options = AuthenticationOptions::default();
        options.user_verification = UserVerificationRequirement::Required;
        options.timeout = LIFETIME.as_millis() as u64;
        let (options, state) = relying_party()?.start_passkey_authentication(&[], options)?;
        self.challenges
            .issue(purpose(state), options, self.node_id())
    }
    pub fn identify(&mut self, finish: SessionFinish) -> Result<Recovery> {
        let Challenge::Recover(state) = self.challenges.take(finish.session)? else {
            return Err(Denied::Passkey.into());
        };
        self.parse_assertion(finish, state)
    }
    fn parse_assertion(
        &self,
        finish: SessionFinish,
        state: AuthenticationState,
    ) -> Result<Recovery> {
        let assertion = finish.parse::<AuthenticationCredential>()?;
        let bytes = Passki::base64_decode(
            assertion
                .response
                .user_handle
                .as_deref()
                .ok_or(Denied::Passkey)?,
        )
        .map_err(|_| Denied::Passkey)?;
        ensure!(
            bytes.len() == 64 && &bytes[..32] == self.node_id().as_bytes(),
            Denied::Passkey
        );
        let id = EndpointId::from_bytes(bytes[32..].try_into().map_err(|_| Denied::Passkey)?)
            .map_err(|_| Denied::Passkey)?;
        Ok(Recovery {
            id,
            state,
            assertion,
        })
    }
    pub fn recover(&mut self, login: Recovery) -> Result<Value> {
        let expected = handle(self.node_id(), self.account.id);
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::verify_assertion(&tx, expected, login)?;
        let token = add_device(&tx, "Recovered phone")?;
        tx.commit()?;
        Ok(json!({"token":token,"account":self.account}))
    }

    fn verify_assertion(tx: &Connection, expected: [u8; 64], login: Recovery) -> Result<()> {
        ensure!(login.id.as_bytes() == &expected[32..], Denied::Passkey);
        let saved: Vec<u8> = tx
            .query_row(
                "SELECT credential FROM passkey WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Denied::Passkey)?;
        let mut key: StoredPasskey = serde_json::from_slice(&saved)?;
        let proof = relying_party()?
            .finish_passkey_authentication(&login.assertion, &login.state, &key)
            .map_err(|_| Denied::Passkey)?;
        ensure!(
            proof.user_handle.as_deref() == Some(expected.as_slice()),
            Denied::Passkey
        );
        key.counter = proof.counter;
        tx.execute(
            "UPDATE passkey SET credential=?",
            [serde_json::to_vec(&key)?],
        )?;
        Ok(())
    }

    pub fn is_deleted(&self) -> Result<bool> {
        Ok(self
            .db
            .query_row("SELECT EXISTS(SELECT 1 FROM retirement)", [], |row| {
                row.get(0)
            })?)
    }

    pub fn start_link(&mut self, token: &str, verifier: &str, platform: &str) -> Result<Value> {
        self.authorize(token)?;
        ensure!(self.has_passkey()?, Denied::Passkey);
        let link = DesktopLink {
            device: digest(token.as_bytes()),
            verifier: link_bytes(verifier)?,
            label: match platform {
                "macos" => "Pepper on macOS",
                "windows" => "Pepper on Windows",
                _ => return Err(Denied::Invalid.into()),
            },
        };
        self.authenticate(|state| Challenge::Link(link, state))
    }

    pub fn finish_link(&mut self, token: &str, finish: SessionFinish) -> Result<Value> {
        self.authorize(token)?;
        let Challenge::Link(link, state) = self.challenges.take(finish.session)? else {
            return Err(Denied::Passkey.into());
        };
        ensure!(link.device == digest(token.as_bytes()), Denied::Passkey);
        let login = self.parse_assertion(finish, state)?;
        let expected = handle(self.node_id(), self.account.id);
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::verify_assertion(&tx, expected, login)?;
        tx.commit()?;
        let grant = self.challenges.grant_link(link)?;
        Ok(json!({"grant":grant}))
    }

    pub fn redeem_link(&mut self, grant: &str, secret: &str) -> Result<Value> {
        let verifier = digest(&link_bytes(secret)?);
        let key = digest(grant.as_bytes());
        let (expires, link) = self.challenges.grants.get(&key).ok_or(Denied::Auth)?;
        ensure!(bool::from(link.verifier.ct_eq(&verifier)), Denied::Auth);

        // Recheck under the write lock in case the CLI revoked the approving
        // device since the assertion. Only successful redemption consumes a grant.
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure!(
            *expires > Instant::now() && Self::authorized_digest(&tx, &link.device)?,
            Denied::Auth
        );
        let token = add_device(&tx, link.label)?;
        tx.commit()?;
        self.challenges.grants.remove(&key);
        Ok(json!({"token":token,"account":self.account}))
    }

    pub fn logout(&mut self, token: &str) -> Result<()> {
        let hash = digest(token.as_bytes());
        ensure!(
            self.db
                .execute("DELETE FROM devices WHERE digest=?", [hash])?
                == 1,
            Denied::Auth
        );
        self.presence_wake().notify_one();
        self.challenges.sessions.retain(|_, (_, challenge)| {
            !matches!(challenge, Challenge::Link(link, _) if link.device == hash)
        });
        self.challenges
            .grants
            .retain(|_, (_, link)| link.device != hash);
        Ok(())
    }

    pub fn start_deletion(&mut self, token: &str) -> Result<Value> {
        self.authorize(token)?;
        ensure!(self.has_passkey()?, Denied::Passkey);
        self.authenticate(|state| Challenge::Delete(digest(token.as_bytes()), state))
    }

    pub fn rename(&mut self, token: &str, name: String) -> Result<String> {
        self.authorize(token)?;
        if self.account.name != name {
            let tx = self.db.transaction()?;
            tx.execute("UPDATE account SET name=? WHERE singleton=1", [&name])?;
            tx.execute(
                "INSERT INTO name_versions VALUES(?,1)
                 ON CONFLICT(id) DO UPDATE SET version=version+1",
                [self.account.id.to_string()],
            )?;
            super::activity::human_profiles::schedule(&tx)?;
            tx.commit()?;
            self.account.name = name;
        }
        Ok(self.account.name.clone())
    }

    // Serialize with registrations so an account cannot join halfway through
    // removing the owner and get paired with a retired identity.
    pub fn delete(&mut self, token: &str, finish: SessionFinish) -> Result<()> {
        self.authorize(token)?;
        let Challenge::Delete(device, state) = self.challenges.take(finish.session)? else {
            return Err(Denied::Passkey.into());
        };
        ensure!(device == digest(token.as_bytes()), Denied::Passkey);
        let login = self.parse_assertion(finish, state)?;
        let expected = handle(self.node_id(), self.account.id);
        self.db.pragma_update(None, "secure_delete", true)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::verify_assertion(&tx, expected, login)?;

        // No second commit between wiping the archive, revoking access and
        // preserving the minimal routing data needed to notify offline peers.
        tx.execute(
            "INSERT INTO deletion_outbox(peer)
            SELECT id FROM peers
            UNION SELECT peer FROM group_contact_requests WHERE expires>?1 AND state!='declined'
            UNION SELECT peer FROM contact_requests WHERE expires>?1
            UNION SELECT peer FROM contact_invites WHERE peer IS NOT NULL AND expires>?1",
            [now()],
        )?;
        tx.execute_batch(
            "
          DELETE FROM receipts;
          DELETE FROM reaction_alerts;
          DELETE FROM request_alerts;
          DELETE FROM messages;
          DELETE FROM forward_submissions;
          DELETE FROM peer_file_progress;
          DELETE FROM devices;
          DELETE FROM chat_pins;
          DELETE FROM composer_drafts;
          DELETE FROM call_history;
          DELETE FROM call_cursor;
          DELETE FROM passkey;
          DELETE FROM portraits;
          DELETE FROM shared_portraits;
          DELETE FROM name_versions;
          DELETE FROM member_names;
          DELETE FROM bios;
          DELETE FROM shared_bios;
          DELETE FROM peers;
          DELETE FROM retired_peers;
          DELETE FROM contact_requests;
          DELETE FROM group_contact_requests;
          DELETE FROM contact_invites;
          DELETE FROM guest_invites;
          DELETE FROM pending_owner_contact;
          UPDATE account SET name='',pins_as_rows=0,hide_forward_sender=0,photo_quality='standard',video_quality='standard',
              news_subscribed=1,news_read_through=0;
        ",
        )?;
        super::large_files::retire(&tx)?;
        tx.execute("INSERT INTO retirement VALUES(1,?)", [now()])?;
        tx.commit()?;
        self.challenges = Challenges::default();
        self.activity = Default::default();
        self.group_activity = Default::default();
        self.presence = Default::default();
        self.account.name.clear();
        Self::maintain_media_db(&self.db);
        // Read locks can defer truncation. The deletion is already committed.
        if self
            .db
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .is_err()
        {
            eprintln!("Archive checkpoint deferred");
        }
        Ok(())
    }

    // Member endpoints remain online briefly to reject stale device tokens.
    // After a week stop trying to reach offline peers, even without an ACK.
    pub fn reap_retirement(&self) -> Result<bool> {
        const WEEK: i64 = 7 * 24 * 60 * 60 * 1000;
        let Some(deleted_at) = self
            .db
            .query_row("SELECT deleted_at FROM retirement", [], |r| {
                r.get::<_, i64>(0)
            })
            .optional()?
        else {
            return Ok(false);
        };
        let age = now().saturating_sub(deleted_at);
        if age >= WEEK {
            self.db.execute("DELETE FROM deletion_outbox", [])?;
        }
        Ok(age >= 600_000
            && !self
                .db
                .query_row("SELECT EXISTS(SELECT 1 FROM deletion_outbox)", [], |r| {
                    r.get::<_, bool>(0)
                })?)
    }
}

impl super::Shared {
    async fn account_authority(
        &self,
        token: String,
    ) -> Result<(EndpointId, crate::node::People, String)> {
        let local = self.clone();
        let (id, root, token) = self
            .run(move |s| {
                s.authorize(&token)?;
                Ok((
                    s.account.id,
                    s.inviter.as_ref().map_or(local, |(_, db)| db.clone()),
                    token,
                ))
            })
            .await?;
        let people = root
            .run(|s| s.people.clone().ok_or_else(|| Denied::Auth.into()))
            .await?;
        Ok((id, people, token))
    }

    pub async fn rename_account(&self, token: String, name: String) -> Result<()> {
        let (id, people, token) = self.account_authority(token).await?;
        people.rename(id, token, name).await
    }

    pub async fn delete_account(&self, token: String, finish: SessionFinish) -> Result<()> {
        let (id, people, token) = self.account_authority(token).await?;
        people.delete(id, token, finish).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registration_passwords_are_salted_and_rate_limited() -> Result<()> {
        let first = PasswordVerifier::new("node pass")?;
        let second = PasswordVerifier::new("node pass")?;
        assert_ne!(first.salt, second.salt);
        assert_ne!(first.hash, second.hash);

        let mut registration = Registration {
            password: Some(first),
            ..Default::default()
        };
        assert!(registration.check_password(Some("wrong".into())).is_err());
        registration.check_password(Some("node pass".into()))?;
        for _ in 1..8 {
            assert!(registration.check_password(Some("wrong".into())).is_err());
        }
        assert!(
            registration
                .check_password(Some("node pass".into()))
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn android_origins_are_explicit_and_reject_malformed_lists() {
        let web = "https://peppermessenger.com";
        assert_eq!(trusted_origins(None).unwrap(), [web]);
        let android = format!("android:apk-key-hash:{}", URL_SAFE_NO_PAD.encode([1; 32]));
        assert_eq!(trusted_origins(Some(&android)).unwrap(), [web, &android]);
        for invalid in [
            "",
            "https://other.example",
            "android:apk-key-hash:AA",
            "android:apk-key-hash:*******************************************",
        ] {
            assert!(trusted_origins(Some(&format!("{android},{invalid}"))).is_none());
        }
    }

    #[test]
    fn contact_and_registration_invitations_are_not_interchangeable() -> Result<()> {
        use crate::store::ContactState::Rejected;

        let dir = tempfile::tempdir()?;
        let mut owner = Store::open(&dir.path().join("owner"), Some("Alex"))?;
        let mut peer = Store::open(&dir.path().join("peer"), Some("Sam"))?;
        owner.registration.enabled = true;
        owner.registration.link = new_token()?;
        let id = owner.account.id;
        let contact = owner.contact_invite()?;
        assert!(owner.check_registration(&contact.code, None).is_err());

        let grant = owner.issue_invite(86_400_000)?;
        let code = grant["code"].as_str().unwrap();
        let setup = owner.registration.link.clone();
        for other in [setup.as_str(), code] {
            peer.request_contact(id, other, "Alex")?;
            let proof = peer.contact_request(id)?.unwrap().proof;
            assert_eq!(
                owner.claim_contact(peer.account.id, proof, "Sam", None)?,
                Rejected
            );
            peer.finish_contact(id, proof, false)?;
        }
        owner.check_registration(code, None)?;
        owner.consume_guest(digest(code.as_bytes()))?;
        assert!(owner.check_registration(code, None).is_err());

        let expired = owner.issue_invite(-1)?;
        let expired = expired["code"].as_str().unwrap();
        assert!(owner.check_registration(expired, None).is_err());
        assert!(owner.consume_guest(digest(expired.as_bytes())).is_err());
        Ok(())
    }

    #[test]
    fn desktop_link_is_single_use_and_only_pending_links_depend_on_phone() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let phone = store.test_device()?;
        let secret = "ab".repeat(32);
        let approved = || DesktopLink {
            device: digest(phone.as_bytes()),
            verifier: digest(&[0xab; 32]),
            label: "Pepper on Windows",
        };
        let grant = store.challenges.grant_link(approved())?;
        assert!(store.redeem_link(&grant, &"cd".repeat(32)).is_err());
        assert!(store.redeem_link(&grant, &secret.to_uppercase()).is_err());
        assert_eq!(store.devices()?.len(), 1);
        let reply = store.redeem_link(&grant, &secret)?;
        let desktop = reply["token"].as_str().unwrap();
        assert_ne!(desktop, phone);
        assert!(store.redeem_link(&grant, &secret).is_err());

        let expired = store.challenges.grant_link(approved())?;
        store
            .challenges
            .grants
            .get_mut(&digest(expired.as_bytes()))
            .unwrap()
            .0 = Instant::now();
        assert!(store.redeem_link(&expired, &secret).is_err());
        let pending = store.challenges.grant_link(approved())?;
        store.logout(&phone)?;
        assert!(store.redeem_link(&pending, &secret).is_err());
        store.authorize(desktop)?;
        assert_eq!(store.devices()?.len(), 1);
        Ok(())
    }
}
