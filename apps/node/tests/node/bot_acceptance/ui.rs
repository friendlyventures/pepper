//! End-to-end bot views over authenticated device and worker streams.
use super::*;

const UI: &str = "/v1/bots/ui";

async fn snapshot(device: &Phone, peer: &str) -> Result<Value> {
    api(device, UI, json!({"action":"sync", "peer":peer}), 200).await
}

fn view<'a>(page: &'a Value, key: &str) -> Result<&'a Value> {
    let mut matching = rows(page, "views")?.iter().filter(|v| v["viewId"] == key);
    let result = matching.next().context("missing view")?;
    ensure!(matching.next().is_none(), "updated view was duplicated");
    Ok(result)
}

fn publish(target: &str, surface: &str, key: &str) -> Value {
    let request = format!(
        "{:032x}{:032x}",
        Uuid::new_v4().as_u128(),
        Uuid::new_v4().as_u128()
    );
    json!({"type":"ui", "requestId":request, "target":target, "notify":false,
    "view":{"surface":surface, "id":key, "title":"Departures", "fallback":"Pick a time",
        "blocks":[
            {"type":"choice","label":"Time","id":"time","options":[{"id":"am","label":"Morning"},{"id":"pm","label":"Evening"}]},
            {"type":"button","label":"Vote","actionId":"vote"}
        ]}})
}

async fn published(worker: &mut Bot, request: &Value) -> Result<Value> {
    worker.write(request.clone()).await?;
    let receipt = worker.expect("published").await?;
    ensure!(
        receipt["requestId"] == request["requestId"]
            && receipt["revision"].as_i64().is_some_and(|n| n > 0)
    );
    Ok(receipt)
}

