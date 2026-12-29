export const privacy = `
<p>Friendly Ventures is the name I use as the individual developer of Pepper Messenger. This page covers Pepper and this website. For privacy questions or requests, email <a href="mailto:support@friendlyventures.org">support@friendlyventures.org</a>.</p>

<h2>Who can read your messages?</h2>
<p><strong>Choose a server you trust.</strong> Pepper calls each server a node. Your node and the nodes serving your contacts store and deliver messages. Connections between devices and nodes, and between nodes, are encrypted and authenticated. Messages aren’t end-to-end encrypted. Node operators can read what their servers store.</p>
<p>Your node uses your account ID, display name, optional photo, contacts and group memberships to identify you and connect you with others. Participants and their nodes can receive your profile information, messages, files, voice recordings, reactions, edits and delivery and read status. Participants can see when you’re typing. New group members can see earlier messages and files.</p>
<p>When Pepper is in the foreground on any of your devices, your node shares a temporary online status with your direct contacts through their nodes. Once you’re direct contacts, the other person’s node stores only your latest approximate activity time in its account database so it can show when you were last seen. This time survives restarts and expires after 24 hours. Removing the contact clears it sooner. Older backups can still contain it. Pepper keeps no history of last-seen times.</p>
<p>When trying a direct connection, your device and your node can see each other’s network addresses. Nodes can also exchange network addresses with one another. Network providers and relays can process connection details such as IP addresses, endpoint identifiers and timing to route traffic. Independently run nodes have their own storage, backup and access practices. Ask the person who invited you who operates your node.</p>

<h2>Voice calls</h2>
<p>Before you first make or answer a voice call on a paired device, Pepper explains how calls share IP addresses. Letting a call ring or declining it doesn’t turn on your microphone or send the caller your IP address for the call.</p>
<p><strong>Once someone answers, each person’s device can learn the other’s IP addresses.</strong> The calling device and the first device to answer exchange connection details through their nodes, including temporary identifiers, network ports and local or public IP addresses. Both nodes can see these details. This exchange can happen even if audio never connects or the call later uses a node. A public IP address can reveal your approximate location.</p>
<p>After you answer or someone answers your call, Pepper can ask Iroh discovery servers which public IP address and port your device is using. These servers can see that address and port during the call. They don’t receive call audio.</p>
<p>Pepper uses your microphone for the call and sends encrypted audio directly between the devices when possible. The devices can also test a backup route through either person’s node if its operator has enabled forwarding. That node can forward encrypted audio and see connection timing and traffic volume. Public relays can carry call setup messages but never call audio. Pepper doesn’t record calls.</p>
<p>Each person’s node keeps a call history, including missed, declined and canceled calls. It stores the call ID, the other account’s ID, who called whom, when the call started, whether and when someone answered, and when and how it ended. The history contains no audio or network addresses. Your compatible paired devices sync recent calls and which missed calls you’ve seen. Call history has no automatic expiry. Deleting your account clears your history on your node. The other person keeps their copy.</p>

<h2>Calls when your phone is locked</h2>
<p>On supported phones and tablets, <strong>Incoming voice calls</strong> is selected by default during notification setup. This setting applies only to that device. Lock-screen ringing requires message notifications, microphone permission and a completed call registration. You can change it in <strong>Settings → Notifications</strong>. The system can show a call alert on the lock screen, where someone with access to your device may be able to answer. Your microphone stays off until you answer. An answered call can continue using it while Pepper is in the background or the screen is locked. You can mute or end the call using the system controls.</p>
<p>Pepper’s notification service uses a device registration with Apple or Google to deliver call alerts. On iPhone and iPad, Pepper also uses Apple’s App Attest service to check that the request to enable calls comes from the Pepper app. The notification service stores delivery tokens in encrypted form. Your node stores a separate delivery identifier and authorization for this device. A limited credential on the device lets it check and answer a specific invitation while locked without opening your message archive.</p>
<p>Pepper’s notification service and Apple or Google can see when an alert is sent to your device. The alert carries a random event identifier, an action and an expiry time. It includes no caller name, account ID, conversation or call audio. An invitation lasts up to 30 seconds. Pepper’s notification service keeps the event identifier for about a minute after expiry to prevent duplicate alerts.</p>
<p>Call registration lasts up to 30 days at a time and Pepper can renew it while enabled. Turn off <strong>Incoming voice calls</strong> to stop background ringing on this device. Turning off message notifications also stops background ringing. Pepper removes local authorization first and retries remote removal when it can reconnect. A queued alert may still arrive. Turning off alerts leaves your call history intact.</p>

<h2>Shared locations</h2>
<p>On Windows, when a shared location comes into view in a chat or you open the map, Pepper loads <a href="https://www.apple.com/legal/privacy/data/en/apple-maps/">Apple Maps</a> through MapKit JS. Apple can see your IP address and the area you’re viewing. Pepper keeps the shared coordinates out of its own map viewer URL. If you open an external maps service, it receives the coordinates.</p>
<p>A shared location is part of the conversation. People in the chat and their node operators can see it. When a live share ends, the last point stays in the chat. Viewing a location on Windows doesn’t use your PC’s location.</p>

<h2>Signing in</h2>
<p>Your passkey provider keeps the private key. Your node uses public credential information and signed responses to check your identity. For phone sign-in, the QR code contains a temporary connection identifier. Approving the request sends an account ID and a one-time authorization to the PC. It receives a separate session with access to your history. Only approve a computer you control after checking the six digits on both screens.</p>
<p>If you open a sign-in or invitation link in a browser, the browser can read the link. The Cloudflare-hosted landing page receives a web request including your IP address. The invitation or sign-in code sits after the <code>#</code> in the link and stays out of that request.</p>

<h2>On your phone or Mac</h2>
<p>Pepper stores a local copy of messages and media and uses device storage for sign-in. Notifications can show names, photos and message content. Review your preview preferences and lock screen settings. Your device may use Apple or Google services to receive alerts. Sharing a location can send coordinates to other participants. Live location can continue in the background for the period you choose. Apple Maps or Google Maps can receive the area being viewed and your network address.</p>
<h2>On your PC</h2>
<p>Windows protects saved session credentials. Pepper keeps a separate local database of messages, contact details and attachment data so you can browse history. Anyone with access to your Windows account could read it. Protect your PC with a screen lock and disk encryption.</p>
<p>When you share files through Windows Share, Pepper prepares local copies on your PC. The app you choose receives the files you selected.</p>
<p>Files you choose, paste or drop into a chat can include names and embedded metadata. The app uses the microphone for voice calls and when you choose to record a voice message. You can discard a recording before sending and manage microphone access in Windows Settings. Sending shares the attachment with the conversation. Copied content goes to your clipboard. Files saved separately remain on your PC.</p>
<p>Notifications may show names, pictures and message text on the lock screen. In <strong>Settings → Notifications</strong>, choose <strong>No previews</strong> to hide previews or <strong>Off</strong> to disable them. Closing the window can leave Pepper running. Choose <strong>Quit</strong> in the system tray to exit.</p>

<h2>Links and other services</h2>
<p>When you send a web link, Pepper may automatically request a preview from the linked site. That site can receive your IP address and the requested URL. Removing a preview later won’t undo the request. Avoid sending links that contain private access codes. Opening a link uses your browser.</p>
<p>Typing a search after <code>@gif</code> sends the search text to the developer’s Cloudflare-hosted service. It uses your IP address for rate limits and can send search terms and media requests to Tenor. Results and media can be cached. Avoid personal information in searches.</p>
<p>Pepper checks GitHub for updates and requests files by version. Cloudflare hosts the Pepper website. GitHub hosts release files. Hosting providers may process request details such as your IP address and request time for operation and security. If you email support, the developer and email providers process your address, message and any attachments to handle the request.</p>

<h2>Access, retention and deletion</h2>
<p>Review your history in Chats and change or remove your photo in My Profile. Messages stay in the local archive and on participating nodes until removed. In a direct chat you can delete a message for yourself or both people. In groups, authors and the group owner can delete messages for everyone. Other members can remove them from their own view. Devices receive changes when they sync.</p>
<p><strong>Settings → Account and privacy → Log out</strong> ends the session and clears the app’s local messages and unsent drafts on this PC. It leaves your account and other devices active. To delete your account, use <strong>Settings → Account and privacy → Delete account</strong> on a signed-in phone and confirm with your passkey. This removes your account and its archive on your node. Other people retain their copies. Backups, offline devices, saved files, earlier versions of edited text and delivery records may persist.</p>
<p>For access, correction or deletion on an independent node, contact its operator. For help if you only have Windows, or for requests about data handled by the developer, <a href="mailto:support@friendlyventures.org?subject=Pepper%20privacy">email support</a>. Leave out passkeys, invitations and private conversations.</p>`;

