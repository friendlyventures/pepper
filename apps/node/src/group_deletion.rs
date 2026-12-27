//! A signed stream cannot drop positions. Sign a compact header committing to
//! the payload so a peer can still verify the chain after the bytes are gone.
//! Old posts signed the entire body. Their replacement header must additionally
//! be attested by the author or moderator in the signed delete command.
use super::*;
use crate::protocol::group_v2::PAYLOAD_HEADER as HEADER;
use changes::Change;

impl Post {
    pub(super) fn target(&self) -> Option<MessageRef> {
        let id = match &self.kind {
            Kind::Message | Kind::BotNotice { .. } | Kind::Forward { .. } => self.id,
            Kind::BotReply { bot } | Kind::BotPost { bot } => {
                return Some(MessageRef {
                    sender: *bot,
                    id: self.id,
                });
            }
            Kind::Change(Change::Card { id, .. } | Change::Edit { id, .. }) => *id,
            Kind::Change(Change::Reaction { target, .. }) | Kind::Redacted { target, .. } => {
                return Some(*target);
            }
            _ => return None,
        };
        Some(MessageRef {
            sender: self.author,
            id,
        })
    }

    fn header(&self, target: MessageRef, hash: Hash, legacy: bool) -> Self {
        Self {
            bot_access: None,
            body: String::new(),
            photo: None,
            reply: None,
            kind: Kind::Redacted {
                target,
                digest: hash,
                legacy,
            },
            ..*self
        }
    }

    pub(super) fn signed(self, key: &SecretKey) -> Result<Signed<Post>> {
        let Some(target) = self.target() else {
            return Signed::new(key, POST, self);
        };
        let header = self.header(target, digest(&serde_json::to_vec(&self)?), false);
        let signature = Signed::new(key, HEADER, header)?.signature;
        Ok(Signed {
            data: self,
            signature,
        })
    }
}

impl Signed<Post> {
    // Return the signed header and the permanent stream digest. A legacy
    // post keeps its old chain position even after its wire is replaced.
    pub(super) fn checked(&self, wire: &[u8]) -> Result<(Hash, Option<Self>)> {
        let p = &self.data;
        let Some(target) = p.target() else {
            self.verify(p.author, POST)?;
            return Ok((digest(wire), None));
        };
        if let Kind::Redacted {
            digest: hash,
            legacy,
            ..
        } = p.kind
        {
            ensure!(p.body.is_empty() && p.photo.is_none() && p.reply.is_none());
            if !legacy {
                self.verify(p.author, HEADER)?;
            }
            return Ok((if legacy { hash } else { digest(wire) }, None));
        }
        let mut stub = Signed {
            data: p.header(target, digest(&serde_json::to_vec(p)?), false),
            signature: self.signature,
        };
        let hash = if self.verify(p.author, POST).is_ok() {
            let hash = digest(wire);
            stub.data = p.header(target, hash, true);
            hash
        } else {
            stub.verify(p.author, HEADER)?;
            digest(&serde_json::to_vec(&stub)?)
        };
        Ok((hash, Some(stub)))
    }
}

fn legacy_attestation(stub: &Signed<Post>) -> Result<Hash> {
    Ok(digest(&serde_json::to_vec(stub)?))
}

fn attestations(db: &Connection, g: &str, target: MessageRef) -> Result<Vec<Hash>> {
    let mut result = vec![];
    for stub in replacements(db, g, target)? {
        if stub.data.author == target.sender
            && matches!(stub.data.kind, Kind::Redacted { legacy: true, .. })
        {
            result.push(legacy_attestation(&stub)?);
        }
    }
    Ok(result)
}

fn replacements(db: &Connection, g: &str, target: MessageRef) -> Result<Vec<Signed<Post>>> {
    let mut q = db.prepare_cached(
        "SELECT wire FROM group_payloads i JOIN group_posts p USING(group_id,grant,seq)
          WHERE i.group_id=? AND i.sender=? AND i.id=?",
    )?;
    let mut rows = q.query(params![g, target.sender.to_string(), target.id.to_string()])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        let post = attachments::restore(db, g, r.get_ref(0)?.as_blob()?)?;
        if let (_, Some(stub)) = post.checked(&serde_json::to_vec(&post)?)? {
            result.push(stub);
        }
    }
    Ok(result)
}