async fn open(relays: &Relays, node: EndpointId, token: &str) -> Result<Bot> {
    let mut bot = Bot::authenticate(
        relays,
        node,
        json!({"type":"auth","token":token,"capabilities":["ui.v1"]}),
    )
    .await?;
    ensure!(rows(&bot.expect("ready").await?, "capabilities")?.contains(&json!("ui.v1")));
    Ok(bot)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tabs_restore_without_messages_and_stale_retries_cannot_change_them() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let other = pair_owner(&owner, &key, &relays).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    pilot.assign(&admin, true).await?;
    let peer = pilot.bot.to_string();
    let detail = pilot.detail(&admin).await?;
    let token = field(&detail, "token")?;
    let tab = publish("owner", "tab", "schedule");
    let mut old = Bot::open(&relays, id, token).await?;
    ensure!(!rows(&old.expect("ready").await?, "capabilities")?.contains(&json!("ui.v1")));
    old.write(tab.clone()).await?;
    ensure!(old.expect("error").await?["code"] == "forbidden");
    ensure!(rows(&snapshot(&owner, &peer).await?, "views")?.is_empty());

    let mut worker = open(&relays, id, token).await?;
    let mut invalid = publish("owner", "tab", "bad");
    invalid["view"]["blocks"][0] = json!({"type":"link","label":"Local","url":"file:///tmp/item"});
    worker.write(invalid).await?;
    ensure!(worker.expect("rejected").await?["code"] == "invalid");
    let receipt = published(&mut worker, &tab).await?;
    ensure!(published(&mut worker, &tab).await? == receipt);
    let first = snapshot(&other, &peer).await?;
    let v = view(&first, "schedule")?;
    ensure!(
        first["selected"].is_null()
            && v["revision"] == receipt["revision"]
            && v["approved"] == true
    );
    let select = json!({"action":"select","peer":peer,"id":v["id"],"seq":1});
    let selected = api(&owner, UI, select.clone(), 200).await?;
    let wake = sync(&other, false, 0).await?;
    ensure!(
        wake["botUiRevision"] == selected["revision"]
            && selected["revision"].as_i64() > first["revision"].as_i64()
    );
    ensure!(rows(&wake, "messages")?.is_empty());
    let paired = snapshot(&other, &peer).await?;
    ensure!(paired["selected"] == v["id"] && paired["ack"] == 0);
    api(
        &other,
        UI,
        json!({"action":"select","peer":peer,"id":null,"seq":1}),
        200,
    )
    .await?;
    // The first device lost its reply. Replaying its pending selection must
    // not undo the second device's explicit switch back to Chat.
    let replay = api(&owner, UI, select.clone(), 200).await?;
    ensure!(replay["selected"].is_null() && replay["ack"] == 1);
    let mut next = select;
    next["seq"] = json!(2);
    api(&owner, UI, next, 200).await?;

    let mut updated = publish("owner", "tab", "schedule");
    updated["view"]["title"] = json!("Departures tomorrow");
    let latest = published(&mut worker, &updated).await?;
    ensure!(latest["revision"].as_i64() > receipt["revision"].as_i64());
    drop(worker);
    drop(node);
    let (_node, _) = start(&data, &relay, Some(true)).await?;
    let restored = Phone::connect(&relay, &id.to_string(), &other.token).await?;
    let page = snapshot(&restored, &peer).await?;
    let current = view(&page, "schedule")?;
    ensure!(
        page["selected"] == v["id"]
            && current["id"] == v["id"]
            && current["revision"] == latest["revision"]
    );
    ensure!(rows(&sync(&restored, false, 0).await?, "messages")?.is_empty());
    let mut worker = Bot::authenticate(
        &relays,
        id,
        json!({"type":"auth","token":token,"capabilities":["ui.v1","ui.apps.v1","ui.activity.v1"]}),
    )
    .await?;
    ensure!(
        rows(&worker.expect("ready").await?, "capabilities")?.contains(&json!("ui.activity.v1"))
    );
    let sibling = Phone::connect(&relay, &id.to_string(), &owner.token).await?;
    activity(&mut worker, &restored, &sibling, &peer, current).await?;
    let cancel = json!({"type":"withdraw","requestId":"a".repeat(64),"target":"owner","surface":"tab","viewId":"schedule"});
    published(&mut worker, &cancel).await?;
    let withdrawn = snapshot(&restored, &peer).await?;
    ensure!(withdrawn["selected"].is_null() && rows(&withdrawn, "views")?.is_empty());
    let mut app = publish("owner", "tab", "schedule");
    app["view"]["menu"] = json!([{"label":"Add stop","actionId":"add","prompt":{
        "title":"Add stop","label":"Station","field":"station","submit":"Add"}}]);
    published(&mut worker, &app).await?;
    let reissued = snapshot(&restored, &peer).await?;
    let next = view(&reissued, "schedule")?;
    ensure!(next["id"] != v["id"] && reissued["selected"].is_null());
    // A menu prompt must not submit a field belonging to the underlying page.
    let invoke = |fields: Value| {
        json!({"action":"invoke","peer":peer,"id":next["id"],
        "revision":next["revision"],"requestId":Uuid::new_v4(),"actionId":"add","fields":fields})
    };
    api(
        &restored,
        UI,
        invoke(json!({"station":"North","time":"am"})),
        400,
    )
    .await?;
    let submit = invoke(json!({"station":"North"}));
    api(&restored, UI, submit.clone(), 200).await?;
    let event = worker.expect("event").await?;
    ensure!(event["requestId"] == submit["requestId"] && event["fields"] == submit["fields"]);
    let mut reply = publish("owner", "tab", "schedule");
    reply["view"] = app["view"].clone();
    reply["view"]["feedback"] = json!({"requestId":Uuid::new_v4(),"kind":"toast","text":"Added"});
    worker.write(reply.clone()).await?;
    ensure!(worker.expect("rejected").await?["code"] == "forbidden");
    reply["view"]["feedback"]["requestId"] = event["requestId"].clone();
    published(&mut worker, &reply).await?;
    worker.ack(&event).await?;
    let page = snapshot(&restored, &peer).await?;
    ensure!(view(&page, "schedule")?["feedback"] == reply["view"]["feedback"]);
    ensure!(rows(&sync(&restored, false, 0).await?, "messages")?.is_empty());
    Ok(())
}

