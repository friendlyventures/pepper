//! Creator-to-member transfer is separate from the snapshot. Its digest is
//! pinned by an approved tab and its bytes cannot affect the snapshot stamp.
use super::*;
use crate::sql_numbers::{SqlUnsigned, get_unsigned};
use crate::store::bot_ui::{app_pack_hash, packs};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    pack: String,
    offset: usize,
}

impl Page {
    pub(in crate::store::groups) fn more_packs(&self) -> bool {
        match self {
            Self::Snapshot { views, .. } => views.iter().any(|v| app_pack_hash(&v.view).is_some()),
            Self::Pack { .. } => true,
            Self::Action { .. } => false,
        }
    }
}

impl Store {
    pub(in crate::store::groups) fn ui_next_pack(&self, g: &str) -> Result<Option<Request>> {
        Ok(self.db.query_row("SELECT v.id,json_extract(v.projection,'$.view.blocks[0].collection.pack'),coalesce(length(p.data),0)
            FROM group_ui_views v LEFT JOIN group_app_packs p ON p.group_id=v.group_id AND p.grant=v.grant
            AND p.pack=json_extract(v.projection,'$.view.blocks[0].collection.pack')
            WHERE v.group_id=? AND json_extract(v.projection,'$.view.blocks[0].collection.pack') IS NOT NULL
            AND (p.size IS NULL OR p.size>length(p.data)) ORDER BY v.rowid LIMIT 1",[g],
            |r|Ok(Request{id:r.get(0)?,pack:r.get(1)?,offset:get_unsigned(r,2)?})).optional()?)
    }

    pub(super) fn ui_pack_page(
        &self,
        views: &[Projection],
        member: Uuid,
        base: Hash,
        request: Request,
    ) -> Result<Page> {
        let item = views
            .iter()
            .find(|p| {
                p.view["id"] == request.id && app_pack_hash(&p.view) == Some(request.pack.as_str())
            })
            .ok_or(Denied::Invalid)?;
        let chunk = self.read_app_pack(&item.view, None, request.offset)?;
        Ok(Page::Pack {
            member,
            base,
            id: request.id,
            chunk,
        })
    }

    pub(in crate::store::groups) fn ui_accept_pack(
        &self,
        g: &str,
        peer: EndpointId,
        member: Uuid,
        base: Hash,
        id: String,
        chunk: packs::Chunk,
    ) -> Result<()> {
        ensure!(
            peer == key_creator(g)?
                && peer != self.account.id
                && self.ui_member(g, self.account.id)? == member
        );
        let views = self.ui_cached(g)?;
        if stamp(&views)? != base {
            return Ok(());
        }
        let item = views
            .iter()
            .find(|p| p.view["id"] == id && app_pack_hash(&p.view) == Some(chunk.pack.as_str()))
            .ok_or(Denied::Invalid)?;
        ensure!(item.grant == self.ui_bot_grant(g, &item.view)?);
        let grant = item.grant.to_string();
        let bytes = chunk.decode()?;
        let existing = self
            .db
            .query_row(
                "SELECT size,data FROM group_app_packs WHERE group_id=? AND grant=? AND pack=?",
                params![g, grant, chunk.pack],
                |r| Ok((get_unsigned::<usize>(r, 0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?;
        let (size, mut data) = existing.unwrap_or((chunk.size, Vec::new()));
        ensure!(chunk.size == size);
        // Retransmission, possibly after completion.
        if chunk.offset < data.len() {
            return Ok(());
        }
        ensure!(chunk.offset == data.len());
        data.extend_from_slice(&bytes);
        if data.len() == size {
            packs::verify(&chunk.pack, &data)?;
            self.db
                .execute("UPDATE bot_ui_clock SET revision=revision+1", [])?;
        }
        self.db.execute(
            "INSERT INTO group_app_packs(group_id,grant,pack,size,data) VALUES(?,?,?,?,?)
             ON CONFLICT(group_id,grant,pack) DO UPDATE SET data=excluded.data",
            params![g, grant, chunk.pack, SqlUnsigned(size), data],
        )?;
        Ok(())
    }
}
