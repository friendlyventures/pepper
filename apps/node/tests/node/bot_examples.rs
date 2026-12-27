//! Exercises a public example as a separate process with disposable node data.
//! Set CN_TEST_BOT to an absolute executable (or script launching the example)
//! and run cargo test --test node example_restart -- --ignored --nocapture.
//! Uses the public US East Iroh relay for synthetic traffic.
use super::bot_acceptance::{Pilot, disposable_admin, drain, post};
use super::*;

const TRAIL: &str = "Try the Pine Loop. It's a 3 km walk from the trailhead.";

async fn reply(phone: &Phone, bot: &str, group: Option<&str>, after: &mut i64) -> Result<Value> {
    timeout(Duration::from_secs(45), async {
        loop {
            let mut replies = drain(phone, group.is_some(), after, group.unwrap_or(bot)).await?;
            replies.retain(|m| m["sender"] == bot && m["botNotice"] != true);
            if let Some(message) = replies.pop() {
                ensure!(
                    replies.is_empty() && message["body"] == TRAIL,
                    "duplicate or unexpected response"
                );
                return Ok(message);
            }
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .context("no trail guide response")?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "opt-in disposable public relay test with a standalone example"]
async fn example_restart() -> Result<()> {
    let program =
        std::env::var("CN_TEST_BOT").context("set CN_TEST_BOT to a standalone example")?;
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let relay = iroh::defaults::prod::default_na_east_relay().url;
    let (node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, grant["id"].as_str().context("setup")?, "").await?;
    let (phone, _key) = public.enroll(&relay, &grant, "Pilot").await?;
    let id = phone.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    pilot.assign(&admin, true).await?;
    let bot = pilot.bot.to_string();
    let contacts = phone.call(SYNC, Value::Null, 200).await?;
    let revision = &contacts["contacts"][0]["bot"]["accessRevision"];
    ensure!(revision.is_string(), "no contact authorization revision");
    let config = pilot.detail(&admin).await?;
    let token = config["token"].as_str().context("no token")?;
    let spawn = || -> Result<Process> {
        Ok(Process::new(
            Command::new(&program)
                .env_clear()
                .env("PEPPER_NODE_ID", id.to_string())
                .env("PEPPER_BOT_TOKEN", token)
                .spawn()?,
        ))
    };
    let scout = spawn()?;
    // A newly created bot cannot receive DMs until it authenticates once.
    timeout(Duration::from_secs(45), async {
        while pilot.detail(&admin).await?["bot"]["status"] != "connected" {
            sleep(Duration::from_millis(300)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await
    .context("bot never authenticated")??;
    let mut dm_cursor = 0;
    phone
        .call(
            "/v1/messages",
            json!({"submissionId":Uuid::new_v4(),"peer":bot,"accessRevision":revision,"body":"Trail?"}),
            200,
        )
        .await?;
    reply(&phone, &bot, None, &mut dm_cursor).await?;
    drop(scout);
    let group = phone
        .call(
            GROUP,
            json!({"action":"create","members":[],"title":pilot.name}),
            200,
        )
        .await?;
    let group = group["id"].as_str().context("group")?;
    post(&phone, group, "Earlier", json!({})).await?;
    let added = phone
        .call(
            "/v1/bots/group",
            json!({"group":group,"id":bot,"accessRevision":revision,"requestId":Uuid::new_v4()}),
            200,
        )
        .await?;
    let grant = &added["botAccessRevision"];
    ensure!(grant.is_string(), "no group authorization revision");
    post(&phone, group, "Bot", json!({})).await?;
    let mention = post(
        &phone,
        group,
        "Bot trail?",
        json!({"botAccessRevision":grant,"mentions":[{"id":bot,"start":0,"length":3}]}),
    )
    .await?;
    drop(node);
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let phone = Phone::connect(&relay, &id.to_string(), &phone.token).await?;
    let mut scout = spawn()?;
    let mut cursor = 0;
    let response = reply(&phone, &bot, Some(group), &mut cursor).await?;
    ensure!(
        response["replyTo"]["id"] == mention["id"],
        "bot replied to the wrong message"
    );
    let followup = post(
        &phone,
        group,
        "How far?",
        json!({"botAccessRevision":grant,"replyTo":{"id":response["id"],"sender":bot}}),
    )
    .await?;
    let response = reply(&phone, &bot, Some(group), &mut cursor).await?;
    ensure!(response["replyTo"]["id"] == followup["id"]);
    ensure!(
        drain(&phone, false, &mut dm_cursor, &bot).await?.is_empty(),
        "duplicate DM"
    );
    admin
        .call("revoke", json!({"id":bot,"requestId":Uuid::new_v4()}))
        .await?;
    timeout(Duration::from_secs(45), async {
        loop {
            if let Some(status) = scout.0.try_wait()? {
                ensure!(!status.success(), "expected token rejection");
                return Ok::<_, anyhow::Error>(());
            }
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .context("client did not stop after revocation")??;
    Ok(())
}