// A quiet app refresh and its alert have separate lifetimes. An old display
// must not mark fresh content read, and an alert must not replace that content.
async fn activity(
    worker: &mut Bot,
    phone: &Phone,
    paired: &Phone,
    peer: &str,
    previous: &Value,
) -> Result<()> {
    let mut refresh = publish("owner", "tab", "schedule");
    refresh["view"]["cursor"] = json!(12);
    let current = published(worker, &refresh).await?;
    let seen = |v: &Value| json!({"action":"seen","peer":peer,"id":previous["id"],"revision":v["revision"]});
    let stale = api(phone, UI, seen(previous), 200).await?;
    let tab = view(&stale, "schedule")?;
    ensure!(tab["seenCursor"] == 0 && tab["unread"] == false);
    api(phone, UI, seen(&current), 200).await?;
    let event = worker.expect("event").await?;
    ensure!(
        event["kind"] == "seen"
            && event["owner"] == true
            && event["viewId"] == "schedule"
            && event["seenCursor"] == 12
    );
    worker.ack(&event).await?;
    let page = snapshot(paired, peer).await?;
    ensure!(view(&page, "schedule")?["seenCursor"] == 12);

    api(
        paired,
        UI,
        json!({"action":"alerts","peer":peer,"id":tab["id"],"enabled":false,"seq":3}),
        200,
    )
    .await?;
    let alert = json!({"type":"appNotice","requestId":"9".repeat(64),"target":"owner",
        "viewId":"schedule","text":"New departure","notify":true});
    let receipt = published(worker, &alert).await?;
    ensure!(published(worker, &alert).await? == receipt);
    let updated = snapshot(phone, peer).await?;
    let views = rows(&updated, "views")?;
    ensure!(views.len() == 2 && view(&updated, "schedule")?["revision"] == current["revision"]);
    let notice = views
        .iter()
        .find(|v| v["noticeFor"] == "schedule")
        .context("missing notice")?;
    ensure!(notice["alerts"] == false && notice["revision"] == receipt["revision"]);
    ensure!(rows(&sync(paired, false, 0).await?, "messages")?.is_empty());
    Ok(())
}

// A second account on this node receives the creator's group projection
// asynchronously. Wait for a particular shared view before testing isolation.
async fn replicated(guest: &Phone, group: &str, key: &str) -> Result<Value> {
    wait_for_views(guest, group, |page| view(page, key).is_ok()).await
}

async fn wait_for_views(
    guest: &Phone,
    group: &str,
    ready: impl Fn(&Value) -> bool,
) -> Result<Value> {
    timeout(Duration::from_secs(15), async {
        loop {
            let page = snapshot(guest, group).await?;
            if ready(&page) {
                return Ok(page);
            }
            sleep(Duration::from_millis(75)).await;
        }
    })
    .await
    .context("shared view did not arrive")?
}

async fn join(public: &Phone, owner: &Phone, relay: &RelayUrl, group: &str) -> Result<Phone> {
    let guest = member(public, owner, relay, "Sam").await?;
    api(
        owner,
        GROUP,
        json!({"action":"add","group":group,"members":[guest.link.remote_id()]}),
        200,
    )
    .await?;
    wait_for(&guest, true, 0, |p| p["invitations"][0]["id"] == group).await?;
    api(
        &guest,
        GROUP,
        json!({"action":"respond","group":group,"accept":true}),
        200,
    )
    .await?;
    wait_for(owner, true, 0, |p| {
        p["groups"][0]["group"]["members"]
            .as_array()
            .is_some_and(|members| members.len() == 3)
    })
    .await?;
    Ok(guest)
}

