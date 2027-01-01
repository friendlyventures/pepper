//! Stable domain separators and protocol names. Peers and archives depend on
//! these exact bytes, including the trailing NULs in signed and hashed inputs.

use iroh::EndpointId;

pub(crate) const PEER_NAMESPACE_V1: &[u8] = b"codename/";
pub(crate) const PHOTO_SET_V1: &[u8] = b"codename/photo-set/1\0";

pub(crate) mod group_v2 {
    pub(crate) const ROSTER: &[u8] = b"codename/group/2/roster\0";
    pub(crate) const POST: &[u8] = b"codename/group/2/post\0";
    pub(crate) const SIGNAL: &[u8] = b"codename/group/2/signal\0";
    pub(crate) const CARD_IMAGE: &[u8] = b"codename/group/2/card-image\0";
    pub(crate) const REACTION_SET: &[u8] = b"pepper/group/2/reaction-set\0";
    pub(crate) const MENTIONS: &[u8] = b"codename/group/2/mentions\0";
    pub(crate) const AVATAR: &[u8] = b"codename/group/2/avatar\0";
    pub(crate) const BOT_EDIT: &[u8] = b"codename/group/2/bot-edit\0";
    pub(crate) const PAYLOAD_HEADER: &[u8] = b"codename/group/2/payload-header\0";
}

pub(crate) fn bot_binding_v1(owner: EndpointId, id: EndpointId, generation: i64) -> String {
    format!("codename/bot/1/{owner}/{id}/{generation}")
}

pub(crate) fn bot_contact_v1(peer: EndpointId, key: &str, value: &str) -> String {
    format!("codename/bot-contact/1/{peer}/{key}/{value}")
}