pub(super) fn proofs(
    db: &Connection,
    g: &str,
    target: MessageRef,
) -> Result<Option<Vec<Signed<Post>>>> {
    let stored: Option<Option<Vec<u8>>> = db
        .query_row(
            "SELECT proof FROM group_deletions WHERE group_id=? AND sender=? AND id=?",
            params![g, target.sender.to_string(), target.id.to_string()],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match stored {
        None => None,
        Some(None) => Some(vec![]),
        Some(Some(bytes)) => Some(serde_json::from_slice(&bytes)?),
    })
}

pub(super) fn covered(stub: &Signed<Post>, command: &Signed<Post>) -> Result<bool> {
    let Kind::Delete { target, legacy } = &command.data.kind else {
        bail!("invalid deletion")
    };
    if stub.data.target() != Some(*target) {
        return Ok(false);
    }
    Ok(
        !matches!(stub.data.kind, Kind::Redacted { legacy: true, .. })
            || (stub.data.author == target.sender && legacy.contains(&legacy_attestation(stub)?)),
    )
}

impl Store {
    pub(crate) fn group_delete(&self, g: &str, target: MessageRef, everyone: bool) -> Result<()> {
        self.joined(g)?;
        if everyone {
            ensure!(
                target.sender == self.account.id || key_creator(g)? == self.account.id,
                Denied::Unknown
            );
        }
        if let Some(prior) = proofs(&self.db, g, target)? {
            if !everyone || !prior.is_empty() {
                return Ok(());
            }
        } else {
            ensure!(self.db.query_row("SELECT EXISTS(SELECT 1 FROM group_messages WHERE group_id=? AND sender=? AND id=?)",
                params![g,target.sender.to_string(),target.id.to_string()],|r|r.get::<_,bool>(0))?,Denied::Invalid);
        }
        if everyone {
            let legacy = attestations(&self.db, g, target)?;
            self.submit_post(
                g,
                Uuid::new_v4(),
                "",
                None,
                None,
                Kind::Delete { target, legacy },
            )
        } else {
            let tx = self.db.unchecked_transaction()?;
            self.erase_group(g, target, None)?;
            tx.commit()?;
            Ok(())
        }
    }

    // An edit signed on an older client can race a moderator's delete.
    // Only the author or moderator may witness that missing stream entry.
    // Issue the additional proof as an ordinary durable stream operation.
    pub(super) fn attest_late(&self, g: &str, posts: &[Signed<Post>]) -> Result<()> {
        let moderator = self.account.id == key_creator(g)?;
        let mut seen = HashSet::new();
        for post in posts {
            let target = match post.data.kind {
                Kind::Delete { target, .. } => target,
                Kind::Change(Change::Edit { id, .. } | Change::Card { id, .. }) => MessageRef {
                    sender: post.data.author,
                    id,
                },
                _ => continue,
            };
            if !(moderator || self.account.id == target.sender)
                || !seen.insert((target.sender, target.id))
            {
                continue;
            }
            if proofs(&self.db, g, target)?.is_none_or(|evidence| evidence.is_empty()) {
                continue;
            }
            let legacy = attestations(&self.db, g, target)?;
            if !legacy.is_empty() {
                self.author_post(
                    g,
                    Uuid::new_v4(),
                    (String::new(), vec![]),
                    None,
                    None,
                    Kind::Delete { target, legacy },
                )?;
            }
        }
        Ok(())
    }