// The creator has a different tab selected, but has never added this dashboard.
async fn activate_pending_app(
    owner: &Phone,
    paired: &Phone,
    member: &Phone,
    group: &str,
    worker: &mut Bot,
    target: &str,
) -> Result<()> {
    let mut offer = publish(target, "tab", "dashboard");
    offer["view"]["appOnly"] = json!(true);
    published(worker, &offer).await?;
    let pending = snapshot(owner, group).await?;
    let tab = view(&pending, "dashboard")?;
    ensure!(tab["approved"] == false && tab["directAppOnly"] == true);
    let activate =
        |rev: &Value| json!({"action":"activateApp","peer":group,"id":tab["id"],"revision":rev});
    let mode =
        |enabled: bool| json!({"action":"appOnly","peer":group,"id":tab["id"],"enabled":enabled});
    api(owner, UI, mode(true), 409).await?;
    api(member, UI, activate(&tab["revision"]), 403).await?;

    // A worker update while the confirmation is open invalidates consent.
    let mut changed = publish(target, "tab", "dashboard");
    changed["view"]["appOnly"] = json!(true);
    changed["view"]["title"] = json!("New dashboard");
    published(worker, &changed).await?;
    api(owner, UI, activate(&tab["revision"]), 409).await?;
    let latest = snapshot(paired, group).await?;
    let current = view(&latest, "dashboard")?;
    ensure!(current["approved"] == false && current["directAppOnly"] == true);
    ensure!(view(&snapshot(member, group).await?, "dashboard").is_err());

    let confirm = activate(&current["revision"]);
    let active = api(owner, UI, confirm.clone(), 200).await?;
    ensure!(active["revision"].as_i64() > latest["revision"].as_i64());
    ensure!(sync(paired, false, 0).await?["botUiRevision"] == active["revision"]);
    for page in [
        active,
        snapshot(paired, group).await?,
        replicated(member, group, "dashboard").await?,
    ] {
        let app = view(&page, "dashboard")?;
        ensure!(
            app["approved"] == true && app["appOnly"] == true && app.get("directAppOnly").is_none()
        );
        ensure!(page["selected"] == tab["id"]);
    }
    api(paired, UI, confirm, 409).await?;
    let vote = || {
        json!({"action":"invoke","peer":group,"id":tab["id"],"revision":current["revision"],
        "requestId":Uuid::new_v4(),"actionId":"vote","fields":{"time":"pm"}})
    };
    api(member, UI, vote(), 200).await?;
    let event = worker.expect("event").await?;
    ensure!(event["viewId"] == "dashboard" && event["fields"]["time"] == "pm");
    worker.ack(&event).await?;

    api(paired, UI, mode(false), 200).await?;
    let restored = snapshot(owner, group).await?;
    let hidden = view(&restored, "dashboard")?;
    ensure!(hidden["approved"] == false && hidden["directAppOnly"] == true);
    ensure!(restored["selected"] == pending["selected"] && restored["selected"].is_string());
    wait_for_views(member, group, |p| view(p, "dashboard").is_err()).await?;
    api(member, UI, vote(), 409).await?;
    let cancel = json!({"type":"withdraw","requestId":"b".repeat(64),"target":target,"surface":"tab","viewId":"dashboard"});
    published(worker, &cancel).await?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actions_and_private_replies_belong_to_the_actor_across_devices() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, key) = public.enroll(&relay, &grant, "Owner").await?;
    let id = owner.link.remote_id();
    let other = pair_owner(&owner, &key, &relays).await?;
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    let (group, _, target) = authorize_group(&admin, &pilot).await?;
    let guest = join(&public, &owner, &relay, &group).await?;
    let detail = pilot.detail(&admin).await?;
    let mut worker = open(&relays, id, field(&detail, "token")?).await?;
    published(&mut worker, &publish(&target, "tab", "schedule")).await?;
    let pending = snapshot(&owner, &group).await?;
    let tab = view(&pending, "schedule")?;
    let approve =
        |enabled: bool| json!({"action":"approve","peer":group,"id":tab["id"],"enabled":enabled});
    let mode =
        |enabled: bool| json!({"action":"appOnly","peer":group,"id":tab["id"],"enabled":enabled});
    api(&guest, UI, approve(true), 403).await?;
    ensure!(tab["approved"] == false && tab["canApprove"] == true);
    api(&owner, UI, approve(true), 200).await?;
    // A regular tab cannot be elevated by an out-of-date client.
    api(&owner, UI, mode(true), 409).await?;
    api(
        &owner,
        UI,
        json!({"action":"select","peer":group,"id":tab["id"],"seq":1}),
        200,
    )
    .await?;
    ensure!(snapshot(&other, &group).await?["selected"] == tab["id"]);
    let active = replicated(&guest, &group, "schedule").await?;
    ensure!(active["selected"].is_null());
    ensure!(view(&active, "schedule")?["approved"] == true);
    published(&mut worker, &publish(&target, "message", "poll")).await?;
    let first = snapshot(&owner, &group).await?;
    let poll = view(&first, "poll")?;
    ensure!(view(&replicated(&guest, &group, "poll").await?, "poll")?["id"] == poll["id"]);
    // Joining a group creates ordinary activity notices. Record the
    // transcript once all participants have the poll, then compare below.
    let mut history = Vec::new();
    for device in [&owner, &other, &guest] {
        history.push((device, sync(device, true, 0).await?["messages"].take()));
    }
    let invoke = json!({"action":"invoke","peer":group,"id":poll["id"],"revision":poll["revision"],
        "actionId":"vote","fields":{"time":"am"},"requestId":Uuid::new_v4()});
    let mut invalid = invoke.clone();
    invalid["fields"]["time"] = json!("undeclared");
    api(&owner, UI, invalid, 400).await?;
    api(&owner, UI, invoke.clone(), 200).await?;
    let event = worker.expect("event").await?;
    ensure!(
        event["kind"] == "action"
            && event["viewId"] == "poll"
            && event["actionId"] == "vote"
            && event["fields"] == invoke["fields"]
    );
    worker.ack(&event).await?;
    api(&owner, UI, invoke.clone(), 200).await?;

    let grant = field(&event, "actorGrant")?;
    let mut reply = publish(grant, "message", "receipt");
    reply["view"]["fallback"] = json!("Your morning vote is recorded");
    reply["notify"] = json!(true);
    published(&mut worker, &reply).await?;
    let mut keyboard = publish(grant, "keyboard", "edit");
    keyboard["view"]["open"] = json!(true);
    published(&mut worker, &keyboard).await?;
    for device in [&owner, &other] {
        let private = snapshot(device, &group).await?;
        ensure!(
            view(&private, "receipt")?["private"] == true
                && view(&private, "edit")?["private"] == true
        );
        ensure!(view(&private, "edit")?["openRequestId"] == invoke["requestId"]);
        ensure!(!private.to_string().contains(grant));
    }
    let others = snapshot(&guest, &group).await?;
    ensure!(rows(&others, "views")?.len() == 2 && !others.to_string().contains("morning vote"));
    let receipt = snapshot(&other, &group).await?;
    let vote = view(&receipt, "receipt")?;
    ensure!(vote["unread"] == true);
    api(
        &other,
        UI,
        json!({"action":"seen","peer":group,"id":vote["id"],"revision":vote["revision"]}),
        200,
    )
    .await?;
    ensure!(view(&snapshot(&owner, &group).await?, "receipt")?["unread"] == false);
    let mut guessed = invoke.clone();
    guessed["requestId"] = json!(Uuid::new_v4());
    guessed["id"] = vote["id"].clone();
    api(&guest, UI, guessed, 409).await?;

    activate_pending_app(&owner, &other, &guest, &group, &mut worker, &target).await?;

    // The bot can advertise app-only mode but only the group creator can choose it.
    let mut offer = publish(&target, "tab", "schedule");
    offer["view"]["appOnly"] = json!(true);
    published(&mut worker, &offer).await?;
    let offered = snapshot(&owner, &group).await?;
    let supported = view(&offered, "schedule")?;
    ensure!(supported["supportsAppOnly"] == true && supported["appOnly"] != true);
    api(&guest, UI, mode(true), 403).await?;
    api(&owner, UI, mode(true), 200).await?;
    let active_app = |page: &Value| view(page, "schedule").is_ok_and(|v| v["appOnly"] == true);
    let member = wait_for_views(&guest, &group, active_app).await?;
    ensure!(view(&member, "receipt").is_err());
    let paired = snapshot(&other, &group).await?;
    ensure!(active_app(&paired) && view(&paired, "receipt")?["private"] == true);
    api(&guest, UI, mode(false), 403).await?;
    api(&other, UI, mode(false), 200).await?;
    let restored = wait_for_views(&guest, &group, |p| {
        view(p, "schedule").is_ok() && !active_app(p)
    })
    .await?;
    ensure!(view(&restored, "schedule")?["approved"] == true);
    // Re-approval must never resurrect a past decision to replace Chat.
    api(&owner, UI, mode(true), 200).await?;
    api(&owner, UI, approve(false), 200).await?;
    api(&owner, UI, mode(true), 409).await?;
    wait_for_views(&guest, &group, |p| view(p, "schedule").is_err()).await?;
    api(&other, UI, approve(true), 200).await?;
    ensure!(!active_app(&replicated(&guest, &group, "schedule").await?));
    ensure!(!active_app(&snapshot(&owner, &group).await?));
    for (device, before) in history {
        ensure!(sync(device, true, 0).await?["messages"] == before);
    }
    let mut change = publish(&target, "message", "poll");
    change["view"]["title"] = json!("Choose another time");
    published(&mut worker, &change).await?;
    let mut stale = invoke;
    stale["requestId"] = json!(Uuid::new_v4());
    api(&owner, UI, stale, 409).await?;
    Ok(())
}

