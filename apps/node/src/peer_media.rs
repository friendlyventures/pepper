//! Evidence from routine authenticated sync, scoped to this account's archive.
//! Version is diagnostic only. Only explicit format flags permit offline sends.
use super::*;
use crate::device::updates::MediaWrites;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS peer_media(
 peer TEXT PRIMARY KEY, version TEXT NOT NULL, observed INTEGER NOT NULL,
 png INTEGER NOT NULL, extended INTEGER NOT NULL, paired INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS forget_media_contact AFTER DELETE ON peers BEGIN
 DELETE FROM peer_media WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_media_member AFTER DELETE ON group_members BEGIN
 DELETE FROM peer_media WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_media_retired AFTER INSERT ON retired_peers BEGIN
 DELETE FROM peer_media WHERE peer=NEW.id;
END;";

#[derive(Serialize, Deserialize)]
pub(crate) struct MediaSupport {
    pub version: String,
    pub png: bool,
    pub extended: bool,
    pub paired: bool,
}

impl MediaSupport {
    pub(crate) fn local() -> Self {
        let writes = MediaWrites::current();
        Self {
            version: env!("CARGO_PKG_VERSION").into(),
            png: true,
            extended: writes >= MediaWrites::Extended,
            paired: writes >= MediaWrites::Paired,
        }
    }

    fn valid(&self) -> bool {
        let parts = self.version.split('.');
        self.version.len() <= 32
            && parts.clone().count() == 3
            && parts
                .clone()
                .all(|p| p.parse::<u32>().is_ok_and(|n| n.to_string() == p))
    }
}

// Refresh at most hourly when nothing changes. Do not turn each normal group
// poll into a write. Expire evidence if the clock goes backwards, too.
const HOUR: i64 = 3_600_000;

impl Store {
    pub(crate) fn observe_media(&self, id: EndpointId, info: Option<MediaSupport>) -> Result<()> {
        let peer = id.to_string();
        let Some(info) = info.filter(MediaSupport::valid) else {
            self.db
                .execute("DELETE FROM peer_media WHERE peer=?", [peer])?;
            return Ok(());
        };
        let t = now();
        self.db.execute(
            "INSERT INTO peer_media(peer,version,observed,png,extended,paired) VALUES(?,?,?,?,?,?)
             ON CONFLICT(peer) DO UPDATE SET version=excluded.version,observed=excluded.observed,
             png=excluded.png,extended=excluded.extended,paired=excluded.paired
             WHERE observed NOT BETWEEN ? AND ? OR version<>excluded.version OR png<>excluded.png
             OR extended<>excluded.extended OR paired<>excluded.paired",
            params![
                peer,
                info.version,
                t,
                info.png,
                info.extended,
                info.paired,
                t - HOUR,
                t
            ],
        )?;
        Ok(())
    }

    fn unknown_media_peers(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<Vec<EndpointId>> {
        let t = now();
        let mut query = self.db.prepare_cached(
            "SELECT png,extended,paired FROM peer_media WHERE peer=? AND observed BETWEEN ? AND ?",
        )?;
        let mut unknown = vec![];
        for peer in peers {
            let supported: Option<bool> = query
                .query_row(
                    params![peer.to_string(), t - 24 * HOUR, t],
                    |r| match capability {
                        Capability::PngPhotos => r.get(0),
                        Capability::ExtendedMedia => r.get(1),
                        Capability::PairedMedia => r.get(2),
                        _ => Ok(false),
                    },
                )
                .optional()?;
            if supported != Some(true) {
                unknown.push(peer);
            }
        }
        Ok(unknown)
    }
}

impl Shared {
    // Only optimize sending. A new member still has to pass live admission
    // for all formats already present in the group's immutable history.
    pub(super) async fn require_send_media(
        &self,
        peers: Vec<EndpointId>,
        capability: Capability,
    ) -> Result<()> {
        // An older node cannot replay this size. Do not put it into an
        // immutable conversation until every current peer has opted in.
        if capability == Capability::LargeVideo {
            return self.require_capability(peers, capability).await;
        }
        let remaining = if !peers.is_empty()
            && matches!(
                capability,
                Capability::PngPhotos | Capability::ExtendedMedia | Capability::PairedMedia
            ) {
            self.with_store(move |s| s.unknown_media_peers(peers, capability))
                .await?
        } else {
            peers
        };
        // Even when every recipient is known, observe our own rollback gate.
        self.require_capability(vec![], capability).await?;
        if remaining.is_empty() {
            return Ok(());
        }
        match &self.probe {
            Some(probe) => probe.check_send(remaining, capability).await,
            None if capability == Capability::PngPhotos => Err(capability.unavailable().into()),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authenticated_sync_enables_offline_sends_until_expiry_or_downgrade() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("a");
        let mut a = Store::open(&path, Some("A"))?;
        let b = Store::open(&root.path().join("b"), Some("B"))?;
        let peer = b.account.id;
        a.peer(peer, "B")?;
        b.peer(a.account.id, "A")?;
        let other = SecretKey::generate().public();
        let missing = |a: &Store, cap| a.unknown_media_peers(vec![peer, other], cap);
        assert_eq!(missing(&a, Capability::PngPhotos)?, vec![peer, other]);
        let mut page = b.repair_batch(a.account.id, None)?;
        // Even a newer build may have large writes paused during probation.
        page.media = Some(MediaSupport {
            version: "999.1.1".into(),
            png: true,
            extended: false,
            paired: false,
        });
        a.apply_repair(peer, page)?;
        drop(a);
        let mut a = Store::open(&path, None)?;
        assert_eq!(missing(&a, Capability::PngPhotos)?, vec![other]);
        assert_eq!(missing(&a, Capability::ExtendedMedia)?, vec![peer, other]);
        a.db.execute("UPDATE peer_media SET observed=observed-?", [25 * HOUR])?;
        assert_eq!(missing(&a, Capability::PngPhotos)?, vec![peer, other]);
        a.observe_media(peer, Some(MediaSupport::local()))?;
        a.apply_repair(peer, b.repair_batch(a.account.id, None)?)?;
        assert_eq!(missing(&a, Capability::PngPhotos)?, vec![peer, other]);
        Ok(())
    }
}
