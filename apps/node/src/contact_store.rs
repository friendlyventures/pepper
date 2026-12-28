use super::{Denied, Store, digest, new_token, now, valid_name};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use iroh::EndpointId;
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;

pub(super) const SCHEMA: &str = "
    -- Record the first confirmed connection on this home node for both sides
    -- of link and group requests. Existing contacts have no known start time.
    CREATE TABLE IF NOT EXISTS peer_connections (
        peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE,
        connected_at INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS peer_connected AFTER INSERT ON peers BEGIN
        INSERT INTO peer_connections(peer,connected_at)
        VALUES(NEW.id, CAST(round(unixepoch('subsec') * 1000) AS INTEGER));
    END;
    CREATE TABLE IF NOT EXISTS contact_invites (
        digest BLOB PRIMARY KEY,
        expires INTEGER NOT NULL,
        peer TEXT UNIQUE,
        name TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS contact_requests (
        peer TEXT PRIMARY KEY,
        proof BLOB NOT NULL,
        name TEXT NOT NULL,
        expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS contact_invite_guards (
        invite BLOB PRIMARY KEY REFERENCES contact_invites(digest) ON DELETE CASCADE,
        verifier BLOB NOT NULL,
        failures INTEGER NOT NULL DEFAULT 0,
        retry_after INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS contact_request_guards (
        peer TEXT PRIMARY KEY REFERENCES contact_requests(peer) ON DELETE CASCADE,
        lookup BLOB NOT NULL
    ) STRICT;";

pub(super) const DAY: i64 = 24 * 60 * 60 * 1000;
pub(super) const LIMIT: i64 = 32;
const MAX_FAILURES: i64 = 5;
const COOLDOWN: i64 = 15 * 60 * 1000;

pub(super) fn check_request_capacity(db: &rusqlite::Connection, time: i64) -> Result<()> {
    let count: i64 = db.query_row(
        "SELECT count(*)+(SELECT count(*) FROM contact_requests WHERE expires>?1)
         FROM group_contact_requests WHERE state IN ('queued','sent') AND expires>?1",
        [time],
        |r| r.get(0),
    )?;
    ensure!(count < LIMIT, Denied::ContactLimit);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactInvite {
    pub code: String,
    pub expires_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteSummary {
    pub id: String,
    pub expires_at: i64,
    pub protected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claimed_by: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContactState {
    Pending,
    Approved,
    Rejected,
}

// Never forward a raw pasted secret to another node. This proof is specific
// to the destination and cannot be used as a pairing code or device token.
fn proof(target: EndpointId, code: &str) -> [u8; 32] {
    digest(format!("pepper/contact/1:{target}:{code}").as_bytes())
}

// A protected link's lookup is never a valid proof, even on a node
// rolled back to a version that only knows unprotected invitations.
fn protected_key(lookup: &[u8; 32]) -> [u8; 32] {
    digest(&[b"pepper/contact/guard:".as_slice(), lookup].concat())
}

fn protected_proof(target: EndpointId, code: &str, pin: &str) -> [u8; 32] {
    digest(format!("pepper/contact/pin:{target}:{code}:{pin}").as_bytes())
}

fn random_pin() -> Result<String> {
    // Reject the incomplete final range to keep all six-digit codes equiprobable.
    loop {
        let n = getrandom::u32().map_err(|_| anyhow::anyhow!("no entropy"))?;
        if n < (u32::MAX / 1_000_000) * 1_000_000 {
            return Ok(format!("{:06}", n % 1_000_000));
        }
    }
}

impl Store {
    pub fn contact_invite(&mut self) -> Result<ContactInvite> {
        self.create_contact_invite(None)
    }

    pub fn protected_contact_invite(&mut self) -> Result<ContactInvite> {
        self.create_contact_invite(Some(random_pin()?))
    }

    fn create_contact_invite(&mut self, pin: Option<String>) -> Result<ContactInvite> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let time = now();
        tx.execute("DELETE FROM contact_invites WHERE expires<=?", [time])?;
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM contact_invites", [], |r| r.get(0))?;
        ensure!(count < LIMIT, Denied::ContactLimit);
        let code = new_token()?;
        let expires_at = time + DAY;
        let lookup = proof(self.account.id, &code);
        let key = if pin.is_some() {
            protected_key(&lookup)
        } else {
            digest(&lookup)
        };
        tx.execute(
            "INSERT INTO contact_invites(digest,expires) VALUES(?,?)",
            params![key, expires_at],
        )?;
        if let Some(pin) = &pin {
            let verifier = digest(&protected_proof(self.account.id, &code, pin));
            tx.execute(
                "INSERT INTO contact_invite_guards(invite,verifier) VALUES(?,?)",
                params![key, verifier],
            )?;
        }
        tx.commit()?;
        Ok(ContactInvite {
            code,
            expires_at,
            id: pin.as_ref().map(|_| URL_SAFE_NO_PAD.encode(key)),
            pin,
        })
    }

    pub fn contact_invites(&self) -> Result<Vec<InviteSummary>> {
        let mut stmt = self.db.prepare(
            "SELECT i.digest,i.expires,g.invite IS NOT NULL,i.name FROM contact_invites i
             LEFT JOIN contact_invite_guards g ON g.invite=i.digest
             WHERE i.expires>? AND (i.peer IS NULL OR i.peer NOT IN (SELECT id FROM peers))
             ORDER BY i.expires DESC,i.rowid DESC",
        )?;
        let rows = stmt.query_map([now()], |r| {
            Ok(InviteSummary {
                id: URL_SAFE_NO_PAD.encode(r.get::<_, [u8; 32]>(0)?),
                expires_at: r.get(1)?,
                protected: r.get(2)?,
                claimed_by: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn revoke_contact_invite(&self, id: &str) -> Result<()> {
        ensure!(id.len() == 43, Denied::Contact);
        let key = URL_SAFE_NO_PAD.decode(id).map_err(|_| Denied::Contact)?;
        // Safe to retry. An accepted contact still needs its original
        // decision when reconnecting, and cannot be revoked from this page.
        self.db.execute(
            "DELETE FROM contact_invites WHERE digest=? AND (peer IS NULL OR peer NOT IN (SELECT id FROM peers))",
            [key])?;
        Ok(())
    }

    pub fn request_contact(&mut self, peer: EndpointId, code: &str, name: &str) -> Result<()> {
        self.queue_contact(peer, code, name, None)
    }

    pub fn request_protected_contact(
        &mut self,
        peer: EndpointId,
        code: &str,
        name: &str,
        pin: &str,
    ) -> Result<()> {
        ensure!(
            pin.len() == 6 && pin.bytes().all(|c| c.is_ascii_digit()),
            Denied::Contact
        );
        self.queue_contact(peer, code, name, Some(pin))
    }

    fn queue_contact(
        &mut self,
        peer: EndpointId,
        code: &str,
        name: &str,
        pin: Option<&str>,
    ) -> Result<()> {
        ensure!(
            peer != self.account.id
                && !self.retired(peer)?
                && !self.is_bot(peer)?
                && valid_name(name)
                && code.len() == 43
                && URL_SAFE_NO_PAD.decode(code).is_ok(),
            Denied::Contact
        );
        let lookup = proof(peer, code);
        let proof = pin.map_or(lookup, |pin| protected_proof(peer, code, pin));
        let id = peer.to_string();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let time = now();
        tx.execute("DELETE FROM contact_requests WHERE expires<=?", [time])?;
        let existing: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)
             OR EXISTS(SELECT 1 FROM group_contact_requests WHERE peer=?1 AND expires>?2 AND state!='declined')
             OR EXISTS(SELECT 1 FROM contact_invites WHERE peer=?1 AND expires>?2)",
            params![id, time],
            |r| r.get(0),
        )?;
        ensure!(!existing, Denied::Contact);
        let previous: Option<[u8; 32]> = tx
            .query_row(
                "SELECT proof FROM contact_requests WHERE peer=?",
                [&id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(previous) = previous {
            // A device retry may repeat a submission but cannot extend its TTL.
            ensure!(previous == proof, Denied::Contact);
        } else {
            check_request_capacity(&tx, time)?;
            tx.execute(
                "INSERT INTO contact_requests VALUES(?,?,?,?)",
                params![id, proof, name, time + DAY],
            )?;
            if pin.is_some() {
                tx.execute(
                    "INSERT INTO contact_request_guards(peer,lookup) VALUES(?,?)",
                    params![id, lookup],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    // The sender is the authenticated endpoint from the handshake. The name
    // is a label only, fixed on first claim so polling cannot change it.
    pub fn claim_contact(
        &mut self,
        remote: EndpointId,
        proof: [u8; 32],
        name: &str,
        lookup: Option<[u8; 32]>,
    ) -> Result<ContactState> {
        use ContactState::*;
        if remote == self.account.id
            || !valid_name(name)
            || self.retired(remote)?
            || self.is_bot(remote)?
        {
            return Ok(Rejected);
        }
        let key = lookup
            .as_ref()
            .map_or_else(|| digest(&proof), protected_key);
        let id = remote.to_string();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let time = now();
        let owner: Option<Option<String>> = tx
            .query_row(
                "SELECT peer FROM contact_invites WHERE digest=? AND expires>?",
                params![key, time],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Ok(Rejected);
        };
        if owner.as_ref().is_some_and(|owner| owner != &id) {
            return Ok(Rejected);
        }
        if lookup.is_some() {
            let guard: Option<([u8;32], i64, i64)> = tx.query_row(
                "SELECT verifier,failures,retry_after FROM contact_invite_guards WHERE invite=?",
                [key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
            let Some((expected, failures, retry_after)) = guard else {
                return Ok(Rejected);
            };
            if retry_after > time {
                return Ok(Rejected);
            }
            if !bool::from(expected.ct_eq(&digest(&proof))) {
                // Share one persistent budget across remote identities. Bad
                // guesses cannot cancel a claimed request or delay approval.
                if owner.is_none() {
                    let failed = failures + 1;
                    let retry = if failed >= MAX_FAILURES {
                        time + COOLDOWN
                    } else {
                        0
                    };
                    tx.execute(
                        "UPDATE contact_invite_guards SET failures=?,retry_after=? WHERE invite=?",
                        params![failed % MAX_FAILURES, retry, key],
                    )?;
                    tx.commit()?;
                }
                return Ok(Rejected);
            }
        }
        let trusted: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?)",
            [&id],
            |r| r.get(0),
        )?;
        if owner.is_some() {
            return Ok(if trusted { Approved } else { Pending });
        }
        if trusted {
            return Ok(Rejected);
        }
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_contact_requests
             WHERE peer=? AND expires>? AND state!='declined')",
            params![id, time],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(Rejected);
        }
        tx.execute("DELETE FROM contact_invites WHERE expires<=?", [time])?;
        // UNIQUE(peer) prevents two concurrent approvals for one identity.
        let changed = tx.execute(
            "UPDATE OR IGNORE contact_invites SET peer=?,name=? WHERE digest=? AND peer IS NULL",
            params![id, name, key],
        )?;
        if changed == 1 {
            super::push::request(&tx, &id, time)?;
        }
        tx.commit()?;
        if changed == 1 {
            self.notify_devices();
            Ok(Pending)
        } else {
            Ok(Rejected)
        }
    }

    pub fn respond_contact(&mut self, peer: EndpointId, approve: bool) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let time = now();
        let id = peer.to_string();
        if super::group_contacts::respond(&tx, &id, approve, time)? {
            tx.commit()?;
            return Ok(());
        }
        let name: String = tx.query_row(
            "SELECT name FROM contact_invites WHERE peer=? AND expires>? AND peer NOT IN (SELECT id FROM peers)",
            params![id, time], |r| r.get(0)).optional()?.ok_or(Denied::Contact)?;
        if approve {
            tx.execute("INSERT INTO peers VALUES(?,?)", params![id, name])?;
            // A claim made just before expiry can still retrieve the decision
            // after a disconnect. Only the original endpoint can poll it.
            tx.execute(
                "UPDATE contact_invites SET expires=? WHERE peer=?",
                params![time + DAY, id],
            )?;
        } else {
            tx.execute("DELETE FROM contact_invites WHERE peer=?", [&id])?;
        }
        // Honor the local decision even when invitations crossed in flight.
        tx.execute("DELETE FROM contact_requests WHERE peer=?", [&id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn contact_targets(&self) -> Result<Vec<EndpointId>> {
        let mut stmt = self.db.prepare(
            "SELECT peer FROM contact_requests WHERE expires>?1 AND peer NOT IN (SELECT id FROM peers)
             UNION ALL SELECT peer FROM group_contact_requests WHERE state IN ('queued','sent')
             AND expires>?1 AND peer NOT IN (SELECT id FROM peers)")?;
        let rows = stmt.query_map([now()], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(r?.parse()?)).collect()
    }

    pub fn contact_request(&self, peer: EndpointId) -> Result<Option<crate::contact::Claim>> {
        Ok(self.db.query_row(
            "SELECT proof,lookup FROM contact_requests LEFT JOIN contact_request_guards USING(peer)
             WHERE peer=? AND expires>? AND peer NOT IN (SELECT id FROM peers)",
            params![peer.to_string(), now()], |r| Ok(crate::contact::Claim {
                proof: r.get(0)?, lookup: r.get(1)?, name: self.account.name.clone()
            })).optional()?)
    }

    pub fn finish_contact(
        &mut self,
        peer: EndpointId,
        proof: [u8; 32],
        approved: bool,
    ) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = peer.to_string();
        // A delayed response must never approve a replacement or stale request.
        let label: Option<String> = tx.query_row(
            "DELETE FROM contact_requests WHERE peer=? AND proof=? AND expires>? RETURNING name",
            params![id, proof, now()], |r| r.get(0)).optional()?;
        if approved && let Some(name) = label {
            tx.execute("INSERT OR IGNORE INTO peers VALUES(?,?)", params![id, name])?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ContactState::*;
    use iroh::SecretKey;

    #[test]
    fn connection_time_syncs_on_approval_without_messages_or_bumping_old_contacts() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("owner");
        let mut owner = Store::open(&path, Some("Alice"))?;
        let (phone, desktop) = (owner.test_device()?, owner.test_device()?);
        let mut requestor = Store::open(&dir.path().join("peer"), Some("Bob"))?;
        let (alice, bob) = (owner.account.id, requestor.account.id);
        let invite = owner.contact_invite()?;
        requestor.request_contact(alice, &invite.code, "Alice")?;
        let proof = requestor.contact_request(alice)?.unwrap().proof;
        assert_eq!(owner.claim_contact(bob, proof, "Bob", None)?, Pending);
        let before = owner.sync_device(&phone, 0)?;
        assert!(before.contacts.is_empty() && requestor.sync(0)?.contacts.is_empty());

        let approval = now();
        owner.respond_contact(bob, true)?;
        let page = owner.sync_device(&phone, before.cursor)?;
        assert!(page.messages.is_empty() && page.unread_count == 0);
        let connected = serde_json::to_value(&page.contacts[0])?["connectedAt"]
            .as_i64()
            .unwrap();
        assert!((approval..=now()).contains(&connected));
        owner.peer(bob, "Robert")?;
        drop(owner);
        let owner = Store::open(&path, None)?;
        let resumed = owner.sync_device(&desktop, before.cursor)?;
        assert_eq!(resumed.contacts[0].connected_at, Some(connected));

        requestor.finish_contact(alice, proof, true)?;
        let first = requestor.sync(0)?.contacts[0].connected_at.unwrap();
        assert!(first >= approval);
        requestor.finish_contact(alice, proof, true)?;
        assert_eq!(requestor.sync(0)?.contacts[0].connected_at, Some(first));

        // Upgrade an archive with no connection times. Never guess them at startup.
        owner
            .db
            .execute_batch("DROP TRIGGER peer_connected; DROP TABLE peer_connections;")?;
        drop(owner);
        let upgraded = Store::open(&path, None)?;
        let old = upgraded.sync_device(&phone, before.cursor)?;
        assert_eq!(old.contacts[0].id, bob);
        assert!(
            serde_json::to_value(&old.contacts[0])?
                .get("connectedAt")
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn contact_pin_budget_survives_restart_and_only_blocks_one_invite() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("owner");
        let mut db = Store::open(&path, Some("Alice"))?;
        let device = db.test_device()?;
        let peer = SecretKey::generate().public();
        // Simulate upgrading a node with an outstanding ordinary invitation.
        let ordinary = db.contact_invite()?;
        db.db.execute_batch(
            "DROP TABLE contact_invite_guards; DROP TABLE contact_request_guards;",
        )?;
        drop(db);
        let mut db = Store::open(&path, None)?;
        let secret = db.create_contact_invite(Some("001234".into()))?;
        let lookup = proof(db.account.id, &secret.code);
        let correct = protected_proof(db.account.id, &secret.code, "001234");
        let wake = db.subscribe(&device)?;
        assert_eq!(db.claim_contact(peer, lookup, "Bob", None)?, Rejected);
        assert_eq!(db.claim_contact(peer, correct, "Bob", None)?, Rejected);
        for _ in 0..MAX_FAILURES {
            let random = SecretKey::generate().public();
            assert_eq!(
                db.claim_contact(random, [0; 32], "Unknown", Some(lookup))?,
                Rejected
            );
        }
        assert!(!wake.has_changed()?);
        drop(db);
        let mut db = Store::open(&path, None)?;
        let before = db.db.total_changes();
        assert_eq!(
            db.claim_contact(peer, correct, "Bob", Some(lookup))?,
            Rejected
        );
        assert_eq!(db.db.total_changes(), before);
        assert!(db.sync(0)?.incoming.is_empty());
        let alt = SecretKey::generate().public();
        assert_eq!(
            db.claim_contact(alt, proof(db.account.id, &ordinary.code), "Sam", None)?,
            Pending
        );
        db.db
            .execute("UPDATE contact_invite_guards SET retry_after=0", [])?;
        assert_eq!(
            db.claim_contact(peer, correct, "Bob", Some(lookup))?,
            Pending
        );
        assert_eq!(db.sync(0)?.incoming.len(), 2);
        Ok(())
    }

    #[test]
    fn contact_protected_claim_is_exclusive_and_revocation_survives_restart() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("owner");
        let mut db = Store::open(&path, Some("Alice"))?;
        let target = db.account.id;
        let invite = db.protected_contact_invite()?;
        let guard = invite.id.unwrap();
        let mut requester = Store::open(&dir.path().join("one"), Some("Bob"))?;
        let first = requester.account.id;
        requester.request_protected_contact(
            target,
            &invite.code,
            "Alice",
            invite.pin.as_ref().unwrap(),
        )?;
        drop(requester);
        let requester = Store::open(&dir.path().join("one"), None)?;
        let claim = requester.contact_request(target)?.unwrap();
        let second = SecretKey::generate().public();
        let mut other = Store::open(&path, None)?;
        let (a, b) = std::thread::scope(|scope| {
            let ready = std::sync::Arc::new(std::sync::Barrier::new(2));
            let wait = ready.clone();
            let worker = scope.spawn(move || {
                wait.wait();
                other.claim_contact(second, claim.proof, "Sam", claim.lookup)
            });
            ready.wait();
            (
                db.claim_contact(first, claim.proof, "Bob", claim.lookup),
                worker.join().unwrap(),
            )
        });
        let winner = match (a?, b?) {
            (Pending, Rejected) => first,
            (Rejected, Pending) => second,
            states => panic!("Unexpected claim outcomes {states:?}"),
        };
        assert_eq!(db.sync(0)?.incoming.len(), 1);
        db.revoke_contact_invite(&guard)?;
        drop(db);
        let mut db = Store::open(&path, None)?;
        assert!(db.respond_contact(winner, true).is_err());
        assert_eq!(
            db.claim_contact(winner, claim.proof, "Retry", claim.lookup)?,
            Rejected
        );
        assert!(db.contact_invites()?.is_empty());
        assert!(db.sync(0)?.incoming.is_empty());
        Ok(())
    }
}
