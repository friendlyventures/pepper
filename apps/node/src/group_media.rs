//! Media is detached only in the archive. Signed posts and their stream
//! digests still commit to the full canonical JSON, including the base64.
use super::*;

pub(super) fn compact(signed: &Signed<Post>, photo: &Photo) -> Result<Vec<u8>> {
    // Don't clone a multi-megabyte string just to discard it.
    let post = &signed.data;
    Ok(serde_json::to_vec(&Signed {
        data: Post {
            photo: Some(Photo {
                dimensions: photo.dimensions.clone(),
                jpeg: String::new(),
            }),
            body: post.body.clone(),
            kind: post.kind.clone(),
            bot_access: post.bot_access.clone(),
            ..*post
        },
        signature: signed.signature,
    })?)
}

pub(super) fn retain(db: &Connection, g: &str, post: &Post, bytes: &[u8]) -> Result<()> {
    let hash = super::super::media::intern(db, bytes)?;
    db.execute(
        "INSERT INTO group_media(group_id,grant,seq,hash) VALUES(?,?,?,?)",
        params![g, post.grant.to_string(), post.sequence, hash],
    )?;
    Ok(())
}

pub(super) fn restore(db: &Connection, g: &str, wire: &[u8]) -> Result<Signed<Post>> {
    let mut signed: Signed<Post> = serde_json::from_slice(wire)?;
    let p = &mut signed.data;
    if let Some(photo) = &mut p.photo {
        ensure!(photo.jpeg.is_empty(), "unexpected inline group media");
        photo.jpeg = db.query_row(
            "SELECT bytes FROM group_media JOIN media_content USING(hash)
             WHERE group_id=? AND grant=? AND seq=?",
            params![g, p.grant.to_string(), p.sequence],
            |r| Ok(STANDARD.encode(r.get_ref(0)?.as_blob()?)),
        )?;
    }
    Ok(signed)
}

// Run once in the account schema upgrade. Walk the stream rather
// than the visible transcript: locally hidden posts must still be replayable.
pub(in crate::store) fn migrate_media(db: &Connection) -> Result<()> {
    let mut next = db.prepare(
        "SELECT rowid,group_id,wire FROM group_posts WHERE rowid>?
         AND json_type(CAST(wire AS TEXT),'$.data.photo')='object' ORDER BY rowid LIMIT 1",
    )?;
    let mut after = 0_i64;
    while let Some((id, g, wire)) = next
        .query_row([after], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Vec<u8>>(2)?,
            ))
        })
        .optional()?
    {
        let signed: Signed<Post> = serde_json::from_slice(&wire)?;
        let photo = signed.data.photo.as_ref().ok_or(Denied::NoImage)?;
        let compact = compact(&signed, photo)?;
        retain(db, &g, &signed.data, &STANDARD.decode(&photo.jpeg)?)?;
        ensure!(
            serde_json::to_vec(&restore(db, &g, &compact)?)? == wire,
            "group media migration changed signed bytes"
        );
        db.execute(
            "UPDATE group_posts SET wire=? WHERE rowid=?",
            params![compact, id],
        )?;
        after = id;
    }
    Ok(())
}
