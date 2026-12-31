# Private notifications

Enable notifications separately on each Pepper installation. In Chats on mobile, tap **Set up notifications** and choose **No previews** or **Previews**. **Not now** dismisses the offer. On Mac, **Set up notifications** opens Settings. Each installation has its own permission, delivery route and preview key.

In [Settings → Notifications](apps/mobile/src/app/settings.tsx), choose **Previews**, **No previews** or **Off**. You can start with generic alerts. Your node encrypts previews and your device decrypts them for display. System lock screen settings still apply.

On iOS, Android and macOS, Pepper remembers the choice for each account on this device. Signing out clears the preview key and retires the route. Signing back in with the same account restores enabled alerts through a fresh registration after sync, if system permissions allow it. Older installations that only recorded a prompt response and have no matching subscription need a new opt-in. Windows uses its live desktop session for notifications.

## Message previews in chats

Choose **Previews** to see an incoming message in its chat while Pepper reconnects. Windows already shows messages from its synced history.

Long messages may appear shortened, and attachments may show a caption or label. Opening a preview sends no read receipt. Once the chat syncs, you can act on the full message. Generic alerts and reactions never add a message to the chat. If a preview is missing or expired, the chat updates on the next sync as usual.

Each device keeps its own encrypted previews for up to 16 active alerts. They expire one hour after arrival. Pepper never saves a preview to your message history.

## Contact requests and group invitations

Open an alert to review pending requests and invitations. Opening it leaves the decision to you. This works for requests from a contact link or a shared group. Windows needs Pepper running, including in the system tray.

With previews on, the alert shows who asked and, for a group invitation, the group name when available. With previews off, it says **New request or invitation**. Neither adds to the unread message count. Answering on another device clears the alert when your devices sync.

## Reaction notifications

You can get an alert when someone adds or changes a reaction to your message in a direct or group chat. The same notification settings apply. Previews show the person and emoji without quoting the message. Generic alerts keep those details private. Windows receives alerts while Pepper is running, including in the system tray.

Reactions do not increase unread message counts. Opening the conversation while the app is active queues acknowledgments for known reaction alerts, even offline after a restart. On reconnect, the app checks those entries against the node’s current alert list before clearing them across devices. A later reaction has its own entry. Removing a reaction clears its alert without sending a new banner. An Android launcher may show a dot while a notification is active.

## Reply from a notification

With previews enabled, expand an incoming message notification and choose **Reply**. On Windows, keep Pepper running in the system tray. A reply goes to the conversation shown in the notification, even if you have another chat open. Replies to group messages go to the group.

Pepper offers the action only when it can identify the destination on this device. Generic alerts and previews that could not be decrypted have no reply field. Open the app once after upgrading to finish setup, then test with a new message.

Replies use the same outgoing queue as messages sent in the app. If the node is offline, open Pepper to check delivery or retry. Replying does not mark the rest of the conversation as read.

## Notifications across devices

A new message queues an alert for every subscribed device. Foreground, Focus and system settings can suppress banners.

Reading a message on any device cancels its pending alerts. The node also sends the updated unread list to the other subscribed devices so they can clear matching alerts. This works even when icon badges are off. Dismissing an alert alone leaves the message unread.

**Background updates are best effort.** Apple may delay or skip silent delivery, especially after a force quit. A late Apple alert can still appear as a quiet **New message**. The next successful sync removes stale alerts. Older builds keep their existing notification format.

Each push snapshot holds up to **16 alerts** across all conversations. One slot goes to the latest pending request or invitation if there is one. Unread messages take priority for the remaining slots, then other requests and reactions in order of arrival. Older alerts may drop out even while their messages remain unread. The account total and per-chat counts include all unread messages.

## Set up and troubleshoot a stock node

