use super::*;
use crate::store::ContactState::{Approved, Pending, Rejected};

fn group(root: &std::path::Path) -> Result<(Store, Store, Store, String)> {
    let mut owner = Store::open(&root.join("owner"), Some("Owner"))?;
    let mut a = Store::open(&root.join("alice"), Some("Alice"))?;
    let mut b = Store::open(&root.join("bob"), Some("Bob"))?;
    pair(&owner, &a)?;
    pair(&owner, &b)?;
    let g = owner.create_group(None, &[a.account.id, b.account.id])?;
    join(&mut owner, &mut a, &g)?;
    assert!(a.request_group_contact(b.account.id, &g).is_err());
    join(&mut owner, &mut b, &g)?;
    transfer(&owner, &a, &g)?;
    Ok((owner, a, b, g))
}

#[test]
fn grants_bind_pending_requests_but_do_not_revoke_accepted_contacts() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (mut owner, mut a, mut b, g) = group(root.path())?;
    let (alice, bob) = (a.account.id, b.account.id);
    let device = b.test_device()?;
    b.push(
        &device,
        push::Action::Subscribe {
            route: "a".repeat(64),
            trigger: "b".repeat(64),
            preview_key: None,
            badge: false,
            inbox: true,
        },
    )?;
    let pending = |store: &Store| -> Result<serde_json::Value> {
        Ok(serde_json::to_value(store.sync_device(&device, 0)?.inbox)?)
    };
    let before = pending(&b)?;
    assert!(a.request_group_contact(alice, &g).is_err());
    assert!(a.request_group_contact(owner.account.id, &g).is_err());
    a.request_group_contact(bob, &g)?;
    let mut claim = a.group_contact_request(bob)?.unwrap();
    let request = claim.request;
    a.request_group_contact(bob, &g)?;
    assert_eq!(a.group_contact_request(bob)?.unwrap().request, request);
    assert_eq!(
        b.claim_group_contact(SecretKey::generate().public(), &claim)?,
        Rejected
    );
    let grant = std::mem::take(&mut claim.sender_grant);
    assert_eq!(b.claim_group_contact(alice, &claim)?, Rejected);
    claim.sender_grant = grant;
    let expiry = std::mem::replace(&mut claim.expires, now() + 1_000);
    assert_eq!(b.claim_group_contact(alice, &claim)?, Rejected);
    claim.expires = expiry;
    assert_eq!(pending(&b)?, before);
    assert_eq!(b.claim_group_contact(alice, &claim)?, Pending);
    let first = pending(&b)?;
    assert_eq!(first["active"].as_array().unwrap().len(), 1);
    assert_eq!(b.claim_group_contact(alice, &claim)?, Pending);
    assert_eq!(pending(&b)?, first);
    assert!(b.contact_invites()?.is_empty());
    owner.remove_group(&g, alice)?;
    transfer_signal(&mut owner, &a, &g)?;
    transfer(&owner, &b, &g)?;
    assert!(b.sync(0)?.incoming.is_empty());
    assert_eq!(pending(&b)?["active"], before["active"]);
    assert!(b.respond_contact(alice, true).is_err());
    owner.add_group(&g, &[alice])?;
    join(&mut owner, &mut a, &g)?;
    transfer(&owner, &b, &g)?;
    assert!(b.respond_contact(alice, true).is_err());
    assert_eq!(b.claim_group_contact(alice, &claim)?, Rejected);
    a.finish_group_contact(bob, &claim, false)?;
    a.request_group_contact(bob, &g)?;
    let next = a.group_contact_request(bob)?.unwrap();
    a.finish_group_contact(bob, &claim, true)?;
    assert!(!a.trusted(bob)?);
    assert_eq!(b.claim_group_contact(alice, &next)?, Pending);
    assert_ne!(pending(&b)?["active"], first["active"]);
    b.respond_contact(alice, true)?;
    assert_eq!(pending(&b)?["active"], before["active"]);
    owner.remove_group(&g, alice)?;
    transfer_signal(&mut owner, &a, &g)?;
    transfer(&owner, &b, &g)?;
    let poll = a.group_contact_request(bob)?.unwrap();
    assert!(poll.decision_only);
    assert_eq!(b.claim_group_contact(alice, &poll)?, Approved);
    assert_eq!(b.claim_group_contact(alice, &claim)?, Rejected);
    a.finish_group_contact(bob, &poll, true)?;
    assert!(a.trusted(bob)? && b.trusted(alice)?);
    for (store, peer) in [(&a, bob), (&b, alice)] {
        let page = store.sync(0)?;
        let contact = page.contacts.iter().find(|p| p.id == peer).unwrap();
        assert!(contact.connected_at.is_some());
    }
    Ok(())
}

