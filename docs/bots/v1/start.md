# Pepper bots

A bot is a Pepper contact you can program. Ask it when your last backup ran, get a warning before a disk fills up, or have it post a weekly report to your group.

You give the bot a name on your node. A program you run, called a **worker**, decides how it responds. The worker opens a connection to your node. You can run it on your laptop or home server without exposing a public port.

## Your first bot

Basket has two examples. [Build a private shopping list](https://peppermessenger.com/bots/apps#run) with a single Python file, or follow this guide for a chat worker that helps you find items in a fictional grocery store. Use a separate test bot for each. You’ll need a [Pepper node](https://peppermessenger.com/setup) you own and Python 3.11 or later. Prefer Rust? Use the [Rust example](https://docs.peppermessenger.com/bots/v1/examples.md#rust) with the same bot.

### Create Basket

1. Open **Manage node** at `/admin` on your node and sign in as the owner.
2. Choose **Bots → New bot**, name it **Basket**, then choose **Create bot**.
3. Under **Edit access**, enable **Direct messages** and choose **No groups**. Save access.
4. Under **Contacts**, choose **Add to contacts**, select your account and confirm with **Add**. Keep this page open.

### Run the worker

In a new directory, download [bot.py](https://docs.peppermessenger.com/bots/v1/examples/python/bot.py) and [requirements.txt](https://docs.peppermessenger.com/bots/v1/examples/python/requirements.txt). Review the files, open a terminal there and run these commands.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Run this block in Bash on Linux or macOS. If you use another shell, run `bash` first. Paste each value from Basket’s page when prompted. Leave the relay prompt blank unless the page lists **Custom relays**. The token stays hidden.

```bash
(
  set +x
  unset PEPPER_RELAY_URLS
  read -rp 'Node ID: ' PEPPER_NODE_ID
  read -rp 'Custom relays (optional): ' relays
  if [[ -n "$relays" ]]; then
    export PEPPER_RELAY_URLS="$relays"
  fi
  read -rsp 'Bot token: ' PEPPER_BOT_TOKEN
  echo
  export PEPPER_NODE_ID PEPPER_BOT_TOKEN
  .venv/bin/python bot.py
)
```

Anyone with the token can run Basket. Keep it out of chat, source control and logs. If you expose it, choose **Revoke** on the bot page and give the worker the replacement token.

### Say hello

When the bot page shows **Connected**, start a chat with Basket in Pepper.

> **You** Where is the milk?
>
> **Basket** Milk is in aisle three, next to the yogurt.

Try “Where is the bread?” for a different answer. To change what Basket says, stop the worker with **Ctrl+C**, edit `answer()` in your local [bot.py](https://docs.peppermessenger.com/bots/v1/examples/python/bot.py) and start it again.

## Who can use your bot?

Choose **Edit access** on the bot page. For a personal bot, add only your own account under **Contacts** and set **Group access** to **No groups**.

- Enable **Direct messages** so people who have the bot in their contacts can chat with it. The worker can also opt in to receive JPEG photos from the node owner. For [owner voice messages](https://docs.peppermessenger.com/bots/v1/protocol.html#owner-voice-messages), both the host and the worker must opt in.
- Enable **Owner alerts** to get private notifications from a bot in your contacts, even with direct messages off.
- Choose **Selected groups** to limit the bot to specific groups you own. Even with **All groups**, someone has to invite the bot.

As the host, you can change the name, description or photo in Pepper. Open the bot’s chat, select its name and choose **Edit**.

## Personal apps

A bot can serve a separate app to each local account. For example, two shoppers can keep separate lists. Each shopper’s paired devices share their page and read progress. Only the bot’s worker and the hosting node need to know how to route those updates.

1. On Pepper Node 1.1.16 or later, open **Manage node → Bots**, choose a bot hosted here and select **Edit access**.
2. Enable **Direct messages**. To include the hosting owner, enable **Owner alerts**. To include other assigned accounts on this node, enable **Personal apps**. This is off by default and applies to **all** eligible assignments, so review the bot’s contacts first.
3. Choose **Save access**. Under **Contacts → Add to contacts**, select the accounts and choose **Add**. A shared contact link to another node does not grant personal app access.
4. Run a [worker that supports personal apps](https://peppermessenger.com/bots/apps#run). The worker receives [the current routes](https://docs.peppermessenger.com/bots/v1/protocol.html#accounts) automatically. Use a dedicated test bot. The shopping list app replaces its chat.

After saving a changed access policy, restart the example worker. Contact changes reach a connected worker automatically. To revoke one assignment, remove the bot from that account’s contacts. Turning off **Personal apps** stops access for additional accounts. Turning off **Direct messages** also clears **Personal apps** on save. Blocking a bot stops its access for that account. Revocation does not erase data the worker already saved.

## Groups

With Pepper Node 1.1.19 or later and an updated client, choose **New group** and select a contact under **Bots and apps**. If you host the bot, you can approve it for just the group you’re creating. Choose **Allow updates** separately if it needs to post on its own. You can start with just yourself and a bot by giving the group a name.

In an existing group you own, choose **Add members** and select a bot or app. On updated nodes and clients, hosting owners can approve access for this group alone. If the worker offers a [shared group app](https://docs.peppermessenger.com/bots/v1/protocol.md#shared-group-apps), you can choose it during setup or open its member profile later. Published tabs are visible to everyone in the group. Approving the app leaves Chat available and grants no permission to post standalone updates.

For the administrative setup path, under **Groups** on the bot page, choose **New private group** or **Add to an existing group**. If you use **Selected groups**, include the group in **Edit access** before you confirm **Add bot**.

Mention the bot using Pepper’s member picker or reply to one of its messages. The worker receives the new text. It can’t browse group history, read attachments or see the member list. It can [opt in to reactions](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback) on its own messages.

For scheduled reports or other standalone posts, choose **Allow updates** in a group you own. Use **Copy destination ID** for the [group posting example](https://docs.peppermessenger.com/bots/v1/examples.md#post-an-update). **Stop updates** retires that destination. If you allow updates again, copy the new ID.

## Sharing a bot

To share a bot with someone on another node, choose **Share contact link → Copy link**. Send the full link privately to their node owner. Tell them who runs the worker and where it processes messages.

The other owner opens **Bots → Add from link**, pastes the link and chooses **Review bot**. After checking the operator and node ID, they choose **Add bot** and assign it to contacts. Your access settings still apply. **Replace link** disables the old link for new imports and keeps existing contacts intact.

## Building your own

Start with the [Python and Rust examples](https://docs.peppermessenger.com/bots/v1/examples.md) or use the [protocol reference](https://docs.peppermessenger.com/bots/v1/protocol.md#connect) to build a worker in another language. Run one worker per bot. For a service, pin `PEPPER_NODE_ID` to the ID from your node, store `PEPPER_BOT_TOKEN` in your secret manager and set `PEPPER_RELAY_URLS` only for custom relays.

If you use a coding agent, choose **Build your bot → Copy instructions**. Describe what the bot should do and who can use it. The instructions omit the token. Supply it only when you run the worker.
