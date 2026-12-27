//! The archive contains a verifier and authenticated ciphertext. Each generation
//! has a fresh key in a separate, private file. Replacing that file also makes
//! a restored stale SQLite archive fail closed until the owner rotates again.
use crate::store::digest;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use iroh::EndpointId;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::Path,
};
use uuid::Uuid;

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("random source unavailable"))?;
    Ok(bytes)
}

pub(crate) fn secret() -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(random::<32>()?))
}

fn key(raw: &[u8]) -> Result<LessSafeKey> {
    Ok(LessSafeKey::new(
        UnboundKey::new(&CHACHA20_POLY1305, raw).map_err(|_| anyhow::anyhow!("invalid bot key"))?,
    ))
}

pub(super) struct Credential {
    pub verifier: [u8; 32],
    pub key_id: [u8; 32],
    pub sealed: Vec<u8>,
}

fn binding(owner: EndpointId, id: EndpointId, generation: i64) -> Aad<String> {
    // Part of the persisted bot credential format, independent of the wire ALPN.
    // Changing these bytes makes existing sealed tokens unreadable after an upgrade.
    Aad::from(crate::protocol::bot_binding_v1(owner, id, generation))
}

pub(super) fn replace(
    dir: &Path,
    owner: EndpointId,
    id: EndpointId,
    generation: i64,
) -> Result<Credential> {
    let raw = random::<32>()?;
    let nonce = random::<12>()?;
    let mut sealed = format!("cn_{}", secret()?).into_bytes();
    let verifier = digest(&sealed);
    key(&raw)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            binding(owner, id, generation),
            &mut sealed,
        )
        .map_err(|_| anyhow::anyhow!("could not protect bot token"))?;
    sealed.extend_from_slice(&nonce);
    let tmp = dir.join(format!(".creating-{}", Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        file.write_all(&raw)?;
        file.sync_all()?;
        fs::rename(&tmp, dir.join(id.to_string()))?;
        File::open(dir)?.sync_all()?;
        Ok(Credential {
            verifier,
            key_id: digest(&raw),
            sealed,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub(super) fn remove(dir: &Path, id: EndpointId) -> Result<()> {
    match fs::remove_file(dir.join(id.to_string())) {
        Ok(()) => File::open(dir)?.sync_all()?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

pub(super) fn load(dir: &Path, id: EndpointId, key_id: [u8; 32]) -> Result<[u8; 32]> {
    let path = dir.join(id.to_string());
    let meta = fs::symlink_metadata(&path)?;
    ensure!(
        meta.is_file() && meta.permissions().mode() & 0o077 == 0 && meta.len() == 32,
        "invalid bot key file"
    );
    let bytes = fs::read(path)?;
    ensure!(digest(&bytes) == key_id, "stale bot key");
    bytes
        .try_into()
        .map_err(|_| anyhow::anyhow!("invalid bot key"))
}

pub(super) fn retrieve(
    dir: &Path,
    owner: EndpointId,
    id: EndpointId,
    generation: i64,
    mut credential: Credential,
) -> Result<String> {
    let raw = load(dir, id, credential.key_id)?;
    let end = credential
        .sealed
        .len()
        .checked_sub(12)
        .context("invalid ciphertext")?;
    let (ciphertext, nonce) = credential.sealed.split_at_mut(end);
    let plaintext = key(&raw)?
        .open_in_place(
            Nonce::assume_unique_for_key(nonce.try_into()?),
            binding(owner, id, generation),
            ciphertext,
        )
        .map_err(|_| anyhow::anyhow!("bot secret unavailable"))?;
    ensure!(
        digest(plaintext) == credential.verifier,
        "invalid bot verifier"
    );
    Ok(std::str::from_utf8(plaintext)?.to_owned())
}