#[test]
fn crossed_requests_require_one_decision_and_decline_covers_other_groups() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (mut owner, mut a, mut b, g) = group(root.path())?;
    if a.account.id > b.account.id {
        std::mem::swap(&mut a, &mut b);
    }
    let (first, second) = (a.account.id, b.account.id);
    a.request_group_contact(second, &g)?;
    b.request_group_contact(first, &g)?;
    let ac = a.group_contact_request(second)?.unwrap();
    let bc = b.group_contact_request(first)?.unwrap();
    assert_eq!(b.claim_group_contact(first, &ac)?, Pending);
    assert_eq!(a.claim_group_contact(second, &bc)?, Rejected);
    b.finish_group_contact(first, &bc, false)?;
    assert!(b.sync(0)?.outgoing.is_empty());
    assert!(!a.trusted(second)? && !b.trusted(first)?);
    b.respond_contact(first, false)?;
    assert_eq!(b.claim_group_contact(first, &ac)?, Rejected);
    a.finish_group_contact(second, &ac, false)?;
    let other = owner.create_group(None, &[first, second])?;
    join(&mut owner, &mut a, &other)?;
    join(&mut owner, &mut b, &other)?;
    transfer(&owner, &a, &other)?;
    a.request_group_contact(second, &other)?;
    let retry = a.group_contact_request(second)?.unwrap();
    assert_eq!(b.claim_group_contact(first, &retry)?, Rejected);
    assert!(b.sync(0)?.incoming.is_empty());
    Ok(())
}

#[tokio::test]
async fn two_homes_deliver_after_restart_and_sync_paired_devices_without_messages() -> Result<()> {
    let root = tempfile::tempdir()?;
    let (_, mut a, b, g) = group(root.path())?;
    let (alice, bob) = (a.account.id, b.account.id);
    let phone = b.test_device()?;
    let laptop = b.test_device()?;
    let mut wake = b.subscribe(&laptop)?;
    a.request_group_contact(bob, &g)?;
    drop(a);
    let a = Store::open(&root.path().join("alice"), None)?;
    assert_eq!(a.sync(0)?.outgoing[0].via_group.as_ref(), Some(&g));
    let mut config = ServerConfig::default();
    config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
    let relay = Server::spawn(config).await?;
    let url = format!("http://{}", relay.http_addr().unwrap()).parse()?;
    let relays = Relays::configured(vec![url]).unwrap();
    let host = federation::bind(b.key.clone(), relays.clone(), false).await?;
    let sender = federation::bind(a.key.clone(), relays.clone(), false).await?;
    let (a, b) = (Shared::new(a), Shared::new(b));
    let listen = tokio::spawn(federation::listen(b.clone(), host.clone()));
    let worker = tokio::spawn(crate::contact::dispatch(a.clone(), sender.clone(), relays));
    timeout(Duration::from_secs(10), wake.changed()).await??;
    for token in [phone.clone(), laptop.clone()] {
        let page = b.sync_device(token, 0, None).await?;
        assert!(page.can_request_group_contacts && page.messages.is_empty());
        assert_eq!(page.incoming.len(), 1);
        assert_eq!(page.incoming[0].via_group.as_ref(), Some(&g));
        assert_eq!(page.incoming[0].name, "Alice");
    }
    assert!(
        a.run(move |s| s.submit(bob, Uuid::new_v4(), "too soon".into(), None))
            .await
            .is_err()
    );
    b.run(move |s| {
        s.authorize(&phone)?;
        s.respond_contact(alice, true)
    })
    .await?;
    timeout(Duration::from_secs(2), wake.changed()).await??;
    let page = b.sync_device(laptop, 0, None).await?;
    assert!(page.incoming.is_empty() && page.contacts.iter().any(|p| p.id == alice));
    timeout(Duration::from_secs(10), async {
        while !a.run(move |s| s.trusted(bob)).await? {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    a.run(move |s| s.submit(bob, Uuid::new_v4(), "hello".into(), None))
        .await?;
    worker.abort();
    listen.abort();
    sender.close().await;
    host.close().await;
    Ok(())
}
