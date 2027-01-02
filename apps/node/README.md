# Pepper Node

Use the [public Docker Compose file](https://github.com/friendlyventures/pepper-node/blob/main/compose.yaml) with `docker compose up -d`. Keep the same data volume when running `docker compose pull && docker compose up -d`. The container runs as UID 10001, stores its data in `/data` (0700) and serves setup on 8782. Map that port only to a trusted local address. The direct TCP setup page accepts `127.0.0.1` and `localhost` browser hosts. Use the private Unix socket for a trusted HTTPS hostname. Health checks use the internal loopback port 8781. PDF and Office previews require the separate `preview` service from the matching Compose template; without it, originals still download but previews are blank.

## Protect your archive

After setup, set `PEPPER_EXPECTED_NODE_ID` to the verified node ID so a missing or incorrect volume cannot start a different node. [Back up the entire data directory](#upgrading-and-backing-up-an-archive). A passkey proves account ownership but cannot recover a lost archive.

Test restores in isolation. Verify the node ID, accounts, contacts, groups, pins, messages, attachments and bot access before accepting traffic. Only one instance may serve a given node identity.

## Document preview isolation

The public Compose template runs PDF, EPUB and Office preview parsing in a separate service with no network or archive mount. If you deploy the service yourself, give it a separate UID, a read-only root, resource limits and only a private IPC mount shared with the node. Set `PEPPER_PREVIEW_SOCKET` on the node to that socket. The socket protocol has no separate peer identity check: restrict its directory to the preview UID and node group (mode 0750), create the socket with mode 0660 and do not share the mount with other services. Keep the node and preview image versions together. Plain text and Markdown excerpts of at most 1 MiB are handled directly by the node.

## Private setup socket

For a private reverse proxy on a LAN host, Pepper can serve setup over a Unix socket. Remove the Compose `ports` mapping and set `command: ["serve", "--data", "/data", "--iroh-devices", "--setup-socket", "/data/run/setup.sock"]`. Point the proxy at the corresponding socket on the host and preserve the browser’s Host header. The node creates the socket with mode 0600 in a private directory (0700). Only grant the proxy access to that directory, since the setup page contains the registration link. The separate `--proxy-socket` option forwards the device API.

## Node updates

An image built without the dedicated Pepper release verification key reports node updates as unavailable. It runs the included binary and makes no release checks. Install an image built with the verified Pepper key to enable signed updates.

On a provisioned image the owner and admins can open **Settings → Pepper Node → Node updates** on any paired device or **Updates** in the private web admin. Check for a release and choose **Update**. Only the owner can enable automatic installation or change the two-hour daily window. Automatic installation defaults to off. The time is stored in UTC and displayed in local time, so it can shift with daylight saving. Everyone on the node reconnects briefly during installation. You may close the app once the node accepts the request.

The launcher checks the public release index every two to three minutes. A new version prompts a signed GitHub release check. The launcher also checks GitHub directly on startup, roughly every six hours and before the installation window. An owner or admin can request an earlier check. After a failed check or download the launcher retries with backoff. Only the installation itself waits for the window when automatic updates are enabled. It keeps serving the installed release while checking and downloading. It verifies the signed manifest, architecture, compatibility, version, file sizes and hashes, then probes the staged executable before restarting. Allow execution on the persistent volume and at least 256 MiB free. The container needs no host daemon access, extra mounts, additional service or inbound port. The image includes the initial release. Both later release slots, web assets, configuration and recovery metadata live in `/data/.pepper-updates`. Keep this directory with the archive when moving or backing up the node.

On a failed start, an interrupted trial or repeated local health failures during the first minute of validation, the launcher reverts to the previous compatible release on the current archive and quarantines the failed version. It never rewinds messages or credentials. Only releases explicitly signed for a compatible upgrade and rollback are offered. Incompatible changes, a new launcher, signing key rotation and base OS patches require a fresh container image. Continue keeping independent protected backups. Verify the running version with `docker compose exec node pepper-node --version` even if the container tag is unchanged.

### Media delivery after a downgrade

Sending nodes remember confirmed media support for up to 24 hours. If you roll back a receiving node to a version that cannot read a queued format, delivery can stall. Restore a compatible version to receive those messages. Cache expiry affects future sends and does not convert messages already in the queue.

## Registration settings

**Keep the setup port private.** The node executable and quickstart open registration by default. The full public Compose template defaults to closed registration. Anyone with the shared QR code or its link can register while open unless you set a password. The first person to register becomes the node owner. Create your account before sharing the code.

| Docker environment variable | Effect |
| --- | --- |
| `PEPPER_ALLOW_REGISTRATION` | Set to `false` for recovery only. This blocks new accounts even from previously issued links. The executable and quickstart default to `true`; the full public Compose template defaults to `false`. |
| `PEPPER_REGISTRATION_PASSWORD` | Optional nonempty password for new accounts, including one-use invitations. Share it separately. Leave the variable unset to skip it. |
| `PEPPER_EXPECTED_NODE_ID` | After setup, set this to the verified public node ID to reject a missing or different volume. Leave it unset for initial creation. |
| `PEPPER_ANDROID_ORIGINS` | Comma-separated Android app origins. Each must be `android:apk-key-hash:` followed by the unpadded base64url SHA-256 digest of a verified Pepper signing certificate. An override replaces the bundled list. |

The official image trusts `https://peppermessenger.com` and the bundled Pepper Android signing origins. If you override the Android list, include every signing certificate you intend to trust and ensure the domain’s app association lists the same certificates. An invalid list prevents startup, including when registration is closed.

With the public Compose file, set the registration variables in a private `.env` beside `compose.yaml`, then run `docker compose up -d`. Docker administrators can inspect environment variables. Existing accounts keep working when settings change. The shared registration link survives restarts and works again if you reopen registration. If it leaks, close registration or set a new password before reopening.

## Share a node

Open the setup page from a trusted computer to claim the node. Once claimed, the setup page shows a sign-in QR. To share the reusable registration link when registration is open, sign in as the owner and open **People** in the [private console](#open-the-private-console). Each person chooses their name and registers a passkey. The owner and new member become contacts automatically. The owner can also share a separate, single-use 24-hour link through **Settings → Pepper Node → Invite to my node** and cancel it before redemption. For people who already have an account, choose **Share my contact** instead.

Each node supports up to 32 people including its owner. Each member runs a separate endpoint and has a separate SQLite archive under `people/<id>`. Account names are unique on this node, ignoring case. Members can exchange contact requests with other accounts. Accounts are never listed in the public recovery flow.

To recover an account, scan the node’s QR code, choose **I already have an account** or **Recover with passkey**, then select the saved passkey. The native app validates the node prefix on the credential handle. The node verifies a fresh, single-use challenge and signature against the account's stored key before issuing a new token. A display name and an invitation cannot recover a previous account. There is no lost-passkey override. Revoke lost devices explicitly.

```sh
docker compose exec node pepper-node people --data /data
docker compose exec node pepper-node devices --data /data --person MEMBER_ID
docker compose exec node pepper-node revoke --data /data --person MEMBER_ID --id DEVICE_UUID
```

Omit `--person MEMBER_ID` for the owner. Revocation takes effect on subsequent requests. Local data on the phone is outside the node's control.

## Connect with someone

In a shared group, open a member’s profile and choose **Request to connect**. The other person can accept or decline in Chats. Direct messages require approval. Both nodes must support group requests (0.76.0 or later).

Requests expire after 24 hours. Leaving the group invalidates pending requests. A decline prevents further group requests from the same account for 24 hours, even through another group. Once you’ve connected, leaving the group doesn’t remove the contact.

To connect outside a group, share a single-use contact link. In **Settings → Invitations**, you can require a six-digit code and revoke unused links. Send the code separately. A contact link never grants access to an account on your node.

## Manage the node

The first account is the owner. Everyone else starts as a member. In **People**, select a local member and choose **Make admin**. Admins can see local names and roles, check the node version and install signed updates. The owner controls the update schedule, reusable registration link, access log, bots and admin access. Nobody can browse another member’s chats, files or passkeys in the console. Anyone with host access may still be able to read the underlying archives.

Choose **Remove admin** to end that person’s web sessions and cancel pending codes. Their account and chats stay signed in. Paired devices refresh on reconnect. An installation already accepted by the launcher can finish. Deleting the owner retires administration and bot credentials. It never promotes another account.

The [node access guide](ADMIN.md) covers upgrades, access records and device behavior.

### Open the private console

Claim the node with the first human account and register its passkey. Update the node and clients before assigning bots. Keep the setup listener private. Visit [Manage node](http://127.0.0.1:8782/admin) on the Docker host or use `/admin` on your trusted private HTTPS origin. Plain HTTP works only on loopback.

Enter your local account name if prompted and choose **Send code to Pepper**. On a device signed in to that account, open **Chats** and select the temporary **Pepper** sign-in message. Check that the address matches the page you opened, then enter the eight digits in the same browser. Ignore unsolicited requests. An owner code gives access to bot credentials.

The message is available to the requesting account’s paired devices while connected. It stays out of chat history, backups and notification previews. A code works once, expires after five minutes and stops working after five incorrect attempts. Browsers have independent sessions. The node limits requests per account to one per minute and six per hour. A restart clears pending app codes.

If you cannot access the app, expand **Use the node console**. Run this in a private terminal on the host. Anyone with access to this command and the setup page can administer the node's bots and read their tokens.

```sh
docker compose exec node pepper-node admin-code --data /data
```

Enter the result in **Console code**. It works once for ten minutes. The browser session lasts up to eight hours. **Sign out** when finished. Issuing a new console code invalidates previous codes and signs out every web session, including any in lost browsers. Never paste a code, cookie or bot token into chat, issue reports, URLs or command arguments. Disable screen sharing and avoid recording setup requests or responses.

## Manage bots

### Connect a program

Choose **Bots → New bot**, name it and save. This creates an identity and token. You can build and connect a worker without assigning contacts, joining a group or sending a message. Grant access only for the behavior you want.

If you're using a coding agent, choose **Copy instructions** under **Build your bot**. Add a description of what should trigger your bot, what it should do and who can use it. The prompt includes the [public guide](https://docs.peppermessenger.com/bots/v1/start.md), node ID and applicable relay settings. It leaves out the token, profile and destinations. You can review it before copying.

1. On the host where you'll run the worker, set `PEPPER_NODE_ID` to the trusted **Node ID** from the bot page.
2. Inject **Bot token** through your secret store as `PEPPER_BOT_TOKEN`. Opening a hosted bot's detail page shows the full token. Copying it leaves it valid. Clear your clipboard after use.
3. If **Custom relays** appears, use **Copy URLs** and set `PEPPER_RELAY_URLS` to that exact value. Otherwise leave it unset. The comma-separated HTTPS list replaces both default relays. The [example workers](https://docs.peppermessenger.com/bots/v1/examples.md) reject HTTP, including local HTTP test relays.
4. Start one worker. It dials the node over Iroh using `pepper/bot/1`. No public setup port is needed. Check **Connected** for a running worker or **First connected** under **Deployment details** for one that has already finished. A second worker gets `busy`. Stop the old process before moving hosts.

### Give a bot a page in a conversation

A worker that negotiates [ui.v1](https://docs.peppermessenger.com/bots/v1/protocol.md#publishing-an-interface) can publish a page beside Chat, a card in the conversation or an input panel. The owner’s private app needs an assignment to the owner, direct messages and owner alerts. A worker that also negotiates [ui.personal.v1](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps) can serve a separate tab to each eligible local account. In a group, first allow the bot to post updates. The group creator chooses which tabs to show. Other participants can use approved tabs and receive private follow-ups to their own actions.

A worker can open an account’s direct conversation straight into its private app. For a group the creator can choose **App only** for a supported tab and turn Chat back on later. History stays intact. Older home nodes may still send group messages.

Upgrade the node and the participating apps for these controls. Older workers continue to use ordinary events and replies. A worker can keep an article in the owner's history as a regular text message for older apps. A private group response is never converted to a public message.

### Give each person their own app

On Pepper Node 1.1.16 or later, one worker can serve a private copy of its app to each account on its home node. For example, you can install [Pepper RSS](https://github.com/friendlyventures/pepper-rss) once and let ten people build their own reading lists.

1. Connect a worker that supports `ui.personal.v1`. In **Manage node → Bots**, select the hosted bot.
2. Review its existing **Contacts** first. The new permission applies to everyone on this node who already has the bot assigned. Remove any unwanted assignments before enabling it.
3. Choose **Edit access**, turn on **Direct messages** and **Personal apps**, then **Save access**. To use the app yourself, keep **Owner alerts** on. For a private reader, choose **No groups**.
4. Under **Contacts**, use **Add to contacts** to choose additional accounts. Each person opens the bot from their contacts without having to send a message.

Each account has its own pages, read progress and notification settings. Devices paired to the same account share them. The worker sees a stable identifier for each eligible person and handles the data they submit. Use a worker you trust. Removing an assignment stops delivery but does not tell the worker to erase its stored data. An account can block the bot. A group invitation or an import on a different node does not grant access to a personal app.

### Limit access to a hosted bot

Open **Manage node → Bots**, select a bot you host and choose **Edit access**. Use a private setup session as the hosting node owner to edit the general policy. From a paired device, that owner can also approve a bot for one group while adding it. The bot token cannot change these limits. Defaults preserve existing behavior. Turning a setting on still requires the corresponding contact or group permission.

- **Direct messages** lets the bot receive and reply to private messages.
- **Owner alerts** lets it send you private updates independently of direct messages.
- **Personal apps** lets a worker publish private tabs and tab notices to additional assigned accounts on this node. It starts off, requires **Direct messages** and does not extend to imported contacts. Owner alerts remain separate.
- **All groups** allows activity in any group that has admitted the bot. **No groups** blocks all group activity. **Selected groups** allows only the groups you select from those you own, excluding groups owned by other accounts on this node or elsewhere. You can select a group before adding the bot. This neither adds the bot nor grants permission to send standalone posts.

Choose **Save access** to apply the limits. A change disconnects the worker and can invalidate queued events. Reconnect with the same token. Review existing memberships and posting rights under **Groups**. To permanently retire a posting destination, choose **Stop updates** on its row.

Disabling **Personal apps** stops personal apps for all additional accounts. Disabling **Direct messages** also clears **Personal apps**.

#### Private setup API

Use same-origin JSON requests on the private setup origin with the authenticated owner session and `X-Pepper-Setup: 1`. Send `{"id":"<bot ID>"}` to `POST /admin/bot-access`. A new bot starts with the following policy.

```json
{"revision":0,"directMessages":true,"ownerAlerts":true,"personalApps":false,"groupMode":"all","groups":[]}
```

To update it, send the full policy plus `id` to `POST /admin/set-bot-access`. Keep the revision you read. Set `personalApps` to `false` whenever you disable `directMessages`. For `"groupMode":"selected"`, use group IDs from the `group` fields returned by `POST /admin/groups` with the same `{"id":"<bot ID>"}`. For `"all"` or `"none"`, send an empty `groups` array. A successful write returns the current policy. The revision increases only for an effective change. On HTTP 409, fetch the latest policy and review the difference before resubmitting.

### Optional contacts and private alerts

Use **Add to contacts** on the bot page or select a person in **People**. Check that the contact appears on another paired device without sending a message. The hosting node's access limits still apply to direct messages and groups.

On nodes that advertise `notify`, assigning a hosted bot to the node owner lets its worker send private alerts without a prior message when **Owner alerts** is on. Alerts use normal sync and notification settings. Blocking the bot or removing the assignment stops further alerts. Other accounts, groups and people who import the bot cannot receive them. For private commands, require a direct message with the node’s `"owner":true` marker. See the [bot protocol](https://docs.peppermessenger.com/bots/v1/protocol.md).

A worker with `photo` can attach one [image with an optional caption](https://docs.peppermessenger.com/bots/v1/protocol.md#owner-photos) to a direct reply to the hosting owner or a private owner alert. Send opaque photos as JPEG. Transparent PNGs also require `photoPng` in the current ready frame.

A worker can opt in to receiving photos with `ownerPhotos` at sign-in. The hosting owner can then send a single JPEG with or without a caption in the bot’s private chat. The worker can only read the photo attached to its pending message. Guests and groups cannot send photos to bots.

### Optional group access and updates

On Pepper Node 1.1.19 or later, choose **Bots and apps** in **New group** in an updated client. Name the group if you are starting with bots alone. If you own the node and the bot needs group access, you can approve just this new group. **No groups** becomes **Selected groups** and earlier selections stay in place. Other accounts can invite only assigned bots that already allow all groups. **Allow updates** is a separate choice for a bot you host. Adding a bot keeps Chat visible. A shared app starts only if you explicitly choose it.

For an existing group you own, open **Add members** and choose the bot or app from your contacts. On updated nodes and clients, you can approve access for just this group if you also host the bot. Earlier selections and other permissions stay in place. Choose **Allow updates** separately if the bot needs to post on its own. Other owners can invite an assigned bot only if its host allows all groups. The nodes of members and pending invitees must be online and support the requested permissions.

The bot can respond to mentions and replies by default. Workers can opt in to receive reactions to the bot’s own messages, including standalone posts. This grants no reply permission. Adding it to a group doesn't add it to everyone's contacts.

You can let a bot post without a mention or reply before the worker connects. Open **Manage node → Bots** and choose a bot you host. Add it to your contacts if needed, then use **Groups** to create a private group or choose one you own. Add the bot and confirm **Allow updates** separately. Every participating node, including those of pending invitees, must support group posts.

For a worker dedicated to one group, choose **Copy setup for coding agent** on that group's row. It includes the destination and public connection details. Give the worker its token separately through a secret store. Enabling posts does not expand the messages it receives.

An incoming group mention or reply can include `event.destinationId` only if the same posting permission was active when the node queued the event and when it delivered it. A worker dedicated to a single posting destination should act on an event only when its kind is `mention` or `reply` and its destination ID exactly matches the configured `PEPPER_DESTINATION_ID`. Acknowledge other events without acting on them, including events with no destination ID. Ordinary replies to mentions and replies do not require permission to post updates.

To change permission in the app, open the group's member list and select the bot. **Stop updates** retires that destination permanently. After re-enabling or re-adding the bot, use the new destination only for new posts. Keep queued retries bound to their original destination.

Owner setup tooling can invite the first trusted human contact to a group created here. Send the exact bot ID, group ID, current membership grant, destination ID and contact ID as `{id, group, grant, destinationId, contactId}` to `POST /admin/invite-group-contact` using the authenticated private setup session. If the peer cannot confirm group post support, no invitation is sent. Explicitly submit the same fields to `POST /admin/queue-group-contact` to wait up to seven days. The response gives a request ID and expiry in Unix milliseconds. The owner can see and cancel the wait under **Groups**. The node sends a regular invitation only after confirming support, with the original deadline. The contact still needs to accept. No group content is sent during the wait.

### Shared group apps

If you own both the group and the local bot, you can choose its shared app when adding it. For a bot already in the group, open its member profile and review the app there. Chat alone leaves the app off. Choosing the app lets the worker publish its shared tabs to the whole group. A worker that supports several lists can give each one its own tab. People in the group can interact through the tabs without receiving a personal assignment. Neither choice enables standalone posts, notifications or App only mode. Those have separate controls. Turning off the app removes its tabs and invalidates pending interactions. The worker may retain data already received.

Request `ui.v1`, `ui.apps.v1` and `ui.group.v1` in worker authentication. For a family of tabs also request `ui.instances.v1`. Only send the following frame if the node echoes `ui.group.v1` in `ready`. Send it once, within ten seconds. Omit `instances` for a single fixed tab or if the node did not echo `ui.instances.v1`. The view ID follows normal tab rules. The trimmed name and description allow up to 80 and 512 UTF-8 bytes respectively.

```json
{"type":"groupApp","viewId":"list","name":"Lists","description":"Keep shared lists together.","instances":true}
```

To name the first list during setup, add `"creation":{"label":"List name","placeholder":"Groceries","submit":"Create shared list"}` to an instance declaration. Each string takes 1–80 trimmed UTF-8 bytes. When setup offers these fields, the device can send an optional `initialName` with its approval. A confirmed empty string accepts the placeholder. Omission leaves naming to the app. The node returns a map of destinations to submitted names in `groupApps.initialNames`. Use each name once, only for a fresh installation. Existing tabs retain their data and name.

The node answers with a complete `{"type":"groupApps","destinations":[]}` snapshot and replaces it whenever authorized destinations change. Reconnect with the identical declaration to resume. Changing or removing the declaration retires its grants. The snapshot contains only opaque `cga_` destinations and, during migration, an optional `previous` map from each new address to its still-active `cng_` predecessor. Migrate worker data idempotently before republishing. An explicit setup can adopt a pending or approved tab of the same bot, seat and view ID in place. Turn off an active App only mode first. The posting permission remains independent. An address that disappears is no longer authorized.

Publish a quiet `ui` tab with the declared `view.id`. Single tabs use the declared name as title. Instance titles can change. Give additional tabs their own stable IDs and `instanceOf` set to the declared ID. Use the same convention on a personal target. Withdrawing any instance archives that tab alone. Withdrawing a single fixed tab retires its grant. Each audience supports at most eight controls totaling 150 KiB and each view up to 48 KiB. Workers negotiating instances receive rejection code `capacity` for the combined limit. The shared address supports neither chat posts nor app notices.

With both `ui.tiles.v1` and `ui.instances.v1`, a tile button in the tab body may offer `tile.edit`. Its unique action submits exactly one named field, independent of the page form. The prompt requires `title`, `label`, `field`, `value` and `submit`. Use a trimmed nonempty line of at most 4,096 UTF-8 bytes for both the starting value and the submission. Older peers retain the tap action without editing.

With `ui.instances.v1`, a tab can start with a local search and entry control. Only the committed value goes to the worker, under the specified field and action. A choice sends its optional `value` or its label. Recent choices send their exact string. Input must be a nonempty trimmed line of at most 4,096 UTF-8 bytes. Older group peers receive the tab fallback in place of this control.

```json
{"type":"quickAdd","id":"find","field":"item","actionId":"add","placeholder":"Search or add","allowCustom":true,"options":[{"label":"Milk","aliases":["dairy"],"detail":"One bottle"}],"recent":["Oats"]}
```

An optional top-level input can use `submitActionId` to submit its named button on Return. Only a direct, enabled button without a confirmation or destructive style can be the target. To accept the placeholder on a menu prompt use `allowEmpty:true` and a placeholder. The worker receives an explicit empty string when the user confirms an empty prompt.

Shared action events include the actual `viewId`, the shared address in `target` and `destinationId`, and a private `actorGrant`. Use that grant only for a private keyboard. For temporary feedback publish a quiet keyboard with `feedbackOnly:true`, a single text block, no open request, and the original action's `requestId` in `feedback`. Feedback expires after one minute. To open a newly created tab only on the initiating device, publish it first, then include its exact `selectViewId` in private feedback for the same bot and destination. Devices must match the originating request. Personal actions can use feedback on the personal tab.

### Share or import a contact

Open **Share contact link → Copy link** and give the complete link to the other operator privately. Anyone with the link can present it for import on a compatible node. It carries profile information and a reference to the hosting node. It cannot start the bot or grant a human account. Imports respect **Direct messages** and can use groups on other nodes only under **All groups**. **Owner alerts** is exclusive to the hosting node owner.

On the receiving node, open **Bots → Add from link**, paste the link including its fragment, and click **Review bot**. Both nodes need connectivity. Verify the operator and home node ID through a trusted channel before selecting **Add bot**. Assign the contact locally. The hosting operator keeps control of the program, profile and credentials. **Replace link** invalidates the old link for future imports. Existing imports remain authorized.

### Direct message delivery and typing

Workers can [confirm delivery before replying](https://docs.peppermessenger.com/bots/v1/protocol.md#delivery-and-typing) and show typing during active work. For a bot DM, `saved` means the sender’s node accepted the message. A worker receipt, reply or acknowledgement advances it to `delivered` across paired devices. Bots never report a human read time. The typing lease lasts up to six seconds and uses the same temporary sync fields as ordinary typing.

### Decide who can read what

Workers that request [reaction feedback](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback) can see when someone adds, changes or removes a reaction on a bot message. The event identifies the message, chat and reacting person using opaque references. It contains no human message text, typing activity or read receipts. Devices should check `canReactToBots` on sync before offering direct reactions. The bot’s access settings still apply.

The worker receives eligible direct text and new group text that explicitly mentions the bot or replies to one of its posts. It gets message references, including pseudonymous sender and chat IDs. Typing its name as plain text does not trigger it. The bot protocol gives no roster, history, attachment bytes or quoted message contents. The group owner’s node and the bot’s host can process eligible messages. Explain who operates the bot and which external services, including AI providers, may receive text. Removing access cannot recall copies already delivered.

After the first connection, an offline worker can catch up on eligible events for up to 24 hours, with at most 256 pending events per bot per account archive. This includes groups owned by that account. Expiry, queue limits and access changes can prevent a reply. A worker may receive the same event again. Follow the [retry rules](https://docs.peppermessenger.com/bots/v1/protocol.md) and protect external actions against duplicate execution.

- **Remove from contacts** ends the personal assignment. A personal block also stops direct delivery. Group membership is separate. Remove the bot from the group to end that group's access.
- **Pause bot** disconnects the worker and stops delivery, replies, group posts and owner alerts. Resume and restart the worker when ready. Do not count on pending events surviving a pause.
- **Revoke and replace** disconnects the worker, invalidates the old token and issues a new one for the same bot. Update the worker secret and reconnect. Contacts and groups remain. Unacknowledged events can be invalidated.
- **Remove bot** permanently disables the hosted bot. Past conversations retain attribution. Creating another bot with the same name gives it a new identity. Deleting the node owner also ends bot administration on that node.

### Upgrade, back up and restore

Before an upgrade, stop the worker and node. Back up the [entire data directory](#upgrading-and-backing-up-an-archive) together, including `bots.sqlite`, SQLite sidecars, `bot-keys/`, all account archives and media. Encrypt the backup and restrict access. The registry holds token verifiers and encrypted copies. The separate per-bot key files make the tokens recoverable. Keep those files out of database exports. Preserve UID 10001 in Docker, mode 0700 on private directories and 0600 on key files.

With the same volume, run `docker compose pull node` and `docker compose up -d node`. Verify the expected node ID and bot permissions. Restart workers with their existing credentials after a normal upgrade. Confirm they connect and test the behavior you configured. For bots that send messages, verify sync on a second device.

**Restore in isolation.** Stop the previous instance and workers. Restore one consistent snapshot and start only the restored node with outbound and inbound traffic blocked except for local setup access. A registry restored without matching keys cannot authenticate affected workers. Use **Revoke and replace** if a key is unavailable. An older snapshot containing both registry and keys can revive revoked tokens, sessions, links, device grants and old assignments. Issue a fresh admin code, review devices, assignments and groups, rotate hosted tokens and replace shared links before reconnecting. Review imported bots and previously authorized nodes too. Link replacement alone cannot evict an existing import. Remove a hosted bot if that access must end.

### Clean up a disposable bot pilot

`pilot-purge` is an offline acceptance-test command. Use ordinary **Remove bot** for production. Prefer an isolated node. A live test can sync to paired devices and generate notifications.

1. Keep the harness's printed `--owner`, `--bot` and `--pilot` values for each test. The harness creates a local bot named `Bot pilot UUID` using that same lowercase UUIDv4 as the creation request ID. Renaming an ordinary bot does not qualify. Assign only to the owner. Never import or share it. Use at most one new, private group with the identical title, no other people or bots, no group picture and no attachments.
2. Finish pending work and mark test replies read. Stop the worker, **Pause bot** and remove its contact assignment. Leave the paused registry entry in place. Sign out the temporary device or revoke that device alone. Let any devices that saw the test sync with the updated node before cleanup.
3. Run `docker compose stop node` and take a protected backup. Substitute the recorded identifiers in the command below. This dry run checks the scope and rolls back the history changes.

```sh
docker compose run --rm --no-deps node pilot-purge --data /data --owner OWNER_ID --bot BOT_ID --pilot UUID
```

Only after the dry run verifies the expected pilot, repeat with `--apply`.

```sh
docker compose run --rm --no-deps node pilot-purge --data /data --owner OWNER_ID --bot BOT_ID --pilot UUID --apply
```

If a check fails, stop and investigate the recorded identities and scope. Never edit SQLite to bypass the checks. If cleanup reports that history was cleared but registry cleanup failed, keep the service stopped and retry the same verified purge. The archive commits before the registry.

After a successful purge, restart with `docker compose up -d node`. Check that the pilot bot, its conversation and test group are gone and unrelated chats still sync. Updated clients reconcile on their next sync. Automatic direct-chat cleanup requires a previously synced private pilot marker and a bot-capable node reporting that contact absent. Older or offline clients may retain local copies. Check each paired device and discard disposable test profiles. The command cannot remotely wipe devices, backups, notification previews or worker logs.

## Change your display name

Open **My Profile** from Settings on your phone or from the Chats menu on desktop. Edit your name and save. Names must be unique on your node, ignoring case, and fit in 100 UTF-8 bytes. Your account ID, passkey, photo and chat history stay the same.

Your other devices receive the new name on sync. Confirmed contacts on updated nodes receive it even if you never send another message. The node retries if a contact is offline or still needs to upgrade.

## Who sees your profile

Your contacts and people who share a joined group with you can see your name, photo and optional bio. Edit your bio in **My Profile**. Clear the field to remove it. Joining a group does not create a contact or grant direct messaging access.

Existing group members receive your current photo automatically when both nodes have upgraded and can sync. You don’t need to upload it again, exchange contact requests or post a message. Until then, the app can use the name from the signed group roster and show initials.

A pending invitation alone gives no access to photos or bios. Once a node learns that two people no longer share a group, it stops sharing profile updates through that group. A confirmed contact or another joined group can still provide access. Previously received copies cannot be recalled.

## Group photos

Any joined member can change the group photo or remove it to restore the member collage. New members receive the current photo when they join. Older nodes can still exchange messages and pick up the photo after upgrading. Changes to the photo do not create messages or unread counts.

A joined member can also choose to follow the portrait of a bot in the group. Compatible nodes follow future portrait changes for that exact membership. Older peers see the current photo. Replacing or clearing the group photo stops following. Removing the bot ends the link even if someone adds the same bot again. Choosing a portrait gives the bot no new access.

## Saved Messages

Saved Messages is a private chat for notes, links and files. It syncs across your devices through your own node. As with other chats, the node stores the contents. No other account receives them.

When `/v1/sync` returns `canSaveMessages: true`, use `account.id` as `peer` on the authenticated `/v1/messages` and `/v1/messages/image` endpoints. The node returns `delivered` when it saves the message. It adds no contact and sends no notification or federation traffic. Replies, edits and reactions work within the chat. Use deletion scope `me`. Skip typing indicators and receipts.

When `canLinkPreview` and `canSavedLinkPreview` are both true, the device that saved a public link can fetch its preview after the node accepts the message. The site can see the request. Paired devices sync the card and any removal through the account’s node. Opening or restoring saved history never triggers a fetch.

## Forwarding

A device can forward a message to Saved Messages, a confirmed contact or a joined group. The node copies the current text and reuses the stored attachment. A later edit or deletion of the original leaves this copy intact. Reply references, reactions and preview data stay in the source chat.

An attributed copy carries the original display name in `forwardedFrom`, including on subsequent forwards. This label comes from the forwarding node and does not prove authorship. Attributed copies cannot be edited. Hiding the sender sends an ordinary editable message. Removing a media caption also requires hiding the sender. These options leave file contents and filenames unchanged.

For attribution outside Saved Messages, the node first checks that all current recipients are online and support forwarding. Members joining a group with attributed history also need a compatible node. Hidden copies use the usual delivery rules for text and attachments.

## Log out or delete an account

**Settings → Account and privacy → Log out** revokes the current device and removes its local messages and drafts. Sign back in with the node QR and your passkey. If the node is unreachable, **Clear this phone only** removes the local copy and leaves the server session unconfirmed. An operator can revoke that device.

**Settings → Account and privacy → Delete account** requires an online device, typing `DELETE` and verifying the account’s passkey. The node erases that person’s archive, profile, invites and credentials, then rejects all their devices. Remove the obsolete passkey from your password manager separately. This cannot erase offline copies, backups or other people’s messages. A phone clears its local archive when it learns its session was revoked.

Contacts on updated nodes see **Deleted account** and keep a read-only chat. The node retries authenticated notifications to known contacts and pending requests for up to seven days. Until acknowledged or expired, it retains the endpoint key and remaining destination IDs. A retired member endpoint stays available for at least ten minutes to reject stale sessions. A node offline for the whole period may miss the notice. A recipient keeps the retired ID to prevent reconnection.

Deleting the owner keeps the node ID, setup QR, registration settings and other accounts intact. The node no longer has an owner account. Use the node QR for new members. New registrations get fresh account IDs and no automatic contact with the former owner.

## Push notifications

The standard image supports notifications without a node key or extra configuration. Each device opts in separately. Existing subscriptions survive upgrades. Allow outbound HTTPS to `push.peppermessenger.com` for enrollment and delivery. Keep the node clock synchronized because enrollment tickets expire in about a minute.

When a signed-in device requests a ticket, the node sends only its opaque claim to the push service. The node encrypts previews separately for each device that requests them. Chat delivery and sync work independently of push.

For cross-device notification clearing, open each app once so it can sync its subscription. The sender’s node needs no change. The node queues alerts for all subscribed devices. Reading a message on one device cancels its pending alerts and asks the others to clear it, even when icon badges are disabled. Background delivery is best effort. A device that misses the update can catch up on its next sync.

The gateway and Apple or Google can see delivery timing, the optional badge total and changes in a list of up to 16 opaque unread tags per subscription. These tags contain no sender names or account IDs. See [notification setup and troubleshooting](../../PUSH.md).

## Delete a message

Right-click or press and hold a message and choose **Delete**. In a direct chat, either person can delete a sent or received message for both people. Clear the checked option to remove it only from your own account. In a group, the author and the group owner can delete for everyone. Other members can remove only their own copy.

Deletion applies across devices as they sync. It removes the message from the transcript and gallery. Replies keep their own text. A node keeps identifiers and delivery proofs to prevent a delayed sync from restoring the content. Deleting only for yourself still allows delivery to others, including through the group's replication log.

There is no undo. A successful request confirms the local change. Other nodes and devices can be offline, running older software, or controlled by someone else. Deletion cannot recall screenshots, exported files, backups or previews people have already seen.

After the first deletion for everyone in a group, all member nodes need the updated protocol to keep syncing that group. If a previously signed edit arrives after a deletion, the group transcript still hides it. Removing those bytes from a forwarding node may require another sync with the author or group owner.

## Message edits

Only the author can change a message or caption in an active chat. Edits keep the original position, photo, reply, reactions and read status. Editing permanently removes the link preview and sends no new notification.

Sync shows the latest text and `editedAt` in Unix milliseconds. Both archives retain the original message for delivery and retry verification. The recipient can see the original before the edit arrives, including in notification previews. If the other node is offline or needs an upgrade, the latest edit waits without blocking new messages.

## Voice transcripts

Recognition runs on a sender's paired device. A shared transcript belongs to the original message in each participant's archive. Include it in the same privacy and backup policy as audio. The node accepts text from the author's authenticated devices and cannot verify its accuracy. A transcript is never a new chat message or a bot command.

When `/v1/sync` advertises `supportsVoiceTranscripts`, read `voiceTranscriptSharing: {enabled,revision}`. A null choice means the user hasn't decided. Only an explicit opt-in enables sharing. To update the choice, post `{enabled,revision}` to `/v1/messages/transcript-sharing`. Adopt the returned state and refresh on a conflict. Disabling sharing cancels open requests and preserves completed text.

For a new voice recording, send the enabled choice's `voiceTranscriptRevision` alongside the original message fields. For a group, also include the original `voiceTranscriptGrant` from the group snapshot. Never refresh these values on retries. A missing or stale choice or membership stamp skips transcription. Replies to bots and forwards cannot enroll a recording.

Only the sender's devices receive `needsVoiceTranscript` for eligible messages. For up to 24 hours, they can post `{sender,id,recipient,text}` to `/v1/messages/transcript`. Use the original recipient or group ID. Send plain text of at most 8,192 UTF-8 bytes. The first accepted text wins. Use the returned `voiceTranscript` even if it differs from the submission.

Supporting peers exchange transcripts directly with the author's node. Group delivery requires the original participant grants to remain active. Joining later does not grant access to earlier transcripts. Devices receive the text on the original message through normal sync. Deleting the message also removes its transcript from the affected archive.

## Chat photos, GIFs and video

Sending two to six still photos together creates a photo set. Each photo retains its own delivery, reply, reaction and deletion identity. Older receiving apps display separate photos. No timestamp matching or wire format upgrade is required.

When sync advertises `supportsCaptionReactions`, send `target: "caption"` alongside `emoji` in the direct reaction or group action. Use the ID and author of the album photo that owns the caption, even while another photo is visible. Read its `captionReactions` separately from each photo’s `reactions`. Omit the target to react to a photo. A null emoji clears only the selected reaction.

Direct caption reactions retry separately until the peer upgrades. Before the first group caption reaction, the node verifies support with current member nodes. HTTP 409 means the group could not confirm support. Once the signed history includes a caption reaction, joining or syncing that group requires a compatible node.

For one selection, generate one random UUID and use a distinct UUIDv8 submission ID per photo by replacing the third UUID field with `8a<count><index>`, for example `8a30`, `8a31`, `8a32` for three photos in order. Keep the RFC variant. The sender’s node derives a separate set of message IDs scoped to sender and destination, preserving that field. Match only still photos in the same chat from the same author with identical IDs apart from the index. Use the submission ID for your own messages and the message ID for received photos.

Sync reports `canSendVideos` for the local node only. An older remote node can block delivery of the clip and later messages. The sender’s app searches through the Pepper GIF service, downloads the selected clip and submits its bytes. Recipients play the archived copy without contacting the search provider.

Each account has its own attachment archive. SQLite keeps small payloads and references to larger files [stored by content](#upgrading-and-backing-up-an-archive). Message sync includes attachment metadata. A signed-in device can fetch the file from its account’s archive even when the other node is offline. Deleting an account removes its attachments from that archive. Recipients keep their copies. The push service gets no media bytes.

### Larger videos

For a standard H.264 MP4 over 64 MiB and up to 4 GiB, check `canSendExtendedMedia` and `canSendLargeVideo` in sync. Before uploading, send `largeFile: {action: "probe", peer, largeVideo: true}` to `POST /v1/messages/image`. For groups, replace `peer` with `group`. Require both `supported: true` and `largeVideo: true` in the response. Retry the probe before resuming a draft because the group membership can change.

Upload chunks as for [large originals](#large-originals). Publish with the same submission ID and `image: {kind: "video", width, height, size, uploadId}`. Every participating node must support larger videos, including new members replaying group history. Once your node accepts a larger video, use a compatible binary for archive recovery.

### Motion photos and HDR video

Pair a JPEG with its short movie or an AVC video with its HDR rendition in one visual message. Each pair has one submission ID, caption, reaction target and delivery receipt. Check `canSendExtendedMedia` and `canSendMotionPhotos` or `canSendHdrVideo` in sync. Check the destination with a `largeFile` probe using `motion: true`, `hdr: true` or both for a mixed batch. The response must confirm the requested features. Bots cannot receive these pairs.

* For motion, include `image.motionSize` (the final AVC movie length) and use the Motion Photo JPEG directory in `apps/node/src/motion.rs`. The complete file can be up to 8 MiB. The movie can be up to 4 MiB and four seconds. Including motion and audio is a per-photo choice.
* For HDR, include `image.hdrSize` (the HLG movie length). The standard AVC movie is followed by a top-level MP4 `uuid` box with ID `7b49453e-797b-4704-8918-4562ac3e31f0`. Its payload is a complete HEVC Main 10 HLG movie. Both renditions together, including the 24-byte box header, must fit within 64 MiB.

On upload, `image.size` is the total. Device sync and message responses give the ordinary JPEG or AVC size in `size` and the complete length in `pairedSize`. Request `paired: true` on each image or chunk read for the complete file. Choose inline or chunked reads using the requested representation’s length (chunked above 4 MiB). Without the flag the node serves the plain JPEG or AVC, even when the complete file uses chunks. Forwarding a pair also requires `paired: true`.

## Link previews

For Google Maps share links, update both nodes so the recipient can see the card. Older peers still receive the original link and subsequent messages. For groups, update every member’s node so any member can relay the complete card. Older nodes can still relay text or the original link. Message delivery works independently of previews.

For eligible public HTTPS links, the sending device can request the page or the site’s metadata endpoint on paste, before sending. A quick send reuses the pending lookup. The device can also fetch a preview after sending a link without a prepared preview. A dismissal stays local to the draft on that device, outside the draft sync payload. It uses oEmbed for supported X, Reddit and YouTube links and reads public page metadata for TikTok and Instagram. It leaves out tracking parameters when looking up these posts. If the site doesn’t provide usable metadata, the link still works.

The site and its image host can see the sender’s IP address and the time of the request. The node stores and forwards the title, optional description, original URL and optional thumbnail. Neither the node nor the recipient fetches the page to display the card.

Only the author can remove a preview. Removal syncs across devices and nodes, leaving the original text and clickable link intact. It cannot undo the initial request to the site.

When `canLinkPreview` is true, a synced message may include `linkPreview: {href,title,description?}`. When `canRichLinkPreview` is also true, a card may include `image: {jpeg,width,height}`. Social post URLs with share parameters or an `@` handle also require `canSocialLinkPreview`. Map URLs with share parameters or encoded place names require `canMapLinkPreview`. Additional public page query parameters and international paths require `canPublicLinkPreview`. Send the original link as the card URL. The sender can omit known tracking parameters when fetching metadata, but the node rejects a card that substitutes the cleaned URL. Older peers omit unsupported cards while retaining the message. Use standard base64 JPEG data up to 16,384 characters with the actual image dimensions, at most 640 pixels per side. The node checks that the URL matches a complete link in the original text, including any permitted query. A later update with `linkPreviewRemoved: true` permanently clears that message’s preview, even if an older update arrives out of order.

## Publish the image

Update `apps/node/Cargo.toml` and the lockfile. Run `gh workflow run node.yml --ref main` to verify the Linux AMD64 and ARM64 images without publishing. After provisioning the dedicated Pepper release key and enabling the repository release gates, an authorized maintainer can use `-f publish=true` to sign the release and publish `ghcr.io/friendlyventures/pepper-node` under the package version and `latest`. Verify a pull without credentials and a fresh Compose boot. The release excludes the web demo, build tools and source tree.

## Private proxy socket

Both `serve` and `relay` accept `--proxy-socket PATH` for an HTTPS proxy outside the container's network namespace. For example, pass `--proxy-socket /data/run/node.sock` and point the proxy at the corresponding host-side socket. The server still listens only on loopback for TCP. Share just the socket directory with the proxy, keep it private (0700), and give the proxy access to the 0600 socket. Use a separate directory per service. The bridge forwards raw streams including WebSocket upgrades and accepts up to 64 concurrent streams. It recovers stale sockets on startup and refuses to replace a live listener or a regular file.

## Share a contact

For people who already have an account, share from Chats. A contact link contains a public account ID, a self-chosen name and a separate, random invitation valid for 24 hours. The HTTPS page reads them from the fragment. The browser still has to trust the page code. For a direct handoff without loading the page, copy the full invitation and paste it into **Add contact** in Pepper. Treat the link as private until the other person claims it.

The first account to claim an invitation binds it to its account ID. The invitation alone never grants device access or permission to send messages. Pending requests survive restarts. The requesting account’s node polls the inviter on `pepper/contact/1` using the configured relays. Both participants have to consent. A rejected or expired claim disappears. Verify IDs out of band before approving. Each account can have up to 32 active invitations and 32 outbound requests.

## Device API

JSON requests and responses. Send `Content-Type: application/json` with POST and `Authorization: Bearer TOKEN` after authentication. Registration and recovery use the node ID from the setup link. Sync and messaging use the account ID returned in `account.id`. The owner’s account shares the node’s endpoint.

| Request | Result |
| --- | --- |
| `GET /healthz` | Unauthenticated process health, independent of peer connectivity |
| `POST /v1/logout` with `{}` | Revokes just this bearer token |
| `POST /v1/push` | `{action:"ticket",claim}` returns `{signature,expires}` for a claim of 64 lowercase hexadecimal characters. `{action:"subscribe",route,trigger,previewKey?,badge?,inbox?}`, `{action:"badge",enabled,inbox?}` and `{action:"disable"}` update this device only |
| `POST /v1/account/delete/start` with `{}` | Requires a device token. Returns a one-use passkey challenge bound to this device and action |
| `POST /v1/account/delete/finish` with `{session,credential}` | Requires the same device token and fresh assertion. Returns `{deleted:true}` after committing erasure |
| `POST /v1/guests/invite` with `{}` | Owner only. Returns `{id,code,expiresAt}` for one new person |
| `POST /v1/guests/cancel` with `{code}` | Owner only. Invalidates the unused invitation |
| `POST /v1/guests/start` with `{code,name,password?}` or `/v1/recover/start` with `{}` | Returns `{session,nodeId,options}` for registration or a discoverable assertion. Sessions expire after three minutes |
| `POST /v1/guests/finish` or `/v1/recover/finish` with `{session,credential}` | Returns `{token,account}` after verification. Use this token only with the returned account |
| `POST /v1/messages` with `{submissionId,peer,body}` | `{message}`. Use a fresh UUID per submission and reuse it on retry. Text must be nonblank and at most 4,000 UTF-8 bytes |
| `POST /v1/messages/image` | Send the same fields plus `image: {width,height,jpeg}` when sync reports `canSendImages`. The caption in `body` may be empty. Use standard base64 without a data URI prefix. Require `canSendPngPhotos` to send a static PNG with transparency in the same slot. Use JPEG for opaque photos. Both can be up to 384 KiB decoded and 1,600 pixels per side. For H.264 MP4 clips up to 4 MiB and 1,920 pixels per side, require `canSendVideos`, set `image.kind` to `gif` or `video` and use the same `jpeg` field for base64 bytes. Sync omits the bytes. Group sends use the same attachment format |
| `POST /v1/forward` | When sync reports `canForward`, send `{source,message:{sender,id},recipient,id,expectedEditedAt,hideSender,hideCaption}`. Use conversation IDs for source and recipient, including your account ID for Saved Messages. Supply zero for an unedited message and a fresh operation UUID per copy. Repeat the exact request to retry. Returns `{ok:true}` on local acceptance, 412 for a changed or unavailable source, 409 for a conflict or unconfirmed forwarding support, or 422 for unconfirmed file or voice support |
| `POST /v1/news` | Sync includes `news:{subscribed,readThrough,ack}` for Pepper News. Accounts start subscribed with no posts read. Send `{"subscription":{"subscribed":false,"seq":1}}` to unsubscribe. Increase the device sequence on each toggle and retry until sync acknowledges it. Send `{"readThrough":42}` independently to mark posts through that ID read. The highest ID wins across devices. |
| `POST /v1/mutes` | When sync includes `mutes:{peers,ack}`, send `{"changes":[{"peer":"…","until":-1,"seq":1}]}` for a contact, group or bot. Use an absolute Unix timestamp in milliseconds, −1 for forever or 0 to unmute. Send up to 64 changes in increasing device sequence order. Reuse the original sequence and deadline on retry. Sync returns active peer IDs mapped to deadlines and the last processed sequence for this device. When `mutes.scopes[peer]` exists, include that value as `scope` on the edit. Discard queued edits if this value changes after a group rejoin or bot reassignment. Retries, expired timers and stale edits can be acknowledged without applying a change. Keep unread counts, but suppress local message alerts for active mutes and for peers in `quietPeers` whose latest unread message arrived quietly. |
| `POST /v1/pin-layout` | When sync includes `pinLayout`, send `{rows,seq}` to change how pinned chats appear on all paired devices. Returns `{ok:true}` even for retries. |
| `POST /v1/forwarding` | When sync includes `forwarding`, send `{hideSender,seq}` to change the account’s default for new forwards. Returns `{ok:true}` even for retries. |
| `POST /v1/media-quality` | When sync includes `mediaQuality`, send one or both defaults, for example `{"photoQuality":{"value":"high","seq":1}}`. Returns `{ok:true}` even for retries. |
| `POST /v1/messages/edit` | When sync reports `canEdit`, send `{id,body,expectedEditedAt}` with the last known `editedAt` or zero for an unedited message. Only a photo caption can be empty. Returns `{message}`. A stale edit returns 409 unless the requested text already matches |
| `POST /v1/messages/delete` | When sync reports `canDelete`, send `{sender,id,scope}`. The scope is `me` or `everyone`. Returns `{ok:true}` |
| `POST /v1/groups` with `action:"createWithBots"` | Send a fresh UUID `requestId`, human `members`, optional `photo`, a `title` (required without humans), and one or more `bots`. Each entry includes `id`, `operator`, `accessRevision`, `profileVersion` from `bot.groupCreationVersion`, `allowGroup` and `allowUpdates`. A contact with `bot.groupCreation` set to `approve` requires explicit approval and `allowGroup:true`. For `allowed`, send `false`. Omit ineligible contacts. Only the hosting owner can choose `allowUpdates:true`. Retry an unchanged request with its original ID to get the current group without repeating invitations or restoring revoked permissions. |
| `POST /v1/groups` with `action:"addBot"` | When the creator’s group snapshot includes `group.botAdditionRevision`, send `group` (the ID), that `botAdditionRevision`, a fresh UUID `requestId` and one `bot` with the same fields and consent rules as an entry in `createWithBots`. Retry an unchanged request with the same ID. The response includes `ok:true` and `botAccessRevision`. Refresh and review again on 412. A 428 requires approval, 403 denies authority, 422 means a peer needs an update and 503 means a peer could not be reached. |
| `POST /v1/groups` with `action:"setupGroupApp"` | For an existing seat, send `group`, bot `id`, the current `posting.grant`, `botAdditionRevision`, `groupApp` equal to the reviewed member's `bot.groupApp.revision`, a fresh UUID `requestId` and `enabled`. Retry unchanged with the same ID. To opt in during `createWithBots` or `addBot`, include `groupApp` on the chosen bot using the contact's declaration revision instead. Omit the field for chat alone. Refresh stale reviews. Older nodes omit the declaration and reject the new action. |
| `POST /v1/groups` with `action:"delete"` | Include `group`, `sender`, `id` and `scope`. Only the message author or group creator can request `everyone`. Returns `{ok:true}` |
| `POST /v1/groups` with `action:"setPhoto"` | Include `group` and `photo`, a base64 portrait (same format as `/v1/profile`), or explicit `null` to remove it. Returns `{ok:true}` |
| `POST /v1/groups` with `action:"useBotPhoto"` | When a joined group has a member with `bot.canUseGroupPhoto`, send `group`, that member's `id`, and the current group's `photoRevision` and `botAdditionRevision`. Group sync returns `group.photoBot` while following. Refresh the roster and photo on a stale response. |
| `POST /v1/groups` with `action:"photo"` | Include `group` to fetch `{photo,version}`. Group sync exposes only `group.photoVersion`, an opaque cache key. Zero restores the default avatar. An absent key indicates an older node. |
| `POST /v1/image` | `{sender,id}` returns `{jpeg}` for an attachment in the authorized account’s archive, or 404 if none exists |
| `POST /v1/file-preview` | When sync advertises `supportsVoiceWaveforms`, `{sender,id,group?,voice:true}` returns `{waveform}` with 48 levels from 0 to 255 for a visible voice message. This read does not mark it as heard or download the audio. |
| `POST /v1/contacts` | `{action:"invite"}` returns `{code,expiresAt}`. Use `{action:"request",peer,name,code}` to claim one. For a protected link use `inviteProtected` and `requestProtected` with the separate six-digit `pin` string. `listInvites` returns outstanding invitations without secrets. `revokeInvite` takes the invitation `id`. When sync reports `canRequestGroupContacts`, use `{action:"requestGroup",peer,group}` to ask another member to connect. The recipient decides with `{action:"approve",peer}` or `{action:"decline",peer}`. |
| `POST /v1/presence` | `{active}` renews or withdraws the authenticated device’s 35-second foreground lease. Only send this when sync includes `online`. |
| `POST /v1/activity` | `{peer,typing?,receipts?:[{id,read}],reaction?,linkPreview?}`. Up to 100 receipts for messages from this contact. For a preview, send `linkPreview: {id,preview:{href,title,description?}}` for your own message. Set `preview` to `null` to remove it permanently |
| `POST /v1/profile` | Send either `{name}` when sync reports `canEditName` or `{photo}` with a 160×160 JPEG or a static square PNG with transparency (48–160 pixels per side). Use up to 24,576 standard base64 characters without a data URL prefix, or send `null` to remove the photo. Name changes return `{ok:true,name}` with the trimmed name. A duplicate name returns 409. |
| `POST /v1/profile` during signup | Send `{photo,initial:true}` for the optional signup photo and its retries. If any photo was ever set or removed, the node leaves the photo and version unchanged. Either outcome returns `{ok:true}`. For ordinary edits omit `initial` or send `false`. Non-boolean values return 400. Older nodes ignore this flag and treat retries as ordinary photo edits. |
| `POST /v1/profile` with `{bio}` | When sync includes `bios`, send up to 160 Unicode scalar values. The node trims whitespace and returns `{ok:true,bio}`. Send an empty string to remove the bio. Sync returns a map of visible nonempty bios keyed by account ID. |
| `POST /v1/photo` | `{id}` returns `{version,photo}` for yourself, a confirmed contact or a member of a shared joined group. Use the version in the sync response’s `photos` map to refresh a cached photo. |
| `GET /v1/sync?after=0` | `{account,canInviteGuest,canLinkPreview,canRichLinkPreview,canSavedLinkPreview,canSocialLinkPreview,canMapLinkPreview,canPublicLinkPreview,canSendImages,canSendVideos,canEdit,canForward,canDelete,canEnablePush,canPreviewPush,canSyncInbox,inbox?,typing,online,photos,contacts,incoming,outgoing,messages,deletions?,cursor,more}`. Contact lists and requests refresh independently of the message cursor. Up to 100 changes per page. Persist the cursor with the merged messages and deletions and repeat using `after=cursor` while `more` is true |

When sync reports `canSyncInbox: true`, clients can include `inbox: true` with `subscribe` or `badge`. The response includes `{ok:true,inbox:{scope,revision,active}}`. Subsequent syncs include the same snapshot for that device. Compare revisions within one subscription scope only. The active tags describe which alerts to keep. Use the account unread count for badges.

The node advertises `supportsMentions` on sync. When supported, send and edit requests can include `mentions` alongside the plain `body` for text or captions. Each entry is `{id, start, length}` with an account ID and a UTF-16 range over a single name in the body. Up to 32 sorted, non-overlapping ranges can reference other joined members or the direct recipient. The displayed spelling can outlive a rename. Only link a profile by its ID and only while it belongs to this chat. A replacement body replaces its mentions, and forwarding keeps only the text.

Mention metadata travels alongside the original message during ordinary delivery, without a separate lookup. Direct delivery and repair negotiate support in the existing handshake. Group metadata is signed by the author against the original post and its roster. Older nodes and group history relayed through them may show plain text. No changes to the original event, signature or history checkpoint are required.

Direct and group sync include `unreadRevision`. Combine counts from completed pages with matching revisions. Reads can change the unread set without changing either message cursor or the total. The final authenticated direct sync page includes `unreadIds`, the newest 128 unread messages across the account, grouped by sender or group ID and ordered newest first within each chat. Use the same message IDs for receipts. A missing ID outside this window does not imply a read. Keep using `unreadByPeer` for full counts and when connected to older nodes.

After caching a window, request `/v1/sync?after=N&unreadRevision=R` with its revision. An unchanged revision omits `unreadIds`. An empty object means all messages are read. Discard the cached revision when changing accounts or rewinding. Older nodes reject this parameter, so omit it until the node reports support.

Accounts have an endpoint public key `id` and a local display `name`. Merge messages by `(sender,id)`. Each has a UUID `id`, `sender`, `recipient`, `body`, `createdAt` in Unix milliseconds and `status`. Outgoing messages include `submissionId`. An update to an older message moves it to the end of the change feed. Status changes can be coalesced. A fresh device starts at cursor zero, regardless of peer availability.

- `quickReactions` lists seven emoji in display order for this account. The node weighs the latest 128 active reactions across direct chats, groups and Saved Messages. Each 32 newer choices halve a vote's weight. Emoji scoring more than one vote come first, followed by unused defaults. Clients on older nodes use the defaults when the field is absent.
- Both direct and group sync include `typing` and `typingRemainingMs`. The map gives the time left for each active chat ID, up to 6000 ms. A sync does not renew the timer. For groups, the last active member determines expiry. A new message clears only its author’s hint. Typing is temporary and never enters the archive.
- Group contact requests appear in `incoming` and `outgoing` with the shared group ID in `viaGroup`. Both nodes must support `pepper/group-contact/1`. Each checks its own roster and follows the original membership grants. Pending requests last up to 24 hours and end when either membership ends. Declining silences further group requests from that account for 24 hours across all groups. Once accepted, contacts can message privately even if they leave the group.
- `online` lists established contacts with an active client on a compatible node. Clients renew every 12 seconds while focused. The last device leaving the foreground clears presence. Separate, temporary `pepper/activity/1` frames carry only the remaining lifetime in seconds. Live leases exist only in memory and always clear on restart.
- `lastSeenMinutes` maps offline contacts to the approximate age of their last foreground renewal. Each account's SQLite database keeps only the latest observed minute per established contact for up to 24 hours. Removing the contact or deleting the account erases it. The node shares this time only with the account's paired devices. It never sends the timestamp to peers or push providers. A crash can lose recent changes awaiting a batch write. Missing entries mean the time is unknown.
- Direct messages use `saved` for **Sent** and `delivered` when the recipient’s node confirms storage. Older direct archives and clients may have `sent` for the same storage confirmation. The apps display both confirmed states as **Delivered**. A device sync can corroborate delivery. Only an active chat read receipt advances the message to `read`. Incoming messages are `received`. Devices retry queued receipts. Nodes exchange receipts, temporary typing activity and profile photo changes with trusted contacts over `pepper/activity/1`.
- Groups use `sent` for local storage. Each original recipient’s authenticated batch acknowledgment or verified contiguous history advances delivery for that account. The author’s node reports `delivered` once every original recipient has the post and `read` when all of them have read it. Membership changes never supply missing receipts. Solo posts stay `sent`.
- API errors include `{error}`. Invalid requests return 400, bad codes or tokens 401, invalid registration passwords or disallowed contacts 403, conflicting submission retries 409, closed registration 410 and a full outbox 429. The archive caps the pending queue at 4,096 messages.

If a restored archive receives a cursor beyond the position it last issued to that device, sync returns an empty page with `rewindFrom` equal to the requested cursor, a lower `cursor` and `more: true`. Check the account and the exact local cursor before accepting it. Keep local messages, read state and queued work, then resume sync at the lower cursor. Change numbers alone can look valid again after a restore.

Both sync feeds can return `deletions` with `{sender,id,submissionId?}`. Group deletions also include `group`. Scope local storage by conversation, sender and message ID. Drop pending sends matching your own submission IDs. Apply removals even if the original hasn't arrived and keep their identifiers so a late response cannot restore them. Clients upgrading from a version that ignored deletions should replay both feeds once from cursor zero.

### Foreground call signaling

Check authenticated sync for `callsVersion: 1`. This flag describes the signaling API only. A device with a working voice engine sends `POST /v1/calls` with `{"action":"sync"}` on foreground and every 15 seconds. The node grants a 45-second foreground lease. Both normal sync and call state pages carry a device-independent `callsRevision`, an opaque safe integer that changes on restart. Refresh call state when normal sync returns a different value from the last call snapshot. Ignore ordinary message wakes with the same value. Never use this revision as a history cursor.

On subsequent refreshes include `after` with the last completed history sequence. To check an open conversation, include `probe` with its peer ID on entry and during refreshes. The `peers` array includes only the eligible requested contact and the peer of a call visible to the requesting device. Other actions do not take `probe`. A single handshake negotiates presentation receipts with `pepper/calls/3`, media with `pepper/calls/2`, or the original voice protocol `pepper/calls/1`. The node caches successful checks for up to 15 seconds on v3 and v2 and 30 seconds on v1. Negative checks last 5 seconds. A call stays on its negotiated protocol. Never scan a whole address book.

- Choose an account returned in `peers`. Send `action: invite`, `peer` and a fresh UUIDv4 `id`. Retry using the same ID. Ringing expires after 30 seconds. An unanswered ring can still become a missed call if the recipient backgrounds the app during those 30 seconds. The recipient can `accept` or `decline` by ID. The caller can `cancel` before acceptance. Either participating device can `end` after acceptance.
- The wire state `ringing` means an invitation is pending. Show **Calling…** until the outgoing call has `active.ringing: true`. Only then show **Ringing…** and play ringback. A foreground recipient with `callsRingback: 1` sends `{"action":"ringing","id":"<call UUID>"}` once its incoming controls appear. A system call uses its scoped channel instead. The first valid receipt wakes the caller without identifying or counting devices. It confirms presentation, which can be silent. It never claims an answer. Older homes or devices can still connect without a receipt.
- Only the initiating and first answering devices see the connected `active` call. Connected here means the invitation was accepted. Verify the media path separately before starting a call timer. The `signal` action takes the same call ID, an increasing positive safe integer `generation` and up to 16 KiB of UTF-8 `data`. Only the latest remote generation is available in `active.signal`, so send a complete negotiation snapshot. Address changes and candidate exchange belong here after consent. Signaling may use ordinary relays and is visible to the participating homes. Never send audio, video, screen contents or private keys through this interface.
- The response includes `active`, `history`, `more`, `seen` and `missed`. Times are Unix milliseconds. With no `after` cursor the latest 100 completed rows arrive in ascending sequence order. For catch-up supply `after: 0` then request each next page using its last `seq` while `more` is true. Send `action: seen` with `through` set to a displayed sequence. Retrying the same or an earlier cursor cannot move it backwards. This cursor is shared across paired devices and separate from message unread counts.
- A device losing authorization loses access to the call. A restart interrupts transient calls. History contains peer IDs, direction, call IDs, initial invitation mode, timestamps and outcomes. Negotiation data stays in memory. Deleting the account clears that account’s call history.

#### Background ringing

From Pepper Node 1.1.9, a foreground response with `callsRingVideo: 1` lets an enrolled phone send `ringVideo: true` during regular sync if the app and native ring worker support video invitations. Older registrations retain voice-only delivery. A foreground presentation on that phone suppresses a duplicate wake. Other devices are still eligible. The system answer accepts audio only. Enabling video later requires the same device to return to Pepper and explicitly start its camera.

Pepper Node 1.1.4 and later offer background ringing to every account over Iroh without operator setup. The foreground call page advertises `callsRing: 1` for trusted one-to-one voice calls. Each phone must separately opt in, obtain OS permissions and enroll with the call gateway. Availability depends on the gateway, native runtime and provider delivery. Ordinary message notifications alone never enable ringing. When the foreground response includes `callsRing: 1`, check `ringRegistered` for this device. False means the registration is missing, expired or revoked. A gateway 410 removes only the rejected registration and wakes clients. A delayed failure cannot remove its replacement.

Use the Iroh device frame path `/v1/calls/ring`. It has no HTTP handler.

- With the normal paired device token, send `action: register`, the existing message `route` for that same device, gateway-issued `callRoute`, `trigger` and `expires` (Unix milliseconds, at most 30 days away), and a new device-generated `credential` of `ring1.` followed by 32 random bytes in lowercase hex. Keep that scoped credential in native protected storage. The node stores its digest. Renew before expiry. Send `action: disable` to remove the registration, revoke the gateway capability separately and clear local state. Removing the paired device or replacing the message route also removes its registration.
- Ring and stop pushes use a fresh opaque event UUID per device and invitation, with the original 30-second deadline. No contact name, account ID, call ID, address or offer is included. Deduplicate native and foreground UI by `active.ringEvent`. Track the deadline locally and reconcile with the owner even if a stop never arrives.
- Use the scoped credential as the device frame token with `{"event":"<UUID>","request":{"action":"resolve"}}`. A current event returns `version` and `active`. A canceled, expired or losing invitation returns `active: null`. Treat failed authentication as loss of access. The credential grants no mailbox or history access.
- When the scoped response includes `callsRingback: 1`, send `request.action` of `ringing` with the resolved `request.id` only after CallKit accepts that report or Android confirms that invitation’s notification is present. Resolving the event alone never confirms presentation. Skip the receipt after a stop, rejection, expiry or answer.
- Send subsequent requests in the same envelope with `request.id` set to the resolved call ID. Use `sync` for a read, and `accept` or `decline` only after explicit action. Only the selected device receives a connected call. Send `lease` every 15 seconds after acceptance to maintain its 45-second lease. When the native phone UI owns the call, ordinary sync can still read the current call and history. Only the native heartbeat renews that voice session. Returning to the app does not add camera or screen sharing capabilities. The same scope supports `signal`, `end`, socket observation and participating-home negotiation for that accepted instance. Signal only connection metadata. Never send media over push or signaling. A node restart restores valid registrations and ends transient invitations.

#### Adding video after a system answer

Wait for the native voice connection before offering visual controls. When the foreground `/v1/calls` page includes `callsAdoptVisual: 1`, the **same paired device** that answered can send the following sync with its full owner token. Use the current incoming call’s `active.id` and `active.ringEvent` and the device’s actual media capabilities.

```json
{"action":"sync","adoptVisual":{"id":"<call UUID>","event":"<event UUID>"},"media":{"video":true,"screenSend":true,"screenReceive":true}}
```

Omit `holding` and `probe`. Both devices must have published their connection signals. Only the winning owner sees `active.adoptVisual: true`. A repeated request with the same capabilities leaves the call unchanged. The wake credential cannot request this upgrade. The native heartbeat still owns the audio lease.

Check `active.peerMedia` and confirm both media engines are ready on the current direct connection. Starting the camera or sharing a screen requires a separate user action. Keep voice connected if the capability is absent, a home only supports voice, or an upgrade fails. After a conflict, refresh the current call before retrying. Never carry a request over to another invitation.

#### Three-person voice on one home

Check for `callsGroupVoice: 1` on the foreground call page. An opted-in device sends `{"action":"group","op":"sync"}` to the authenticated owner endpoint `POST /v1/calls` every 15 seconds and when `callsRevision` changes. This renews a separate 45-second foreground lease. Continue regular call sync independently to advertise one-to-one capabilities. A group command never renews or changes those capabilities.

- Include `probe` with the open group ID (`group:<creator endpoint ID>:<UUID>`) to check eligibility. The response names the group in `eligible` only if all three human members are available on this home, opted in, idle and authorized against the same signed roster. Pairwise contact links are unnecessary. A device may omit the probe to receive invitations and history.
- Start with `{"action":"group","op":"start","group":"<group ID>","id":"<fresh UUIDv4>"}`. Use the same call `id` and `action` for subsequent commands. Each invited person explicitly chooses `op` of `join` or `leave` within 30 seconds. The first device to join owns that seat. Use `leave` to exit. A pending seat reserves the account against simultaneous calls.
- Read `active.state` (`invited`, `waiting`, `joining` or `connected`), admitted `members`, pending `joining` and device-specific `edges`. Each edge carries a distinct server-issued UUIDv4 in `id`, a `peer` account ID and local `role` of `caller` or `answerer`. Use this edge ID for the pair's media session. Only the two selected devices see that edge's negotiation.
- Send `op` of `signal` with `peer`, `edge`, increasing positive integer `generation` and opaque string `data` up to 16 KiB. The other endpoint sees this offer under `signal` for 30 seconds. Send `ready` with `peer`, `edge`, local `generation` and `peerGeneration` after establishing the connection. Both sides must acknowledge the current generations. Report failure with `failed`, `peer` and `edge`. No media travels through this API.
- The first pair connects before the third member receives both edges. A failed or timed-out third join preserves the connected pair. An established edge failure or changed roster interrupts the room. Each pending edge has a 30-second connection deadline.
- `active` is null when this device has no current session. Times are Unix milliseconds. Group history has its own `seq` cursor. Omit `after` for the latest 100 completed records or pass the last group sequence to read subsequent pages in ascending order. Outcomes are `completed`, `missed`, `declined`, `canceled` and `interrupted`. History excludes offers and addresses. Restart interrupts active rooms and account deletion clears that account's group call history.
- Group pages include the account's group history read cursor `seen` and unread group invitation count `missed`. Send `{"action":"group","op":"seen","through":12}` with the highest group history sequence the user has seen. Only completed history may be acknowledged. Older or duplicate acknowledgements have no effect. A change wakes paired devices through `callsRevision`. Direct call history has its own cursor and missed count.

#### Continuing an accepted call in the background

When authenticated `/v1/sync` reports `callsContinuation: 1`, the two selected devices can keep an accepted call alive in the background. Use the same heartbeat interval and send `{"action":"sync","holding":"<call UUID>"}` to `/v1/calls`. Omit `probe`. The node accepts an optional `after` cursor and the usual device `media` flags. Omitting `media` keeps voice only. Private home forwarding still needs both devices’ separate consent renewals.

A continuation renews the 45-second lease only for that connected call. It cannot start or answer another call. The response contains only the active peer in `peers`, with `history: []` and `more: false`. Keep the last foreground history, counters and revision. Stop refreshing the old call if `active` is null. A sibling device or a late heartbeat for an earlier session cannot take over or extend the current call.

On foreground return, send a regular call sync without `holding` to catch up history and become available again. Older nodes lack the capability flag. Do not substitute a foreground registration in the background.

#### Video and screen sharing

When normal sync includes `callsMedia: 1`, include the device's capabilities on **every** call sync. For example, a phone able to receive presentations but unable to share its own screen can send `{"action":"sync","media":{"video":true,"screenSend":false,"screenReceive":true}}`. Omitting `media` renews voice alone. These flags describe device support and confer no permission to capture anything.

- For an open contact, include `probe` as above. Offer a video call only for a contact returned in `videoPeers`. An invitation with `mode: "video"` rings only eligible video devices. The destination checks its leases again on receipt. Voice is the default when mode is absent. The initial mode stays in `active.mode` and `history[].mode` even if capture changes later. Older records default to voice.
- Answer a video invitation with `mode: "voice"` to keep the answering camera off, or explicitly choose `mode: "video"`. A caller can turn off their own camera while ringing. Once connected, only the two selected devices can see `active.peerMedia`. Wait for it before enabling controls. Camera changes require video support on both sides. Sharing requires local send and remote receive support. The reverse direction is independent.
- Send `{"action":"camera","id":"<call UUID>","enabled":true}` or the corresponding `screen` action. Set `enabled` to false to stop. The fields `camera`, `peerCamera`, `screen` and `peerScreen` in `active` report intent only. Require an explicit local action and OS permission for capture. Never start a sensor based on signaling alone.
- One person can present at a time. The caller’s home orders simultaneous requests. A remote answerer waits for a call wake and refreshes while `active.screenPending` is true. Start only after the current request has `active.screen: true`. A refusal clears pending without granting permission. An already known conflict returns HTTP 409. Stop immediately on local cancellation, lost authorization or lost support. Screens, cameras and presentation decisions are never archived.

#### Optional address observation

Only an authenticated Iroh device session gets `callsObservation: 1` in call state pages. After acceptance, the two participating devices can each ask their own paired home how a fresh voice socket appears to it. Use the endpoint ID from the paired device URL and verify that the authenticated owner matches that ID. Ignore any observer suggested by another caller. Skip observation if the flag is absent.

1. Before publishing a signal, send `{"action":"observe","id":"<call UUID>","generation":1,"endpoint":"<voice endpoint ID>"}` to `/v1/calls`. Use a fresh endpoint and an increasing local generation. The reply contains `version`, `owner`, up to eight IP socket `addresses` and `ttlMs` of at most 5000. The peer never receives this reply.
2. Dial only that authenticated owner from the voice socket with `pepper/voice-observe/1`. Require an IP path, send no application data and hold the connection open.
3. Repeat the owner request with `action: observation`. A null `address` means the handshake is pending. Retry briefly within the original deadline. A successful report contains `version`, `owner`, `endpoint` and a single observed IP socket `address`. Confirm it once against the open connection and generation. An observation does not establish Internet reachability.

Each participant has one slot, with at most 64 outstanding permits across the process. Expiration, ending the call, losing authorization or publishing that generation invalidates an outstanding permit. A stale request returns 409 and capacity limits return 429. These two requests never return history or advance call revisions. Keep addresses and proofs transient.

#### Optional participant home forwarding

By default no forwarding listener starts. To let **one participating account** on this node host private voice calls, run the node with Iroh devices and set `PEPPER_CALL_HOME` to that account’s endpoint ID, an `@`, then one to four comma-separated IPv4 or bracketed IPv6 socket addresses of the same family. Only use addresses that lead directly to the dedicated UDP listener. For example, a deployment with a LAN address and a separate external mapping could use `<participant-id>@192.0.2.12:9081,198.51.100.12:49081`, replacing both documentation addresses with its own reachable addresses. Private and unique-local IPv6 addresses work between participants that can reach them.

The listener binds the first port on all interfaces of that IP family. Set `PEPPER_CALL_HOME_PORT` to override the local port when it differs from the advertised mapping. Use a dedicated, available, nonzero UDP port. The node does not create this mapping or open the firewall. Routing is unavailable if either device cannot reach the listener directly or the path cannot carry 1200-byte datagrams. Unset the option and restart to disable hosting. The account archive stores a distinct listener key on first opt-in and erases it on retirement. Retired and missing accounts cannot host.

Only the two devices participating in an accepted call may use the following actions through the authenticated Iroh device channel at `POST /v1/calls`. Check for `callsHome: 1` first. The flag describes control support. A call can have no available hosts.

1. Send `{"action":"homes","id":"<call UUID>"}`. Each available entry in `homes` lists a participating account `host` and its pinned `listener` ID. No addresses are returned yet. For transient failures, explicit discovery may retry after 5 seconds and then after 15 seconds, up to three attempts per call. Never substitute a key or address from a chat message.
2. For each selected host send `offerHome` with `id`, `host`, a positive increasing `generation` and `device: {leg, media}`. Generate fresh outer and inner endpoint IDs for each trial. Repeat the same offer until `peer` contains the other device’s pair. Discard the trial if the listener changes. Both homes can be tried independently.
3. Both devices explicitly send `home` with `id`, `host`, `generation`, `listener`, `caller: {leg, media}` and `callee: {leg, media}` in the original call order. The host requires identical approvals. Only `ready: true` returns `addresses` and `ttlMs`. Connect directly to the pinned listener, then authenticate the other media endpoint end to end. Control may use regular signaling relays. The dedicated listener never uses them, dials other homes, or decodes media.
4. Renew both approvals every five seconds. The earlier consent expires after at most 15 seconds. Each slot has a four-hour ceiling, a ten-second setup limit and a 64 KiB/s traffic budget per direction including overhead. Send `releaseHome` with the same fields to withdraw consent. Stop on expiry, authorization loss or call end. During partition, remote revocation can take until the outstanding lease expires. Use new IDs and a higher generation for another trial.

### Media quality

Authenticated sync includes `mediaQuality` with `photoQuality`, `videoQuality`, `photoQualityAck` and `videoQualityAck`. Both defaults start at `standard`. Other choices are `dataSaver` and `high`. Changes apply to new picks. A draft retains its own choices, and retries reuse the prepared media.

Keep separate increasing positive safe integer sequences for photos and videos on each paired device. Send only changed defaults. Retry the latest edit with its original sequence until the corresponding acknowledgement reaches it. Paired devices wake without a message. On older nodes, keep edits locally until sync advertises support.

### Pinned chats

Authenticated sync includes `pinLayout: {rows,ack}`. By default, pins appear as large circles. Set `rows` to true to show the same chats as rows at the top of the list. Switching layouts preserves the pins and their order.

Keep a separate increasing sequence of positive safe integers for layout changes on each device. Queue offline changes locally and retry the latest with the same `seq` until `ack` reaches it. If sync omits `pinLayout`, keep the local choice until the node supports it. Changing the layout wakes other paired devices without sending a message.

### Forwarding preference

Authenticated `/v1/sync` includes `forwarding: {hideSender,ack}`. The default is false. The picker can still override this choice for a single forward. Each `/v1/forward` request carries its own sender and caption choices, including on retries.

Apply changes locally while offline. Use increasing positive safe integers for `seq` per device. You can coalesce edits and retry the latest with the same sequence until the device’s `ack` reaches it. The node ignores sequences it has already acknowledged. Each new write wakes paired devices without creating a message. Older nodes omit `forwarding`, so retain the local choice and wait for support before sending it.

### Private chat drafts

`/v1/sync` advertises `draftRevision`. Absence means the client should keep drafts local. A revision change wakes paired devices without inserting messages or sending a notification. Only the user's home account stores the text. The node operator has access to it, as with conversation history. Other accounts, conversation partners and bots do not receive it.

Use authenticated `POST /v1/drafts` with `{after, changes}`. Begin with `after: 0`. Pass an empty array to fetch changes or one edit with `{peer, seq, body, mentions?, reply?}`. The reply contains only the message sender and ID. A blank body without a reply clears the draft. Media bytes, local file references and in-progress message edits stay on the composing device.

The result contains `{revision, ack, changes, more}`. Persist the returned revision with the merged page, including clears, and request the next page while `more` is true. Changes contain the latest value per conversation. A clear has an empty body and no reply. If the node restores an older snapshot and returns revision zero, refresh the synced copy and keep pending local work.

Queue offline edits locally. Send them in ascending device sequence order and retry with the same sequence until acknowledged. The node accepts the last new write to a chat and ignores repeated sequences. An acknowledgement must never retire a newer edit. Keep drafts larger than 16,000 UTF-8 bytes, 26,000 JSON-encoded body bytes or 32 mentions local until they fit. Normal message size limits still apply when sending.

## Reusing attachments

A device can submit an existing attachment in a direct or group send. Keep the metadata and replace `image.jpeg` with `image.sha256`, the lowercase hexadecimal SHA-256 of the exact decoded attachment bytes. The node only reuses content visible in the authenticated account. A hit submits the message immediately. On HTTP 428, retry with the original bytes and the same submission ID. Older nodes reject the digest form with HTTP 400. The full upload form still works.

Each account stores one copy of the bytes, shared across direct messages and group posts. Deleting a message releases its reference when the content is no longer needed. An outstanding delivery or a signed group post needed for history can keep the bytes alive after **Delete for me**. Once the last reference is gone, the node removes the stored bytes. Federation still delivers complete attachments to peers.

### Large originals

When sync advertises `canSendLargeFiles`, use the authenticated `POST /v1/messages/image` route for originals over 4 MiB through 4 GiB. Use a stable submission UUID for `largeFile.id`. The `status` action takes the ID and total size and returns the next byte offset. Send `put` with that ID, size, offset and standard base64 `data` in 1 MiB chunks, with a shorter final chunk when needed. Check the returned offset. After interruption, resume at the node's reported offset. Unpublished uploads expire after 24 hours idle. Each account can stage 32 files or 16 GiB in total, whichever comes first.

Publish the message with the same submission ID and `image: {kind: "file", name, size, uploadId}`. Direct and group delivery require compatible nodes. Download on demand with `largeFile: {action: "get", sender, id, offset}` using the visible message ID and including `group` for a group post. Large originals deduplicate on disk by chunk. Uploading a new copy still transfers bytes from the device.

### Upgrading and backing up an archive

Stop the node and back up its **entire data directory** before upgrading. Include the people directory, SQLite files and sidecars, the [bot registry and keys](#upgrade-back-up-and-restore), and any `node.sqlite.media` and `node.sqlite.chunks` directories. Preserve permissions. Restore the whole snapshot together. Only restore a snapshot with a compatible version. Keep the original archive intact until you verify the restore.

Backups include last-seen minutes and may retain them beyond the live database's 24-hour window. Protect and expire backups accordingly. On startup the node discards expired and future minutes and entries for missing contacts. Restoring a backup never marks a contact online. Older versions without this feature do not prune these rows.

The node upgrades each account to schema 4 on open. SQLite retains message references, manifests and small payloads. Ordinary attachments over 256 KiB move into that account's private `node.sqlite.media` directory, keyed by SHA-256. Large originals use SHA-256-addressed blocks in `node.sqlite.chunks`. Identical bytes are shared within an account.

Existing attachments remain readable during migration. The node checks up to 128 rows and moves up to four attachments per batch on open and during maintenance. It verifies durable file contents before committing the SQLite change. Interrupted batches retry. Allow spare disk space for the migrated files. SQLite reuses freed pages and the database file may keep its previous size.

## Direct message recovery

With both nodes upgraded, trusted contacts compare the sequence and digest of the latest received original over `pepper/repair/1`. They check on startup, periodically and after delivery gaps. If the recipient restored an older backup, the sender can replay the missing tail of acknowledged messages, including photos and current captions. Recovery does not create new unreads or enqueue push alerts. Pending messages still require ordinary delivery receipts. Update clients too so they can resume sync after a restore.

Keep independent backups. Repair requires intact identities, contact relationships and the sender’s originals. It cannot reconstruct lost outgoing history, previous unread state, reactions or changes to messages already present. A missing or conflicting original at the reported checkpoint pauses outgoing delivery to that contact across restarts. Restore a known-good copy of the sender’s archive from before the conflict was recorded and verify both histories before resuming.

## Direct connections

Iroh can start a connection through a relay and switch to direct UDP when it finds a working path. This applies separately to the app’s connection to its own node and to each connection between nodes. A first message may travel through the relay while Iroh checks the network. Older peers and networks that block UDP continue to work through relays. Desktop QR pairing between the phone and computer stays on the relay.

Docker Compose needs no change for automatic routing. Allow outbound UDP and reply traffic for direct connections, and keep outbound HTTPS available for relays. Docker, routers and firewalls can prevent a direct path even on the same Wi-Fi. Keep the setup page private. Publishing its TCP port on the internet will not improve the messaging connection.

On Yeet OS with UDP lease support and a dedicated private LAN address for the service, use the current Pepper Compose template. It includes `x-yeet-udp-leases: true` under `services.node`. Pepper Node 1.1.2 or later requests a temporary LAN mapping for each account’s Iroh socket. No manual port publishing or router configuration is needed. Pepper withdraws the LAN address if the lease ends and continues using Iroh’s other routes. The setup page and device API stay private.

For an existing Yeet deployment, recreate the service using the updated template and the same archive. A node binary update alone leaves the old Compose settings in place. An explicit `PEPPER_IROH_ADDR` keeps manual port assignments in use. To switch to automatic mapping, remove that setting, the corresponding UDP publications and any dedicated UDP port preservation option together. Keep existing access restrictions in place.

If devices on a trusted LAN keep using a relay, set `PEPPER_IROH_ADDR=<LAN_IP>:8783`. Replace `<LAN_IP>` throughout with the Docker host’s stable LAN IPv4 address. Publish only the owner’s port and the assigned ports of active members who need direct access. Use the same port inside and outside the container. If your network driver ignores the host address, leave these mappings disabled.

With the owner on `8783`, the node assigns each member a distinct port from `8784–8847`. The first member gets `8784`. For an owner and that member, the Compose mappings are `<LAN_IP>:8783:8783/udp` and `<LAN_IP>:8784:8784/udp`. Check each member’s saved `.iroh-port` in their archive before adding a mapping. Remove unused mappings when members leave. Keep the owner port fixed and include hidden files in backups. Relay fallback stays available.

If Wi-Fi works directly but mobile data stays on relay, check whether your container network uses the same UDP source port for discovery and for new peers. A different port can prevent a direct connection.

[Yeet OS supports UDP port preservation](https://github.com/yeetrun/yeet-os/blob/1dce4b48e5d0c36add9cfa363fb47153e7d8dada/yeet/website/docs/payloads/containers.mdx#preserve-a-dedicated-udp-port-on-the-lan) for dedicated ports. If Pepper already has exclusive use of UDP port 8783 and publishes it as `8783:8783/udp`, add the following option to its existing network in Compose. Recreate the service network for the change to take effect. Keep all existing access restrictions in place.

```yaml
networks:
  default:
    driver_opts:
      dev.catchit.preserve-udp-ports: "8783"
```

Test with a fresh connection from outside the LAN. Other routers and carriers can still require a relay.

To troubleshoot, temporarily set `PEPPER_LOG_PATHS=1` on the node and inspect `docker compose logs node`. Look for `role=device` on device responses and `role=federation` on outgoing direct messages. The path is a snapshot at write time. A connected relay can stay available while traffic flows directly. These diagnostics omit addresses, account IDs and message contents.

When a device connection that reached a response closes, `role=device summary` shows the initial and last selected paths and milliseconds from acceptance to the first observed direct path (`first_direct_ms=-1` if unknown or never observed). The `direct`, `relay` and `unknown` counters cover QUIC bytes received (`rx`) and sent (`tx`) by the node across the whole connection, including protocol overhead. A nonzero `missed` means the path history is incomplete. Keep logs private since byte counts can reveal transfer sizes. This adds one event-driven observer per device connection while enabled and skips wake connections.

## Relay failover

Stock nodes and native clients know Iroh’s US East and US West relays. Each account starts listening on East. After four seconds without a connection it tries the next relay, keeping the same endpoint key. It stays on a healthy fallback. Outbound connections try the configured addresses, so peers can use different listening relays. Setup codes and invitations still contain the same account or node ID. No extra service or credentials are required.

Upgrade nodes and native clients together. Older clients know only East. Cached sync reads can reconnect after three seconds of silence. A write can still time out during a switch. The transport never automatically repeats a write that might have reached its destination. The outbox retries messages with the original submission ID.

For a private network, repeat `--relay URL` on `serve` for each approved relay, preferred first. Any explicit list replaces the defaults. Use HTTPS except on loopback. One explicit relay disables failover, including in the isolated local demo. Stock apps do not learn private relay addresses from links. A custom deployment must configure matching client and node relay sets.

Both stock relays are operated by the same provider. A provider-wide outage or a network partition preventing access to a peer’s listening relay can still delay delivery. Detection time also depends on transport timeouts and queue backoff.

## Trust and limits

Nodes authenticate peers using Iroh endpoint keys. A peer that knows an endpoint ID can learn network addresses during connection setup, before the node checks account credentials or accepts a contact. This can happen even if the connection stays on the relay. Your device connects to your node, and other nodes connect to yours. Public address publication and automatic router port mapping remain disabled. Relays can observe endpoint identifiers and traffic patterns. Node operators can read the conversations they store. This pilot has no device-to-device encryption.

Under `pepper/federation/1`, one bidirectional stream carries a bounded JSON event and a receipt for its UUID and SHA-256 digest. Attachment events use version 2 and append a NUL separator and raw JPEG, PNG or MP4 bytes to the JSON header. The receipt covers the complete frame. Each contact has its own ordered queue. The sender retries the original bytes until the peer confirms storage. The receiver checks both endpoints, sequence and event identity. A conflicting replay or sequence gap never earns a receipt. Without a valid receipt, that contact's queue waits indefinitely. Both nodes must overlap online with a reachable relay path. The phones can sync later.

If direct messages stay **Sent**, check the sending node’s container logs for `DM delivery stalled`. After three consecutive failures, the node reports the stage and whether an attempt timed out, then repeats at most every five minutes for that stall. A temporary tag links the warning to `DM storage confirmed` on recovery. The tag resets on restart. These entries omit names, addresses, IDs, message text and attachment bytes.

- For `connect`, check that both nodes are online and can reach the relays. For `outbox`, check the sending node’s archive and storage.
- For `upload` or `awaiting_storage`, verify that the receiving node supports the queued message format. An older receiver can hold up later text in the same direction while replies still work. Update the receiver and allow automatic retries to finish.
- For `verify_receipt`, check both node versions and the peer’s logs. Never clear the queue or mark an unverified message delivered.

Protect the data directory as a credential. It holds plaintext history and the node’s private key. Use encrypted storage. Stop the service before making a filesystem copy of the entire directory, including SQLite sidecars. Never operate two copies of one identity. Restoring an old snapshot can resurrect device grants, lose messages or conflict with peer sequences. Lost-key recovery, identity rotation, spam controls, automated backups and public enrollment are outside this proof of concept.