// One consumer, two independent local users and a second device for the guest.
// A grant may rotate, but the worker must still recognize the returning user.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_tabs_follow_accounts_and_reject_old_targets() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("node");
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay: RelayUrl = format!("http://{addr}").parse()?;
    let relays = Relays::configured(vec![relay.clone()]).map_err(anyhow::Error::msg)?;
    let (_node, ui) = start(&data, &relay, Some(true)).await?;
    let grant = setup(ui, 200).await?;
    let public = Phone::connect(&relay, field(&grant, "id")?, "").await?;
    let (owner, _) = public.enroll(&relay, &grant, "Owner").await?;
    let invite = owner.call(INVITE, json!({}), 200).await?;
    let (guest, key) = public.enroll(&relay, &invite, "Guest").await?;
    let paired = public.recover(&relay, &key, &guest).await?;
    let id = owner.link.remote_id();
    let admin = disposable_admin(ui, &data, id).await?;
    let pilot = Pilot::create(&admin, id).await?;
    let peer = pilot.bot.to_string();
    let assign = |enabled: bool| json!({"id":pilot.bot,"people":[guest.link.remote_id()],"assigned":enabled});
    pilot.assign(&admin, true).await?;
    admin.call("assign", assign(true)).await?;
    let detail = pilot.detail(&admin).await?;
    let auth = json!({"type":"auth","token":field(&detail, "token")?,
        "capabilities":["ui.v1","ui.apps.v1","ui.activity.v1","ui.personal.v1"]});
    let mut worker = Bot::authenticate(&relays, id, auth.clone()).await?;
    ensure!(
        rows(&worker.expect("ready").await?, "capabilities")?.contains(&json!("ui.personal.v1"))
    );
    let initial = worker.expect("accounts").await?;
    let accounts = rows(&initial, "accounts")?;
    ensure!(accounts.len() == 1 && accounts[0]["owner"] == true);
    let mut access = admin.call("bot-access", json!({"id":pilot.bot})).await?;
    access["id"] = json!(pilot.bot);
    access["personalApps"] = json!(true);
    admin.call("set-bot-access", access).await?;
    let mut worker = Bot::authenticate(&relays, id, auth).await?;
    worker.expect("ready").await?;
    let update = worker.expect("accounts").await?;
    let accounts = rows(&update, "accounts")?;
    ensure!(accounts.len() == 2);
    for account in accounts {
        ensure!(account.as_object().is_some_and(|obj| obj.len() == 3));
        ensure!(field(account, "senderId")?.len() == 43);
        ensure!(field(account, "target")?.starts_with("cnp_"));
    }
    let recipient = accounts
        .iter()
        .find(|a| a["owner"] == false)
        .context("guest missing")?;
    let host = accounts
        .iter()
        .find(|a| a["owner"] == true)
        .context("owner missing")?;
    ensure!(recipient["senderId"] != host["senderId"] && recipient["target"] != host["target"]);
    let target = field(recipient, "target")?;
    let mut tab = publish(target, "tab", "schedule");
    tab["view"]["cursor"] = json!(7);
    published(&mut worker, &tab).await?;
    let mut own = publish(field(host, "target")?, "tab", "schedule");
    own["view"]["title"] = json!("Private calendar");
    own["requestId"] = tab["requestId"].clone();
    published(&mut worker, &own).await?;
    let guest_page = snapshot(&guest, &peer).await?;
    let v = view(&guest_page, "schedule")?;
    ensure!(
        v["title"] == "Departures"
            && view(&snapshot(&owner, &peer).await?, "schedule")?["title"] == "Private calendar"
    );
    api(
        &paired,
        UI,
        json!({"action":"seen","peer":peer,"id":v["id"],"revision":v["revision"]}),
        200,
    )
    .await?;
    let seen = worker.expect("event").await?;
    ensure!(
        seen["kind"] == "seen"
            && seen["seenCursor"] == 7
            && seen["senderId"] == recipient["senderId"]
            && seen["target"] == target
            && seen["owner"] == false
    );
    worker.ack(&seen).await?;
    ensure!(view(&snapshot(&guest, &peer).await?, "schedule")?["seenCursor"] == 7);
    let invoke = json!({"action":"invoke","peer":peer,"id":v["id"],"revision":v["revision"],"requestId":Uuid::new_v4(),"actionId":"vote","fields":{"time":"am"}});
    api(&guest, UI, invoke, 200).await?;
    let event = worker.expect("event").await?;
    ensure!(
        event["kind"] == "action"
            && event["senderId"] == recipient["senderId"]
            && event["target"] == target
            && event["owner"] == false
            && event.get("actorGrant").is_none()
    );
    // Account revocation must reach even a busy worker. It still needs to
    // finish acknowledging the last event without renewing the grant.
    admin.call("assign", assign(false)).await?;
    let removed = worker.expect("accounts").await?;
    ensure!(rows(&removed, "accounts")? == [host.clone()]);
    worker.ack(&event).await?;
    worker.write(tab.clone()).await?;
    ensure!(worker.expect("rejected").await?["code"] == "forbidden");
    admin.call("assign", assign(true)).await?;
    let added = worker.expect("accounts").await?;
    let again = rows(&added, "accounts")?
        .iter()
        .find(|a| a["senderId"] == recipient["senderId"])
        .context("identity changed")?;
    ensure!(field(again, "target")? != target);
    worker.write(publish(target, "tab", "schedule")).await?;
    ensure!(worker.expect("rejected").await?["code"] == "forbidden");
    ensure!(rows(&snapshot(&paired, &peer).await?, "views")?.is_empty());
    tab["target"] = again["target"].clone();
    tab["requestId"] = json!("b".repeat(64));
    published(&mut worker, &tab).await?;
    ensure!(view(&snapshot(&paired, &peer).await?, "schedule")?["id"] != v["id"]);
    ensure!(view(&snapshot(&owner, &peer).await?, "schedule")?["title"] == "Private calendar");
    Ok(())
}
