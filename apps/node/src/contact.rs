//! Contact requests use separate ALPNs for links and group membership.
//! Each poll is bound to one authenticated Iroh peer and one request.
use crate::store::{ContactState, Shared};
use anyhow::{Result, ensure};
use iroh::{Endpoint, EndpointId, endpoint::Connection};
use pepper_relays::Relays;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio::{
    sync::Semaphore,
    task::JoinSet,
    time::{interval, sleep, timeout},
};

pub const PROTOCOL: &[u8] = b"pepper/contact/1";
pub const GROUP_PROTOCOL: &[u8] = b"pepper/group-contact/1";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GroupClaim {
    pub group: String,
    pub sender_grant: String,
    pub recipient_grant: String,
    pub request: uuid::Uuid,
    pub expires: i64,
    pub decision_only: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Attempt {
    Link(Claim),
    Group(GroupClaim),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Claim {
    pub proof: [u8; 32],
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lookup: Option<[u8; 32]>,
}

pub async fn accept(db: Shared, connection: Connection) -> Result<()> {
    let remote = connection.remote_id();
    let (mut send, mut recv) = connection.accept_bi().await?;
    let body = recv.read_to_end(1024).await?;
    let state = if crate::federation::peer_protocol(connection.alpn()) == GROUP_PROTOCOL {
        let claim = serde_json::from_slice(&body)?;
        db.run(move |s| s.claim_group_contact(remote, &claim))
            .await?
    } else {
        let claim: Claim = serde_json::from_slice(&body)?;
        // Persisting failed PIN attempts must not trigger an account sync.
        db.with_store(move |s| s.claim_contact(remote, claim.proof, &claim.name, claim.lookup))
            .await?
    };
    send.write_all(&serde_json::to_vec(&state)?).await?;
    send.finish()?;
    send.stopped().await?;
    Ok(())
}

async fn poll(
    endpoint: &Endpoint,
    relay: &Relays,
    peer: EndpointId,
    claim: &Attempt,
) -> Result<ContactState> {
    let addr = relay.address(peer);
    // Negotiate the legacy protocol only to recognize an older node.
    // Never send a group ID, grant or request over the link protocol.
    let protocols: &[&[u8]] = match claim {
        Attempt::Group(_) => &[GROUP_PROTOCOL, PROTOCOL],
        Attempt::Link(_) => &[PROTOCOL],
    };
    let connection = crate::federation::connect_peer(endpoint, addr, protocols).await?;
    ensure!(connection.remote_id() == peer, "wrong invitation endpoint");
    if crate::federation::peer_protocol(connection.alpn()) != protocols[0] {
        return Ok(ContactState::Rejected);
    }
    let (mut send, mut recv) = connection.open_bi().await?;
    send.write_all(&serde_json::to_vec(claim)?).await?;
    send.finish()?;
    let state = serde_json::from_slice(&recv.read_to_end(64).await?)?;
    connection.close(0u32.into(), b"received");
    Ok(state)
}

async fn request(
    db: Shared,
    endpoint: Endpoint,
    relay: Relays,
    peer: EndpointId,
    slots: Arc<Semaphore>,
) -> Result<()> {
    let mut delay = 1;
    loop {
        let slot = slots.acquire().await?;
        let Some(claim) = db
            .run(move |s| {
                if let Some(claim) = s.contact_request(peer)? {
                    return Ok(Some(Attempt::Link(claim)));
                }
                Ok(s.group_contact_request(peer)?.map(Attempt::Group))
            })
            .await?
        else {
            return Ok(());
        };
        let attempt = poll(&endpoint, &relay, peer, &claim);
        let result = timeout(Duration::from_secs(10), attempt).await;
        drop(slot);
        if let Ok(Ok(state)) = result
            && state != ContactState::Pending
        {
            return db
                .run(move |s| {
                    let approved = state == ContactState::Approved;
                    match claim {
                        Attempt::Link(link) => s.finish_contact(peer, link.proof, approved),
                        Attempt::Group(group) => s.finish_group_contact(peer, &group, approved),
                    }
                })
                .await;
        }
        let jitter = getrandom::u32().unwrap_or(0) as u64 % 500;
        sleep(Duration::from_millis(delay * 1000 + jitter)).await;
        delay = (delay * 2).min(30);
    }
}

pub async fn dispatch(db: Shared, endpoint: Endpoint, relay: Relays) -> Result<()> {
    let slots = Arc::new(Semaphore::new(4));
    let mut active = HashSet::new();
    let mut workers = JoinSet::new();
    let mut tick = interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            Some(done) = workers.join_next() => {
                active.remove(&done?);
            }
            _ = tick.tick() => {
                if db.finish_join().await.is_err() {
                    eprintln!("Owner contact update unavailable");
                }
                for peer in db.run(|s| s.contact_targets()).await? {
                    if active.insert(peer) {
                        let task = request(db.clone(), endpoint.clone(), relay.clone(), peer, slots.clone());
                        workers.spawn(async move {
                            if task.await.is_err() { eprintln!("Contact request storage unavailable"); }
                            peer
                        });
                    }
                }
            }
        }
    }
}