1. Run `docker compose exec node pepper-node --version` in the Compose directory. Update the image tag first if pinned, then run `docker compose pull && docker compose up -d` with the existing volume. The stock image supports push without operator enrollment or extra containers.
2. Check outbound DNS and HTTPS access from the node to `push.peppermessenger.com` on port 443. No inbound port is needed. The command below tests reachability without a device token. Expect HTTP 204 when the gateway can load both provider signing keys and the route key. A 503 indicates a gateway configuration problem. This local check makes no provider calls.
3. Open the app and wait for the node to connect. Allow system notifications and choose a mode under **Settings → Notifications**. Keep the app open during verification. Use a signed production build on Apple devices. On Android, check Google Play services and enable **Settings → Apps → Pepper → Notifications → Messages**. Reopen the app if it was force-stopped.
4. Wait 90 seconds after each challenge. The gateway allows three unconfirmed attempts per installation in a 15-minute window. After three failures, let that window expire. Successful verification clears the attempt counter. To test delivery, background the app and have a contact send a new message. Keep the chat closed on other devices. Mobile clients suppress foreground banners. Reading elsewhere cancels pending alerts.
5. If the node returns 502 **Push registration unavailable**, check the host clock and gateway availability. The node allows five seconds for a direct HTTPS response and rejects redirects, malformed responses and tickets outside its expiry window. Report only the app and node versions, platform, approximate time and error status. Keep device tokens, claims, proofs, invitations and message content private.

```sh
docker compose exec node curl -sS -o /dev/null -w '%{http_code}\n' --max-time 10 \
  https://push.peppermessenger.com/v1/health
```

### Android subscription repair

Pepper shows setup issues under **Settings → Notifications** and checks the subscription on the first successful foreground sync and when reconnecting. If the node reports a missing route, the app renews the gateway lease and restores the same notification mode. An expired lease requires another delivery challenge. Authentication failures and network errors never authorize a repair.

### Investigating a missed alert

First check whether the message is still unread on another paired device. A visible conversation there can mark it read and cancel the pending alert everywhere. Check the affected device’s notification settings, Focus or Do Not Disturb, and whether Pepper was open. Windows and Linux show local alerts while running. Their first sync establishes a baseline and does not replay older messages.

A node queues a hint for 60 seconds. An offline device may receive fewer alerts than there are unread messages. Reopen Pepper and let it sync. If the message itself is missing, investigate message delivery separately. For a report, note the approximate time with time zone, app and node versions, platform, connection state, alert mode and whether another device showed the alert. Leave out account identifiers, credentials and message contents.

After restoring an older node backup, review paired devices and access first. A restored inbox may have a revision older than the one your device remembers. If alerts stop for an opted-in device after that restore, choose **Off** in notification settings while connected. Then select your preferred mode again to register a fresh inbox and check your incoming call preference.

An HTTP 204 from the send endpoint can also mean that the gateway recognized an earlier submission. Neither that status nor the health check establishes whether the OS displayed an alert.

## Unread counts

The node counts incoming messages that no device on the account has marked read. [Chats](apps/mobile/screens/ChatList.tsx) keeps the last confirmed counts per conversation, even with notifications off. Reading a visible message updates the local count and queues its receipt in SQLite. Tapping or dismissing an alert alone leaves the message unread.

On reconnect the app sends pending reads and waits for direct and group history to catch up before replacing local counts. The node sends a shared unread revision and up to 128 of the newest unread message IDs across the account. The client reuses that list while the revision matches. If the two pages disagree, it retries once and keeps the last confirmed counts until they agree. Older nodes supply counts alone. Outside the exact ID window, the app estimates which messages are unread from the newest locally unseen arrivals. Gaps from reads on another device can affect the estimate. Only messages actually read generate read receipts.

Cached counts populate Chats on launch. The app waits for fresh counts before restoring the OS badge or establishing the Windows notification baseline, so startup cannot overwrite newer pushes with an old total. On iOS, Android and macOS a local read can also update a known badge total while offline.

Each device that opts into notifications and allows badges also subscribes to the account total. **The gateway and Apple or Google can see this number**, even in generic mode. Per-chat counts stay on the authenticated sync connection. The app checks permissions on return and reconciles missed pushes against the node. Changing badge permissions keeps the preview key intact.

For upgraded subscriptions the gateway and provider also see an opaque device scope, a revision number and up to 16 alert tags. Even without the badge total, the number of tags and changes to the list reveal notification activity. The same message has a different tag on each subscription. No sender identifier, contact name, photo or conversation identifier appears in this list.

- **macOS** shows the unread total on the Dock icon when badges are allowed. Notification clicks restore Chats and preserve the open conversation and draft.
- **iOS** displays the total on the app icon when Badges are allowed. A count of zero removes it.
- **Android** checks the Messages channel’s badge setting. Depending on the launcher, an active notification may show a dot or a number. Dismissing it can remove the badge. A count update alone never creates a notification.