    // A delete and its target can come from independent streams. Supply the
    // original signed command alongside a redacted prefix for a late joiner.
    pub(super) fn accept_delete(&self, g: &str, command: &Signed<Post>) -> Result<()> {
        let p = &command.data;
        let Kind::Delete { target, .. } = &p.kind else {
            bail!("invalid deletion")
        };
        ensure!(p.author == target.sender || p.author == key_creator(g)?);
        ensure!(p.body.is_empty() && p.photo.is_none() && p.reply.is_none() && p.sequence > 0);
        command.verify(p.author, POST)?;
        self.post_roster(g, p)?;
        // Independent forwarding may precede the command stream. Reject
        // a conflicting prefix or a fork at any position we already know.
        let grant = p.grant.to_string();
        ensure!(p.sequence != 1 || p.previous == [0; 32]);
        ensure!(!self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_posts WHERE group_id=?1 AND grant=?2
                AND ((seq=?3-1 AND digest!=?4) OR (seq=?3 AND digest!=?5)))",
            params![
                g,
                grant,
                p.sequence,
                p.previous,
                digest(&serde_json::to_vec(command)?)
            ],
            |r| r.get::<_, bool>(0)
        )?);
        self.erase_group(g, *target, Some(command))
    }

    fn erase_group(
        &self,
        g: &str,
        target: MessageRef,
        command: Option<&Signed<Post>>,
    ) -> Result<()> {
        let db = &self.db;
        let sender = target.sender.to_string();
        let id = target.id.to_string();
        let mut evidence = proofs(db, g, target)?.unwrap_or_default();
        if let Some(command) = command {
            // Each author and moderator can have seen different edits when
            // deleting concurrently. Never replace one witness with another.
            let Kind::Delete { legacy, .. } = &command.data.kind else {
                bail!("invalid deletion")
            };
            if !evidence.is_empty()
                && legacy.iter().all(|h| {
                    evidence.iter().any(|other|
                matches!(&other.data.kind,Kind::Delete{legacy:known,..} if known.contains(h)))
                })
            {
                return Ok(());
            }
            evidence.push(command.clone());
            for stub in replacements(db, g, target)? {
                if covered(&stub, command)? {
                    db.execute(
                        "UPDATE group_posts SET wire=? WHERE group_id=? AND grant=? AND seq=?",
                        params![
                            serde_json::to_vec(&stub)?,
                            g,
                            stub.data.grant.to_string(),
                            stub.data.sequence
                        ],
                    )?;
                    db.execute(
                        "DELETE FROM group_mentions WHERE group_id=? AND author=? AND operation=?",
                        params![
                            g,
                            stub.data.author.to_string(),
                            stub.data.operation.to_string()
                        ],
                    )?;
                    db.execute(
                        "DELETE FROM group_media WHERE group_id=? AND grant=? AND seq=?",
                        params![g, stub.data.grant.to_string(), stub.data.sequence],
                    )?;
                }
            }
        }
        let wire = command.map(|_| serde_json::to_vec(&evidence)).transpose()?;
        db.execute("INSERT INTO group_deletions(cursor,group_id,sender,id,operation,proof)
           SELECT cursor+1,?1,?2,?3,(SELECT operation FROM group_messages WHERE group_id=?1 AND sender=?2 AND id=?3),?4
           FROM group_high WHERE true ON CONFLICT(group_id,sender,id) DO UPDATE SET proof=excluded.proof",
           params![g,sender,id,wire])?;
        db.execute(
            // Only the creator retains its signed edit source after a private hide.
            // A global tombstone always purges it along with the original.
            "DELETE FROM group_changes WHERE group_id=? AND sender=? AND id=?
             AND (kind!='bot-edit' OR ?)",
            params![
                g,
                sender,
                id,
                command.is_some() || self.account.id != key_creator(g)?
            ],
        )?;
        let unread:Option<bool>=db.query_row("DELETE FROM group_messages WHERE group_id=? AND sender=? AND id=? RETURNING unread",
            params![g,sender,id],|r|r.get(0)).optional()?;
        let removed = target.sender == self.account.id
            && db.execute(
                "DELETE FROM reaction_alerts WHERE peer=?1 AND message IN (?2,'caption:'||?2)",
                params![g, id],
            )? > 0;
        if unread == Some(true) || removed {
            push::queue_refresh(db, now())?;
        }
        Ok(())
    }

    // Select the bytes retained for peer repair and whether to suppress
    // projection. A private delete cannot affect any other account.
    pub(super) fn filter_payload(
        &self,
        g: &str,
        signed: &Signed<Post>,
        stub: Option<Signed<Post>>,
    ) -> Result<(bool, Option<Vec<u8>>)> {
        let p = &signed.data;
        let Some(target) = p.target() else {
            return Ok((false, None));
        };
        let mut replacement = None;
        let removed = proofs(&self.db, g, target)?;
        if let Some(evidence) = &removed {
            let candidate = stub.as_ref().unwrap_or(signed);
            let mut verified = false;
            for command in evidence {
                if covered(candidate, command)? {
                    verified = true;
                    if stub.is_some() {
                        replacement = Some(serde_json::to_vec(candidate)?);
                    }
                    break;
                }
            }
            ensure!(verified || stub.is_some(), "unattested replacement");
        } else {
            ensure!(stub.is_some(), "missing delete proof");
        }
        if removed.is_some()
            && p.author == self.account.id
            && p.id == target.id
            && p.author == target.sender
        {
            self.db.execute(
                "UPDATE group_deletions SET operation=?1,cursor=(SELECT cursor+1 FROM group_high)
                WHERE group_id=?2 AND sender=?3 AND id=?4 AND operation IS NULL",
                params![
                    p.operation.to_string(),
                    g,
                    p.author.to_string(),
                    p.id.to_string()
                ],
            )?;
        }
        Ok((removed.is_some(), replacement))
    }
}
