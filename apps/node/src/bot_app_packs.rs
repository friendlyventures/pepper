//! Immutable app data. Workers only stage one upload in memory per session.
//! Bytes never confer access: every read starts from an authorized live view.
use super::*;
use crate::sql_numbers::{SqlUnsigned, get_unsigned};
use base64::{Engine, engine::general_purpose::STANDARD};

pub(crate) const LIMIT: usize = 4 * 1024 * 1024;
const UPLOAD: usize = 32 * 1024;
pub(crate) const CHUNK: usize = 256 * 1024;
pub(crate) const PER_BOT: u32 = 16;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Frame {
    pub target: String,
    pub pack: String,
    pub offset: usize,
    pub size: usize,
    pub data: String,
}

pub(crate) struct Upload {
    target: String,
    pack: String,
    size: usize,
    bytes: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Chunk {
    pub pack: String,
    pub offset: usize,
    pub size: usize,
    pub data: String,
}

pub(crate) fn verify(pack: &str, data: &[u8]) -> Result<()> {
    ensure!(
        (1..=LIMIT).contains(&data.len())
            && digest(data)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
                == pack
            && valid_app_pack(data),
        Denied::Invalid
    );
    Ok(())
}

fn decode(data: &str, offset: usize, size: usize, step: usize) -> Result<Vec<u8>> {
    ensure!(
        (1..=LIMIT).contains(&size) && offset < size && offset.is_multiple_of(step),
        Denied::Invalid
    );
    let len = step.min(size - offset);
    ensure!(data.len() == len.div_ceil(3) * 4, Denied::Invalid);
    let bytes = STANDARD.decode(data).map_err(|_| Denied::Invalid)?;
    ensure!(bytes.len() == len, Denied::Invalid);
    Ok(bytes)
}

impl Chunk {
    pub(crate) fn decode(&self) -> Result<Vec<u8>> {
        decode(&self.data, self.offset, self.size, CHUNK)
    }
}

impl Store {
    pub(super) fn app_pack_size(&self, bot: EndpointId, pack: &str) -> Result<Option<usize>> {
        Ok(self
            .db
            .query_row(
                "SELECT length(data) FROM bot_app_packs WHERE bot=? AND pack=?",
                params![bot.to_string(), pack],
                |r| get_unsigned(r, 0),
            )
            .optional()?)
    }

    pub(crate) fn upload_pack(
        &self,
        session: &Session,
        upload: Option<Upload>,
        frame: Frame,
    ) -> Result<(Option<Upload>, Value)> {
        let Frame {
            target,
            pack,
            size,
            offset,
            data,
        } = frame;
        let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
        drop(hub.worker_grant(session)?);
        let bot = session.id;
        let bytes = decode(&data, offset, size, UPLOAD)?;
        let ack = |next| json!({"type":"pack","target":target,"pack":pack,"offset":next});
        let mut state = if let Some(current) = upload {
            ensure!(
                target == current.target
                    && pack == current.pack
                    && size == current.size
                    && offset == current.bytes.len(),
                Denied::Invalid
            );
            current
        } else {
            ensure!(
                offset == 0
                    && pack.len() == 64
                    && pack
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
                Denied::Invalid
            );
            ensure!(
                self.ui_target(bot, &target, false)?.1.is_none(),
                Denied::Invalid
            );
            if let Some(stored) = self.app_pack_size(bot, &pack)? {
                ensure!(size == stored, Denied::Invalid);
                return Ok((None, ack(size)));
            }
            Upload {
                target: target.clone(),
                pack: pack.clone(),
                size,
                bytes: Vec::new(),
            }
        };
        state.bytes.extend_from_slice(&bytes);
        if state.bytes.len() < size {
            return Ok((Some(state), ack(offset + bytes.len())));
        }
        verify(&pack, &state.bytes)?;
        let tx = self.db.unchecked_transaction()?;
        ensure!(
            self.ui_target(bot, &target, false)?.1.is_none(),
            Denied::Invalid
        );
        let _grant = hub.worker_grant(session)?;
        if self.app_pack_size(bot, &pack)?.is_none() {
            // Bound abandoned uploads and retain old versions for rollback.
            // A live view (including one awaiting approval) always pins its data.
            let owner = bot.to_string();
            let count: u32 = tx.query_row(
                "SELECT count(*) FROM bot_app_packs WHERE bot=?",
                [&owner],
                |r| r.get(0),
            )?;
            if count >= PER_BOT {
                let evicted=tx.execute("DELETE FROM bot_app_packs WHERE rowid=(
                  SELECT p.rowid FROM bot_app_packs p WHERE p.bot=? AND NOT EXISTS(
                    SELECT 1 FROM bot_ui_views v WHERE v.bot=p.bot AND json_extract(v.body,'$.blocks[0].collection.pack')=p.pack
                  ) ORDER BY p.rowid LIMIT 1)", [&owner])?;
                ensure!(evicted == 1, Denied::Invalid);
            }
            tx.execute(
                "INSERT INTO bot_app_packs(bot,pack,data) VALUES(?,?,?)",
                params![owner, pack, state.bytes],
            )?;
        }
        tx.commit()?;
        Ok((None, ack(size)))
    }

    pub(crate) fn read_app_pack(
        &self,
        view: &Value,
        replica: Option<&str>,
        offset: usize,
    ) -> Result<Chunk> {
        let pack = app_pack_hash(view).ok_or(Denied::Invalid)?;
        ensure!(
            offset < LIMIT && offset.is_multiple_of(CHUNK),
            Denied::Invalid
        );
        let read = |r: &rusqlite::Row| Ok((get_unsigned::<usize>(r, 0)?, r.get::<_, Vec<u8>>(1)?));
        let start = SqlUnsigned(offset + 1);
        let limit = SqlUnsigned(CHUNK);
        let (size, data) = if let Some(g) = replica {
            self.db.query_row(
                "SELECT size,substr(data,?,?) FROM group_app_packs p JOIN group_ui_views v USING(group_id,grant)
                 WHERE group_id=? AND v.id=? AND pack=? AND size=length(data)",
                params![start, limit, g, view["id"].as_str(), pack], read,
            )
        } else {
            self.db.query_row(
                "SELECT length(data),substr(data,?,?) FROM bot_app_packs WHERE bot=? AND pack=?",
                params![start, limit, view["botId"].as_str(), pack], read,
            )
        }.optional()?.ok_or(Denied::BotUnavailable)?;
        ensure!(offset < size, Denied::Invalid);
        Ok(Chunk {
            pack: pack.into(),
            offset,
            size,
            data: STANDARD.encode(data),
        })
    }
}