## What we need to host

Run one small push gateway for the official builds, separate from the Iroh relay and the [OTA Worker](apps/backend/cloudflare.config.ts). It holds the publisher’s APNs and FCM credentials. Distributing those credentials in the public node image would let any operator impersonate the publisher. Nodes make outbound HTTPS requests only. With the gateway disabled or down, [foreground sync](apps/mobile/useMailbox.ts) and federation still work. An independent publisher can run a gateway with its own signed clients and credentials.

The gateway sees provider addresses, opaque routes, IPs, timing and sizes. Apple or Google sees routing metadata, a generic fallback or encrypted data, and the approximate preview size. **Neither needs plaintext previews.** The recipient’s node already reads the conversation. Preview encryption protects the path from that node to its device. It provides no protection against a malicious node, a compromised client or someone reading an unlocked notification. This pilot still lacks device-to-device encryption.

[Signal offers similar display choices](https://support.signal.org/hc/en-us/articles/360043273491-In-App-Notification-Options). Its [APNs alert](https://github.com/signalapp/Signal-Server/blob/main/service/src/main/java/org/whispersystems/textsecuregcm/push/APNSender.java) prompts the [iOS extension](https://github.com/signalapp/Signal-iOS/blob/main/SignalNSE/NotificationService.swift) to fetch and process messages. [Signal Android](https://github.com/signalapp/Signal-Android/blob/main/app/src/main/java/org/thoughtcrime/securesms/gcm/FcmReceiveService.java) also schedules a fetch. Pepper can skip opening Iroh or reaching an intermittently available node during the notification deadline by including a small encrypted preview.

After provisioning, verify that replaying an encrypted payload after opt-out reveals no message body. For optional live delivery checks, use an isolated test account on an iPhone, a signed Mac build or Android with Google Play services.

## Operating the gateway for official clients

1. Deploy [the push Worker](apps/push/cloudflare.config.ts) as `pepper-push` on `https://push.peppermessenger.com`. From the repo root run `npm ci`, `npm test -w pepper-push` and `npm run build -w pepper-push`. Use the Cloudflare CLI from `apps/push` for deployment. Keep workers.dev, preview URLs, request logs and tracing off.
2. Create fresh Worker secrets `PEPPER_APNS_KEY` (complete production .p8 PEM), `PEPPER_APNS_KEY_ID`, `PEPPER_FCM_EMAIL` (service account in `fv-pepper-push`), `PEPPER_FCM_KEY` (PKCS#8 private key) and `PEPPER_ROUTE_KEY` (32 random bytes encoded as 64 lowercase hex characters). Store them in a secret manager. The [APNs adapter](apps/push/apns.js) pins the production endpoint, team and topic. Development APNs tokens need a separate deployment and build.
3. Keep installation storage exclusive to Pepper. Preserve it and `PEPPER_ROUTE_KEY` across deployments. The Worker encrypts addresses with this key and derives a separate ticket signing key using HKDF with `pepper/push/v1`. Rotating it requires reenrollment. Confirm the health check above, rate limits and a full challenge on each platform before rollout. The health check cannot verify external permissions or delivery.
4. For iOS and macOS, enable Push Notifications and [Communication Notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications) on the **host app** `com.friendlyventures.pepper`. Regenerate the host profiles. Verify the signed host has `com.apple.developer.usernotifications.communication` set to true and lists `INSendMessageIntent` in `NSUserActivityTypes`. On iOS verify `aps-environment` is `production`. Ship a new binary for entitlement changes.
5. For Android, use the Firebase project `fv-pepper-push` and register `com.friendlyventures.pepper`. Grant the [FCM adapter](apps/push/fcm.js) service account only `cloudmessaging.messages.create`. The [Android build](apps/mobile/ANDROID.md) uses a local Expo module for [Firebase installation IDs](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids). Auto-init is disabled. Once the user opts in, the module registers, checks the installation ID on foreground and listens for changes. Verification is data-only. Updated subscriptions use data messages for both generic and preview alerts so the native service can remove individual notifications. Older generic subscriptions keep FCM automatic display. Opt-out calls `unregister()`.
6. For macOS, the [release script](apps/desktop/macos/scripts/release.py) embeds separate Developer ID profiles for `com.friendlyventures.pepper` and `com.friendlyventures.pepper.preview`. Renew both profiles when replacing the signing certificate. Set the repository secrets `PEPPER_MAC_PROVISION_PROFILE_BASE64` and `PEPPER_MAC_PREVIEW_PROVISION_PROFILE_BASE64`. Verify the signed app has `com.apple.developer.aps-environment` set to `production` and the signed extension shares only the preview key group. Local builds without that APNs entitlement hide push settings.
7. Pair the phone with a stock node. In Chats, tap **Set up notifications**. Cancel and verify that the app stays off. Choose **No previews**, allow the system prompt and keep the app open during verification. Follow the retry limits above. Put the app in the background and have a contact send a new message. Check that the alert hides the sender and message. Repeat with previews enabled. Verify opt-out from Settings and repeat with the node offline.

## Delivery flow

1. **Verify one installation.** The [client](apps/mobile/push.native.ts) hashes its APNs token or Android Firebase installation ID with fresh random proof. The Android address includes the `android:` prefix. The authenticated device submits only this claim to its node, which forwards `{claim}` over HTTPS to the [gateway](apps/push/worker.js) at `POST /v1/ticket`. The gateway signs a ticket valid for 60 seconds. This rate-limited endpoint issues no delivery credentials.

   The device sends its address, proof and ticket directly to the gateway. The gateway checks the signed claim and sends a one-use challenge through APNs or FCM. The device must return the challenge with the initiating proof. Only then does the gateway store the encrypted address and hashes of separate management and trigger credentials in a per-installation SQLite Durable Object. Successful verification replaces the previous trigger. The route is a stable digest of the platform and device address, so nodes comparing routes could correlate the same installation.

2. **Subscribe.** Authenticated `POST /v1/push` actions `ticket`, `subscribe`, `badge` and `disable` use the existing [device transport](apps/node/src/device.rs). The account archive and device token determine ownership. The node stores the trigger, opaque route, badge preference and optional preview key. Management stays in device secure storage. The gateway never receives the account ID, Iroh endpoint or device session credential.
3. **Queue once.** [Store::receive](apps/node/src/store.rs) inserts [push jobs](apps/node/src/push.rs) in the original SQLite transaction, once per subscribed device on first acceptance. Each device can have up to 16 pending alerts (eight on older subscriptions) and one silent refresh, expiring after 60 seconds. Reads cancel pending alerts for those messages and queue a refresh for devices with inbox sync or badges enabled. Each account’s worker checks the latest state at dispatch and sends outside the database lock. It can contact up to four devices at once, with only one request in flight per device. It takes the earliest due job first, preferring a silent refresh only on a tie. After a successful alert, it waits for the gateway’s three-second cooldown before sending other alerts already queued for that device. Transient failures back off with jitter. Replacing a pending refresh keeps its retry deadline to reduce pressure on the shared gateway budget during repeated reads.
4. **Send a hint.** The gateway checks the route, trigger, event ID, expiry and optional inbox. It rechecks the route after provider authorization, suppresses acknowledged retries and returns 410 for a stale route. Throttled alerts return 429 so the node can retry. Firebase backoff applies to that installation’s message alerts and badge updates. If the provider asks the gateway to wait past the job’s expiry, the message remains available through sync. APNs uses the message tag as its collapse ID for updated clients. FCM keeps distinct message alerts separate. Delivery is best effort. An ambiguous provider timeout may still produce a duplicate. Provider acceptance never advances receipts.
5. **Refresh or revoke.** On foreground the client checks permission and token, renews at most daily and re-enrolls after token changes or a lapsed 30-day lease. On opt-out it unregisters and contacts the gateway directly, even if its node is down. A failed gateway removal leaves a secure storage marker for retry. Revoking or deleting a device cascades to its route and jobs on the node. If the phone is offline, gateway state expires after the lease. Already dispatched alerts can still appear briefly.

## Which alerts to keep

On nodes advertising `canSyncInbox`, the client requests `inbox: true` in its `subscribe` or `badge` action. A device can opt in even when badges are disabled. The response and subsequent authenticated syncs include the device’s snapshot. The node also sends it with alerts and read updates.

| Field | Meaning |
| --- | --- |
| `scope` | Opaque 32-character lowercase hex value bound to a subscription. Replacing the route rotates the scope. |
| `revision` | Nonnegative safe integer that advances when an alert enters or leaves the inbox. Compare revisions only within the same scope. |
| `active` | Up to 16 distinct 32-character lowercase hex tags for active alerts in newest-first order. A new entry gets a new tag even after earlier entries are removed. |
| `id` | The current alert’s tag, always in `active`. Absent from sync and silent refreshes. |

The node queues a request alert only when a new incoming request or invitation becomes pending, and only for subscriptions with inbox sync. Existing requests stay quiet on upgrade. The gateway and providers see the same `kind: "request"` for both. APNs puts it in `body.kind` and FCM in `data.kind`. The encrypted preview contains only `sender` and `body`. There is no chat identifier or reply action. Deploy the gateway before enabling request alerts on nodes.

Authenticated sync also returns up to 16 outstanding `reactionAlerts` in ascending entry order. Each contains `entry`, `peer`, `sender` and `emoji`. When a chat is in view, send `{ "action": "seenReactions", "entries": [123] }` to `/v1/push` with only the entries observed for that chat. A later replacement has a different entry. These details stay out of the gateway payload except for the encrypted preview.

Apply the latest snapshot to remove alerts outside `active`. Ignore older revisions. Different alerts can share a revision, so use the message tag to distinguish them. A silent push carries `badgeOnly: true` even when it omits the badge. It carries no preview and creates no alert.

## Preview and revocation rules

Generic mode sends no sender identity or message text. For previews, the device generates a fresh 256-bit key and sends it only to its authenticated node over Iroh. The node seals UTF-8 JSON with sender and body (at most 1,500 bytes, truncating long messages) using AES-256-GCM, a fresh 12-byte nonce and the authenticated context `pepper-preview-v1`. Updated subscriptions include `senderId` only inside this ciphertext. The gateway accepts a bounded, unpadded base64url envelope of nonce, ciphertext and 16-byte tag.

For direct and group messages the encrypted preview can include a `message` object. Its `scope` and `tag` must match the current subscription and active alert. It also carries the message `id`, `createdAt` and the local sync cursor `entry` for the direct or group conversation. When space allows, `message.body` preserves line breaks lost in the banner. The client uses the message identity and cursor to retire the preview as sync catches up, even when the message has changed or been deleted.

For still photos, the sealed `message.photo` can include the original width and height, a `captioned` flag and a small JPEG thumbnail (up to 96 pixels per side and 1,024 base64 characters). The same 1,500-byte limit applies to the whole preview. Dimensions alone are enough to reserve space. Album position comes from the message ID. Only synced messages enter storage, the gallery and read receipts. Windows builds notifications from local sync instead of receiving a remote push.

With previews enabled, the device [caches up to 64 contact photos](apps/mobile/pushInbox.ts) for notifications, prioritizing recent chats. It looks up the decrypted sender ID locally and falls back to initials on a gradient. The gateway sees neither a plaintext image nor a photo URL. The operating system controls placement of the sender, app icon and name.

On iOS and macOS, the [notification extension](apps/mobile/modules/pepper-preview/extension/Communication.swift) donates an incoming interaction to SiriKit with the sender’s display name, image and a handle specific to the subscription. Siri can use this for suggestions. **The donation excludes the message body.** If communication notifications are unavailable, the extension tries a local image attachment. Generic alerts skip this step. Disabling previews or signing out clears the notification photo cache and requests deletion of Pepper’s donated interactions.

The device removes its key and clears delivered alerts before requesting a downgrade. The node removes pending jobs on key changes. A missing key, stale ciphertext or failed authentication yields a generic alert. On iOS and macOS the shared Keychain item is device-only and accessible after first unlock. Android imports a decrypt-only key into Android Keystore. No client needs to run JavaScript, connect to the node or mark a message read to show a preview.

## Platform rollout

| Stage | Implementation and prerequisites |
| --- | --- |
| 1 · Gateway | The pilot uses a separate Cloudflare Worker with encrypted route storage, scoped secrets and no request, payload or token logging. Verify [HTTP/2 to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns) after gateway changes. [Local workerd can behave differently](https://github.com/cloudflare/workerd/issues/4841). If unreliable, move the provider adapter into a small HTTP/2-capable service. |
| 1 · iOS | Enable Push Notifications for `com.friendlyventures.pepper` with a production [topic-specific APNs key](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) distinct from App Store Connect credentials. Separate [development and TestFlight production](https://developer.apple.com/documentation/bundleresources/entitlements/aps-environment). Verify [native Expo registration](https://docs.expo.dev/push-notifications/sending-notifications-custom/) and tap handling. Native notification changes require a new binary. Send visible alerts because [silent pushes are throttled](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app). |
| 2 · Rich previews | iOS uses a separately signed [Notification Service Extension](apps/mobile/modules/pepper-preview/extension/NotificationService.swift) with a generic fallback. [Android](apps/mobile/modules/pepper-push/android/src/main/java/com/friendlyventures/pepper/push/MessagePreview.kt) receives high-priority data and posts a local notification. Android may suppress delivery when the app is force-stopped. |
| 3 · macOS | The [AppKit bridge](apps/desktop/macos/macos/Pepper/Bridge/PushNotifications.swift) uses the iOS production APNs topic and route prefix (`ios:`) with a distinct Mac token, subscription and Keychain. The Mac [entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.aps-environment) enables registration. The [service extension](apps/mobile/modules/pepper-preview/extension/NotificationService.swift) reuses the iOS decryptor with a [Mac data protection Keychain item](apps/desktop/macos/macos/Pepper/Bridge/PushPreviewKey.swift). |
| 3 · Web | For a real HTTPS client use [Web Push](https://developer.mozilla.org/en-US/docs/Web/API/Push_API), VAPID, endpoint restrictions and a service worker. [iOS web apps](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) require installation and a user gesture. Keep the loopback demo and node setup page out of enrollment. |
| 3 · Other clients | Windows and Linux can start with local alerts while running. Consider [WNS](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/push-quickstart) for Windows and an optional [UnifiedPush distributor](https://unifiedpush.org/users/distributors/) on Linux or Android without Google services. |

## Release checks

Run the relevant automated checks for push changes. Use the scenarios below to guide regression coverage. Live device trials are optional for every release. Record which scenarios ran and whether they exercised a real provider.

- Enable previews on one device and generic alerts on another. Receive a contact request via a link, a request from a shared group and a group invitation. Check that opening each alert shows pending requests without accepting or sending a reply. Resolve each from the other device. Confirm that sync clears the alert and leaves unread counts alone.
- Enable alerts on two devices for the same test account. Receive messages from two contacts with both apps in the background. Read one chat on one device. Check that the other chat’s alerts remain on the second device. Repeat with badges off and a missed silent push, then reopen the app to check reconciliation.
- Test old and new subscriptions together, reordered refreshes, multiple alerts sharing a revision, replacement subscriptions and more than 16 unread messages. Verify counts still include older messages.
- Check a cached sender photo and initials for a contact without a photo. Verify that generic mode omits both and that SiriKit receives no message body.
- On an installed Developer ID build, use **Settings → Notifications** to choose **Previews**, **No previews** or **Off**. Keep Chats active during enrollment. Check that a new unread message alerts on the Chats list, while viewing another conversation and in the background. A focused transcript gives visible messages 800 ms to sync their read state before the banner decision. If sync is slow, an alert may still appear briefly. Check Dock counts, notification clicks and opt-out.
- On mobile, confirm that enabling notifications from Chats shows previews by default. Verify that **Not now** stays dismissed and that an upgrade preserves generic subscriptions without offering enrollment again.
- Replay the same federation event, crash after commit, retry through a gateway outage and verify bounded retries, correct per-account fan-out and unchanged receipts.
- Use unique test names and messages. Check that push requests contain neither in plaintext, generic alerts reveal no sender, previews stay within the account and failed decryption gives a generic alert.
- Test ciphertext tampering, a notification extension timeout and a locked device before first unlock. Verify that unavailable previews fall back to **New message** without a sender or photo. After unlocking and locking again, check that previews respect lock screen settings.
- Test opt-out, OS denial, foreground, background, cold launch, force-stop, Doze, offline node, key rotation, logout and deletion with in-flight messages. Confirm catch-up and correct tap destinations on real TestFlight and Android builds.
