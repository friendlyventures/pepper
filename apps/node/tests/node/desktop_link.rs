use super::*;
use std::fmt::Write;

const LINK: &str = "/v1/link/start";
const APPROVE: &str = "/v1/link/finish";
const REDEEM: &str = "/v1/link/redeem";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_link_requires_phone_approval_and_syncs_the_right_archive() -> Result<()> {
    timeout(Duration::from_secs(60), link("windows")).await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn linux_link_requires_phone_approval_and_syncs_the_right_archive() -> Result<()> {
    timeout(Duration::from_secs(60), link("linux")).await?
}

async fn link(platform: &str) -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_server, ui) = start(&dir.path().join("node"), &relay, Some(true)).await?;
    let root = setup(ui, 200).await?;
    let node_id = root["id"].as_str().context("node ID")?;
    let public = Phone::connect(&relay, node_id, "").await?;
    let (owner, owner_key) = public.enroll(&relay, &root, "Alex").await?;
    let invite = owner.call(INVITE, json!({}), 200).await?;
    let (phone, key) = public.enroll(&relay, &invite, "Sam").await?;
    let account = phone.link.remote_id().to_string();
    assert_ne!(account, node_id);
    owner.send(&account, "Before linking", 200).await?;
    phone.expect_received(node_id, "Before linking").await?;

    let desktop = Phone::connect(&relay, &account, "").await?;
    let secret = [0x2a; 32];
    let mut verifier = String::new();
    for byte in Sha256::digest(secret) {
        write!(verifier, "{byte:02x}")?;
    }
    let request = json!({"platform":platform, "verifier":verifier});
    desktop.call(LINK, request.clone(), 401).await?;

    // A valid assertion for a different purpose or account cannot approve a link.
    let deletion = phone
        .call("/v1/account/delete/start", json!({}), 200)
        .await?;
    phone
        .call(APPROVE, key.assertion(&deletion, &key), 401)
        .await?;
    let start = phone.call(LINK, request.clone(), 200).await?;
    phone
        .call(APPROVE, owner_key.assertion(&start, &owner_key), 401)
        .await?;

    let start = phone.call(LINK, request.clone(), 200).await?;
    assert_eq!(start["nodeId"], node_id);
    let proof = key.assertion(&start, &key);
    let approval = phone.call(APPROVE, proof.clone(), 200).await?;
    phone.call(APPROVE, proof, 401).await?;
    assert!(approval.get("token").is_none());
    let grant = approval["grant"].as_str().context("link grant")?;
    assert_eq!(B64.decode(grant)?.len(), 32);

    // Only the intended desktop can redeem the grant, and only at Sam's endpoint.
    let redemption = json!({"grant":grant, "secret":"2a".repeat(32)});
    public.call(REDEEM, redemption.clone(), 401).await?;
    desktop
        .call(REDEEM, json!({"grant":grant,"secret":"00".repeat(32)}), 401)
        .await?;
    let login = desktop.call(REDEEM, redemption.clone(), 200).await?;
    desktop.call(REDEEM, redemption, 401).await?;
    assert_eq!(login["account"]["id"], account);
    let token = login["token"].as_str().context("desktop token")?;
    ensure!(token != phone.token);
    let linked = Phone::connect(&relay, &account, token).await?;
    linked.expect_received(node_id, "Before linking").await?;

    // Even another authenticated device on the same account cannot finish this request.
    let start = phone.call(LINK, request, 200).await?;
    linked
        .call(APPROVE, key.assertion(&start, &key), 401)
        .await?;
    linked.call("/v1/logout", json!({}), 200).await?;
    linked.call(SYNC, Value::Null, 401).await?;
    phone.expect_received(node_id, "Before linking").await
}