export const support = `
<p>For help with Pepper Messenger, email <a href="mailto:support@friendlyventures.org">support@friendlyventures.org</a>. Include your operating system and app versions, what you tried and what happened. Leave out private chats, credentials, invitations and sign-in codes.</p>

<h2 id="report">Report content or abuse</h2>
<p><a href="mailto:support@friendlyventures.org?subject=Pepper%20content%20report">Send a content report</a> to the developer at support@friendlyventures.org. You can also report a privacy or copyright concern, even if you don’t use Pepper.</p>
<p>Describe the problem, where it occurred, the approximate time and time zone, and a public content link or identifier if available. Don’t forward illegal material, intimate images, chat exports or sign-in links. For immediate danger, contact local emergency services.</p>
<p>For content on an independently operated server, also contact its operator. The developer can review reports about the app and services they run, but can’t directly remove messages from someone else’s server. In a group, the owner can delete a message for everyone.</p>

<h2>Content guidelines</h2>
<p>Participants provide the messages, profiles and files you see. Pepper also offers GIF search using a third-party catalog. Share only material you have the right and permission to share.</p>
<ul>
<li>Don’t harass, threaten, impersonate or exploit anyone. Never share content that exploits or endangers children.</li>
<li>Don’t post private information or intimate images without consent, infringe others’ rights or distribute illegal content.</li>
<li>Don’t send spam, scams, malware or requests for someone’s credentials.</li>
</ul>

<h2 id="recovery">Sign in again</h2>
<p>Open the recovery link you saved for your node or enter its public node ID, then use your passkey. If your node is offline or you need its ID, ask the operator. Never send your passkey or sign-in code.</p>
<h2>Sign in on a new PC</h2>
<p>On a signed-in phone, open <strong>Settings → Link desktop</strong> and scan the QR code on your PC. Compare the six digits on both screens before approving with your passkey. Never approve a code sent to you by someone else.</p>
<p>To use Windows directly, choose <strong>Use a passkey or invitation</strong>. If a password manager is missing, check that it’s enabled as a Windows passkey provider and unlocked. Expand <strong>Missing a passkey provider?</strong> and select <strong>Refresh providers</strong>.</p>

<h2>Messages and notifications</h2>
<p>In a chat with others, <strong>Sent</strong> means your server has saved the message and is waiting for delivery confirmation from each destination. In a solo group, messages stay at <strong>Sent</strong>. Check connectivity and ask the server operators to check for updates.</p>
<p>Check <strong>Settings → Notifications</strong> and Windows notification settings. Keep Pepper running in the tray for alerts. For updates, choose <strong>Settings → Check for updates</strong>.</p>`;
