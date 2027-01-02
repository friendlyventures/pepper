# Using Pepper

[Download Pepper](https://peppermessenger.com/download) for iPhone, Android, Mac, Windows or [Linux](https://peppermessenger.com/get/linux). Your account lives on a server called your home node. You can [run your own](../apps/node/README.md) or join one run by someone you trust. Friends on different nodes can chat with each other.

**Choose your node carefully.** Pepper encrypts traffic between devices and nodes and between nodes. The operators of the nodes that store a conversation can read its messages and media. Pepper doesn’t provide end-to-end encryption between devices. Relays can see endpoint IDs and traffic patterns. Protect local caches, node storage and backups. Use test data while Pepper awaits a production security review.

## Sign in on another device

Open your node’s sign-in link or scan its sign-in QR code, then use your Pepper passkey for `peppermessenger.com`. If you know the public node ID, you can substitute its 64 lowercase hexadecimal characters for `NODE_ID` in `https://peppermessenger.com/connect#node=NODE_ID`.

**On Linux**, start on a signed-in phone with a current version of Pepper and Pepper Node 1.1.7 or later. Unlock your desktop keyring before opening Pepper.

**To link a Mac, Windows or Linux computer**, open Pepper on your computer and scan its pairing QR code from **Settings → Link desktop** on your signed-in phone. Compare the six digits on both screens. Approve only a match on your own computer, then use your passkey on your phone. Never approve a code someone sends you. Each computer gets its own session.

Keep access to both the node and your passkey. A passkey alone can’t restore a lost archive. [Signing out and deleting your account](../apps/node/README.md#log-out-or-delete-an-account) have different effects. Deleting your account leaves other people’s copies of your messages intact.

## Find Settings and contacts

Open the menu at the top of Chats. Choose **Settings** to manage your account or **Contacts** to search for someone, add a contact or share your own link. You can also open **My Profile**, **Saved Messages** and **Calls** from this menu.

If you open a conversation from **Calls** or **Contacts**, use Back to return to that list. Use Back again to return to the menu. On desktop you can also press Escape. **New group** opens a form you can cancel to return to the menu.

## Open Pepper from a widget

In your device’s Home Screen widget gallery, choose **Pepper**. Add **Pinned chats** to jump to the first chats you pinned, or **Shortcuts** to start a new message and open Saved Messages. Wider widgets also offer Chats and Contacts. On iOS 16 the small size opens only the first pin or New message.

Widgets belong to this device. Your pin order follows your account. After Pepper syncs, the system refreshes the widget on its own schedule. Anyone who can see your Home Screen may see names and pictures in **Pinned chats**. Neither widget shows message text.

## Mute a conversation

With Pepper Node 1.1.15 or later, press and hold a chat in **Chats** or right-click it on desktop. Choose **Mute** for an hour, eight hours, a day, a week or forever. A crossed-out bell shows which chats are muted. Open the chat’s info to check when notifications resume. Use **Unmute** to turn them back on early.

Your choice applies across your paired devices. Other members of a group keep their own settings. A mute silences alerts for messages, mentions, replies, reactions and bot activity. Messages still arrive, unread markers stay visible and calls still ring. Unmuting keeps your individual bot tab and feed preferences.

If you change a mute offline, Pepper syncs it when you reconnect. The timer starts when you choose the duration. Other devices and push notifications can still alert you until your home node receives the change. Notifications already on their way can still arrive.

## Make a voice call

Select your contact’s name or photo at the top of the chat, then choose **Voice**. If a call ends before audio connects, the caller can choose **Call again**. Keep Pepper open on your phone unless your build supports continuing an active call in the background.

Allow microphone access when asked. Pepper tries a direct connection first. If that fails, either participant’s node can forward encrypted audio when its operator has enabled forwarding. Public relays can carry call invitations and connection details. They never carry call audio. [How call privacy works](https://peppermessenger.com/privacy.html)

Tap the speaker icon on your phone to switch between speakerphone and the earpiece. With an accessory connected, use the headphones icon to choose an available output. Available choices depend on your device. On a computer, the menu changes playback and leaves the microphone selection alone. The choice applies only to this call on this device.

Choose **Mute** to silence your microphone. Minimize the call to keep chatting, then tap the call bar to return. **Reconnecting** means Pepper is trying to restore audio. If no route works within about 30 seconds, the call ends.

The link symbol beside the timer means the call is direct. To check the connection during a video call, tap the name on your phone or hover over the symbol on desktop.

Open the menu in Chats and choose **Calls** for recent and missed calls. Selecting a call opens the conversation. Recent call outcomes also appear beside your messages. Choose **Call back** to see your options before dialing. Call history and missed status follow your account across paired devices. Microphone permission is specific to each device.

### Receive calls while your phone is locked

With Pepper Node 1.1.4 or later, **Incoming voice calls** is selected by default on compatible phones. Set up notifications in Chats and allow the microphone when asked. If you already get message alerts and have allowed microphone access, Pepper can finish setup automatically. Otherwise tap **Allow calls** in Chats or **Finish setup** in **Settings → Notifications**. Keep Pepper open until setup finishes.

Each phone has its own switch. Turning off incoming calls keeps message notifications on. Turning off message notifications also stops background calls. Calls can appear on the lock screen. Your microphone stays off until you answer.

With **Previews** on, the incoming call screen can show the caller’s name after Pepper verifies the call. Android can also show their saved notification picture. On iPhone, the name can appear while locked even with notification previews set to **When Unlocked**. Choose **No previews** in Pepper to hide caller details and clear the phone’s local caller directory.

If Android didn’t ring, check **Settings → Notifications → Calls on this device**. When available, the note below the switch shows what happened to the last call alert on this phone. It doesn’t record names, numbers or conversations.

You can answer or decline a voice call from the lock screen. Answer on one device and the others stop ringing. A soft pulse means Pepper is trying to connect. Ringback starts when a compatible device confirms it displayed the incoming call. Older versions may stay on **Calling** until someone answers. System calls use your phone’s ringtone. Focus, Do Not Disturb and notification settings can silence calls. If the switch is missing or setup hasn’t finished, keep Pepper open to receive calls.

## Video calls and screen sharing

Select your contact’s name or photo at the top of the chat, then choose **Video**. Both devices need to support video. With Pepper Node 1.1.9 or later, updated phones set up for incoming calls can also ring for video invitations while locked. On iPhone, iOS may ask you to unlock and open Pepper when you answer a video call. If you stay on the Lock Screen, you can talk with the camera off. Answering a voice call can leave you in the system call controls. Open Pepper and tap **Turn on camera** when you’re ready to share video. On an incoming video call, choose **Audio only** to see the other person with your camera off. During a direct call you can turn your camera on or off independently of the microphone. When both cameras are on, drag your preview to any corner. On desktop you can also focus your preview and use the arrow keys. On phones with two supported cameras, use **Flip camera** to switch views.

When the camera picture and your window have different shapes, Pepper fits the picture to keep the whole scene visible. On phones and Mac, use the arrows to fill the window or fit the picture again. Tap or click the video to show the controls. On Windows and Linux the video plays in a separate native view, so the buttons stay outside the picture where you can always reach them. Shared screens start fitted on every platform.

Choose **Settings → Data and media → Camera quality** on each device. **Auto** adapts to the connection. **Save data** reduces camera traffic. **HD** favors detail when both devices and the connection can keep up. Your choice stays on that device.

Start a **Voice** or **Video** call. Once you’re connected directly, choose **Share** or **Share screen**, then select what to show in the system picker. On Mac you can select a window or a display. On current versions, you can keep your camera on while sharing. Turn either one off independently. If the other device supports only one feed, switching to a share turns off your camera and switching to the camera ends the share. Canceling never restarts a stopped camera. Sharing keeps your microphone setting and leaves out sound from other apps. Minimize the call to keep chatting, or choose **Stop sharing** to end the share.

If you answered from the lock screen, unlock the device and open Pepper on that same device. On compatible versions, camera and sharing controls appear when both ends of the direct call are ready. Opening Pepper keeps the camera off. Calls using a private audio forwarder continue with audio only.

You can share from a compatible Windows, Mac or Linux computer, an iPhone or iPad running iOS or iPadOS 16.4 or later, or an Android device running Android 14 or later. On iOS and iPadOS versions before 27, tap the broadcast button in Pepper and choose **Start Broadcast** to share your whole screen. Android requires a visible ongoing call notification. Earlier Android versions with video support can still view a shared screen.

On a phone or tablet, pinch to enlarge the shared screen and drag to move around. Use **Fit** to see the entire picture again. When **Start Picture in Picture** is available, tap it to keep watching while you chat or switch apps. Tap the call bar to return. The floating picture shows the shared screen first and switches to the other person’s camera when sharing ends if their camera is on.

On desktop, choose **Open in new window** to float the other person’s video or shared screen over your chats. Move or resize the window, or use the pin to stop keeping it on top. Choose **Full screen** for a larger view. In the separate window, press **1** for actual pixels, **0** to fit, or **+** and **−** to zoom. Drag or use the arrow keys to pan. **Escape** leaves full screen first. Close the window to return to the call without hanging up.

On Mac, **Escape** also leaves full screen first in the main window. In a windowed call, it fits a zoomed share before minimizing the call.

Video and screen sharing require a direct connection. If audio moves to a participant’s node, the picture stops. When a direct connection returns, choose the camera or share action again to resume. Going to the background switches the camera off. An established audio call can continue on a supported mobile build while its node keeps confirming the same call. Android also needs an ongoing call notification. Keep Pepper open on other builds.

## Three-person voice calls

All three people need to use the same home node and have a compatible app open. Open the group profile from the top of the chat and select the voice call action. Review the participants and choose **Start voice call**. If someone else starts the call, choose **Join** or **Decline**.

Check the names in the call to see who is connected and who is still joining. **Mute** silences you for everyone. If the third person cannot connect to both participants, the original pair can keep talking. Choose **Leave** to disconnect. Keep Pepper open during a group call. You can minimize the call to use other chats. Group calls support voice only.

## Start a conversation

Choose **New message** in Chats, then search for a person or group. On Mac, press **⌘N** to open the picker. On Windows or Linux, press **Ctrl+N**. If you have a contact link, choose **Add contact** and paste it there.

**If you both use Pepper**, choose **Share my contact** in New message or My Profile. The other person opens the link and sends a request. Approve it in Chats to start messaging.

Contact links work once within 24 hours. In **Settings → Invitations**, revoke an unused link or choose **Share with a code** and give the person the six-digit code separately.

**If someone needs an account on your node**, the owner can choose **Settings → Pepper Node → Invite to my node**. The private invitation works once for up to 24 hours. After installing Pepper, the recipient reopens the invitation and registers. They and the owner become contacts automatically.

Send private links intact to the intended person. Share the public download page freely. Keep the node’s reusable registration QR code private.

### Use Siri or Google Assistant

On iPhone, try “Open a chat in Pepper,” “Write a message in Pepper,” “Make a voice call in Pepper,” or “Make a video call in Pepper.” Siri asks for a name and, for messages, what you want to say. You can also find these actions in the Shortcuts app.

On Android devices where Google Assistant offers Pepper actions, try “Find Maya in Pepper” or “Call Maya on Pepper.” Message and call requests require U.S. English. Availability depends on Google’s separate App Actions review.

Unlock the phone and check the recipient in Pepper. If more than one chat matches, choose the one you want. You can edit a dictated message without changing a draft in the conversation. Tap **Send**, **Voice call** or **Video call** to confirm. Calls through the assistant are one-to-one.

### Groups and profiles

Choose **New group** in New message and select up to nine participants. Name the group if you don’t invite any people. A group you create on Pepper Node 1.1.19 or later appears below your pinned chats on your paired devices, even before the first message. Invitees can join or decline. **People who join can see the full history, including earlier photos.** Start a separate group if you want a fresh conversation.

Choose **Bots and apps** while creating a group. In a group you already own, select the title and **Add members**. On Pepper Node 1.1.20 or later with an updated client, you can approve a bot you host for this group alone. Review what it can see. Bots and apps can’t browse group history.

If an app offers a shared tab, choose its setup action or **Chat only**. Everyone in the group can use shared tabs. To set one up later, select the action in chat or open the app’s member profile. **Allow updates** in **Group permissions** lets a bot post without a mention or reply. Shared tabs work without this permission.

A shared app can have several named tabs. For example, you can make a shopping list for each store. If the name field shows a suggestion, submit it blank to accept or type a name. Pepper opens the new tab on the device you used. Other devices can open it when ready. Your unfinished searches stay on this device. Where supported, select an item to check or undo it, or hold it to edit. On desktop you can also right-click or focus the pencil.

With Pepper Node 1.1.21 or later, open a shared tab in a compatible app and select the bell to enable notifications. Each person chooses which tabs to follow. Pepper waits 45 seconds after the last edit, then sends one alert for the whole set of changes. You won’t get an alert if you took part, already viewed the changes on a paired device or muted the chat. Previews can show the tab name.

Select the group title to rename it, change its photo or see members. If the group includes a bot, you can choose its photo and keep it in sync. Choosing another photo or removing that bot ends the link. Removing the group photo restores a collage of up to four members. To message someone privately, select them under **Members** and choose **Request to connect**. They decide whether to accept.

Edit your name, photo and bio in **Settings → My Profile**. Your [contacts and fellow group members](../apps/node/README.md#who-sees-your-profile) can see them. Changing your name leaves your account ID intact.

## Use a bot inside a conversation

Some bots open directly into an app. Other bots offer a page beside **Chat**. Open that tab once and Pepper remembers the choice for this conversation across your paired devices. Select **Chat** to return to messages. Opening a particular message from a notification or search does not change your saved tab.

If your node owner gives you access to a personal bot app, open **New message** and select the bot. You can use it without sending a message. Two people on the same node can follow different feeds in the same RSS bot. Your paired devices share your subscriptions, read progress and alerts. Other readers cannot see your list. The bot operator processes the data you submit, including feed addresses.

When an app offers a **…** menu, open it to find actions for that page. In a feed reader, for example, choose **Add feed**, enter a feed or website address and choose **Subscribe**. Open **Subscriptions** to check a feed that stopped updating, pause its alerts or unsubscribe. Your subscriptions follow you across devices. Opening the menu or typing an address stays on this device until you submit it.

You can select and copy a story’s headline or summary. Choose **Read article** or its photo to open the publisher’s link. Pepper displays the photo supplied by the bot without contacting the publisher from your device. The bot can fetch public pages to prepare previews.

In a report, switch between periods such as **Today** and **7 days** to see the figures in place. This choice stays on this device. Anyone else in the group can look at a different period.

An app can mark items that appeared since your last visit as **New**. Pepper remembers the latest version you saw across paired devices. Seeing the page does not mean you read each story. In a direct bot app, Pepper can tell the bot which version you saw. In groups, opening a page alone does not send a read receipt to the bot. Using a control that sends an action can share your last seen version with the bot.

App notifications can take you straight to the page that sent them. With generic notifications on iPhone, iPad, Android or Mac, tapping the notification just opens Pepper. Open the bot or group to see what changed.

When a bot asks for input, check which bot is asking and what you’re sending. Cancel closes the prompt without submitting. A confirmation or error from the bot appears on the device you used. If you lose the connection before a reply arrives, check the app before you try again.

- **Use a card.** A bot can put a poll, list or form in the conversation. Choosing a button sends the action and the form values to the bot without posting your own message. The bot may update a shared result.
- **Find shortcuts.** When the bot offers a keyboard, use the keyboard button inside the empty message field. Start typing and it gets out of the way. The **+** button still opens attachments.
- **Check the audience.** A group bot can send a personal result marked **Only you**. The bot and the nodes processing it can read it. Other group members do not receive it. An ordinary message you type in the group still goes to the group.
- **Manage tabs.** A group creator can approve a tab from a bot with permission to post updates. Choose whether to receive alerts for a tab. Looking at the page leaves unread chat messages alone.

If a bot offers a standalone app, the group creator can open group info, choose **App only** beside the app and confirm. You can skip **Add tab**. Everyone on updated nodes opens the app directly. To bring back the conversation and its existing history, open group info and choose **Restore chat**. On Pepper Node 1.1.12 or later, this also restores the previous set of tabs. On 1.1.11 the switch adds a tab first, so it can remain after you restore the chat or if the switch is interrupted. People on older home nodes may still send messages while the app is open.

These controls require an updated bot, Pepper app and Pepper Node. Bot operators can see what you submit. Avoid entering passwords, recovery codes or payment details.

## Write and share messages

Draft text, mentions and the message you’re replying to sync through your home node. Its operator can read saved drafts. Clear the text and dismiss the reply to discard a draft. Unsent attachments stay on the device where you picked them.

Type `@` and part of a name to mention someone. Mentions respect mute settings. Type `:` and an emoji name to see matching emoji. Use `**bold**`, `__italic__` or `~~strikethrough~~` in text and captions. Wrap code in backticks or triple backticks for multiple lines. Select formatted code to copy it. Links inside code stay literal.

Paste a public link to see a preview as you write. You can send right away. Select **×** to keep the link and send without the preview. That choice stays with this draft on this device.

Pasting or sending a link, including to **Saved Messages**, may request a title, description and thumbnail. Your device contacts the site directly. The site, a supported short-link service and the image host can see your IP address even if you remove the preview or never send. Typing, opening a chat or restoring a draft won’t start a lookup.

Pepper keeps the link you pasted. When requesting a preview, it leaves out recognized tracking tags and keeps supported details such as article numbers and language choices. Private invitations, sign-in links and unrecognized query parameters can prevent a preview. If a site requires sign-in or an older node can’t share the card, you can still send and open the link.

Web links in chats, **Shared links** and bot apps open inside Pepper by default. For example, select an RSS headline, picture or **Read article**, then close the browser to return to the same story. The browser’s Back button steps through pages you’ve visited.

To use a website where you’re already signed in, open the page in your usual browser from the viewer. To do that every time, turn off **Settings → Chats → In-app browser**. This choice stays on this device because each device has its own browser and sign-ins.

On Android, a supported browser can use its existing sign-ins inside Pepper. On iPhone and iPad, the viewer keeps website data separate from Safari. On desktop, the viewer blocks pop-up windows and downloads. Closing it ends its temporary session. Opening a page lets the site see your IP address and the address you requested.

Share a place from Google Maps or paste the link in a message. Pepper can show the name and address beneath your note or in place of a long link. Select the card to open the original link. Some Apple Maps and OpenStreetMap links work too. If the place details are unavailable or a node needs an update, you’ll still see the link.

Press and hold a message or right-click it on desktop to open its menu.

- **Reply or react.** Choose the same emoji again to remove your reaction or another to replace it. [Reaction alerts](../PUSH.md#reaction-notifications) leave unread counts unchanged.
- **Copy link.** Press and hold the link or its preview, or right-click it on desktop. Choose **Copy link** for that address. If the message also contains text, **Copy text** copies the whole message.
- **Edit.** Change your text or photo caption. Editing clears the link preview and sends no new alert. Both nodes retain the original, and earlier notifications may still show it.
- **Forward.** Choose one or more chats and review the copy. **Hide Sender** removes the original name. **Hide Caption** also hides the name. Check the content and filenames for identifying details. Set the default in **Settings → Account and privacy → Hide sender when forwarding**. Forwarded copies survive edits and deletions.
- **Delete.** In a direct chat, either person can delete a message for both. In groups, the author and group owner can delete for everyone. Check [who the deletion affects](../apps/node/README.md#delete-a-message) before confirming.

### Saved Messages

Open **Saved Messages** from the Chats menu. You can also find it in Settings on your phone or tablet. Send yourself a note, forward a message or save a file. The chat appears in Chats after your first save. Your signed-in devices sync it through your node, where the operator can read it.

To save something from another app, share text, a link, one file or up to six photos or videos at a time.

- **iPhone, iPad and Android.** Tap **Share → Pepper**, choose **Saved Messages**, then tap **Send**.
- **Mac.** Choose **Share → Pepper → Save** to save directly to **Saved Messages**. For a single photo or video, select **Save as file** before saving if you want the original.
- **Linux.** In **Saved Messages**, paste text, drag a file into the chat or select it with **+**. To share from Pepper, save files to a folder or copy text into another app.
- **Windows.** Pepper doesn’t appear in the Windows share menu. Open **Saved Messages**, paste or drag the item into the chat, or use **+ → Choose File…**. Press **Send**.

If Pepper was closed when you shared, open it to sync.

## Photos, video and files

Choose **+**, paste media or drag it into a desktop chat. Review the thumbnails, add a caption and press **Send**. On your phone, **+ → Camera** records clips up to 15 seconds. Allow microphone access for sound.

On iPhone and Android, turn on **Settings → Data and media → Conserve mobile data** to skip loading nearby photos and videos on cellular and metered connections. This choice applies to this device. You can still open any item.

**Quality.** In **Settings → Data and media**, choose **Data saver**, **Standard** or **High** separately for photos and video. Defaults sync across devices and apply to new selections. Open a draft item to change its quality or apply the choice to the set. Inline photos use JPEG or transparent PNG and strip camera and location metadata.

**Longer videos.** To send or play a video over 64 MiB, use Pepper 1.1.1 or later. When you send it, everyone’s node needs to be online and running Pepper Node 1.1.1 or later. If someone can’t update yet, try **Data saver** or send the original as a file.

**Playback.** Tap the video or move the pointer to show the controls. Drag the timeline to skip ahead or go back. The controls stay visible while you pause or drag. On desktop, press **Space** to play or pause and **M** to mute or unmute.

**Video previews and replays.** When a large video appears in a chat, Pepper can load a few small parts of it to show a still frame. With **Conserve mobile data** on, Pepper waits for you to play the video on metered connections unless a preview is already on this device.

After playback, Pepper can reuse the downloaded video on this device. Pepper makes room by removing older videos first. It keeps up to 2 GiB of large videos, or one larger video on its own. After seven days without playback, a video is eligible for cleanup. Your device can reclaim space sooner. Save a copy if you want to keep a video offline.

**Motion and HDR.** Live Photos and supported Android Motion Photos start as stills. Tap the motion icon at the top left of the draft photo to include the clip and sound. Open the sent photo to play it. Copying the still leaves out motion and sound. High quality can preserve HDR on supported media. Playback depends on the display and decoder. Windows and Linux send standard video.

**Photo sets.** Send two to six still photos together. Swipe or use the desktop arrows to browse. The caption and quoted reply belong to the first photo. Reactions, replies and deletion apply to the selected photo.

Open a photo to zoom or choose **…** to save the image as sent. iPhone saves to Photos and Android 10 or later to `Pictures/Pepper`. On desktop, use **⌘S** on Mac or **Ctrl+S** on Windows or Linux. Press **Esc** to close.

**GIFs.** Choose **+ → GIF** or type `@gif` followed by a space, then enter a search. Hold a result to preview it. **Tapping or clicking a result sends it immediately**, including any reply you started. Pepper’s search service and the GIF provider can see search terms. Recipients play the copy stored on their node. To review a GIF before sending, paste the original file.

**Files.** Use **+ → File** for a nonempty file up to **4 GiB**. Originals retain metadata, including location information. Select a supported PDF or text file to preview it. EPUBs can show cover art. If Pepper can’t preview a format, the file card still shows the name and size. Use the download arrow to save a copy. Only open files you trust.

**Voice messages.** Choose the microphone in an empty message field or record from **+**. Pause and resume as you go. You can record up to two minutes of audio. Stop to review the clip, add a caption or discard it. Switching apps while recording stops the microphone and keeps the clip in the open chat for review. Press **Send** when you're ready.

Play a voice message and drag across its waveform to jump to a word. You can also pause first and move to a new spot before resuming. Choose **1×** to change the playback speed. On desktop, switching to another app keeps the message playing. On a phone, keep Pepper in the foreground to listen.

The waveform comes from the recording. If you don't have the audio yet, Pepper can request a small preview from your node without playing or downloading the whole recording. If the preview is unavailable, you'll see dots until the audio loads.

### Voice transcripts

To share searchable text with new voice messages, choose **Share transcripts?** while reviewing a recording or turn on **Settings → Chats → Share voice transcripts**. This choice applies across your devices. Pepper sends the audio without waiting for the text. The transcript can arrive later, inside the same message.

A linked iPhone, iPad or Mac running iOS, iPadOS or macOS 26 or later needs a compatible Apple speech model installed for your language. If you record on another device, open Pepper on a supported device within a day. It can download the recording from your node to transcribe it. Recognition stays on that device. If recognition is unavailable, you can still send and play the recording.

**Who can read it?** Shared transcripts are message content. The people in the original conversation can read and search them on updated clients, including Android, Windows and Linux. As with audio, the operators of the nodes that store the conversation can read them. Sharing excludes forwarded recordings and direct messages to bots. Turning it off cancels outstanding requests when your node receives the change. It keeps text already shared. Turning it on doesn't publish older transcripts.

Find a phrase in Chats or search inside the conversation. Choose the result to jump to the recording. **Show More** expands longer text. If the words matter, listen to the audio to check them.

**Private transcription.** When a message has no shared transcript, choose the speech bubble on a compatible Apple device to read a temporary transcript. This action alone doesn't share or index the text.

## Share a location

On your phone, choose **+ → Location**. Check the accuracy or move the pin to a meeting place. Send a fixed pin to a person, a group or Saved Messages.

In a direct chat, **Share live location** updates one message for 15 minutes, 1 hour or 8 hours. Each phone can share live with one person at a time, including in the background. Check the last update time. Poor reception or suspension can interrupt updates. Terminating the app ends updates until you start a new share.

Use **Stop** on the sending phone to end a share early. If you’re offline, the live label may remain until the stop arrives or the timer expires. The last position stays in the chat until deleted for everyone. Forwarding sends a fixed pin.

On Mac, Windows and Linux, open a pin and choose **Open in new window** at the top right to keep the map beside your chats. Select the same pin again to bring its window forward. Opening a second pin in its own window replaces the first. **Open in Maps** sends the pin to your maps app instead.

When a pin scrolls into view, Apple Maps on iPhone, Mac, Windows and Linux or Google Maps on Android can see your IP address and the area shown. Opening directions passes the destination to the maps app. Your own position stays out of the conversation until you share it.

## Find a chat or attachment

- Press and hold a chat and choose **Pin**, or right-click and choose **Pin chat** on desktop. Drag to reorder. Use the same menu to unpin. In **Settings → Chats → Pinned chats**, choose **Circles** for large avatars or **Rows** to see the latest message in each pinned chat. Your pins, order and layout sync across devices.
- In the desktop chat list, use **↓** and **↑** or **J** and **K** to browse without marking messages as read. Press **Enter** to open the highlighted chat.
- Press **/** to search all chats on desktop. In a text field, **/** types a slash. To search while writing, press **⇧⌘F** on Mac or **Ctrl+Shift+F** on Windows or Linux.
- To switch chats immediately, use **⌥⌘↑** or **⌥⌘↓** on Mac, or **Alt+↑** or **Alt+↓** on Windows or Linux.
- Press **⌘K** on Mac or **Ctrl+K** on Windows or Linux. Type a name or initials, use the arrows and press **Enter**. Pressing **Enter** immediately switches back to the last chat. Search works offline.
- Select a chat title to browse media, files and links synced to this device. Opening **Shared links** uses stored previews without visiting the sites. On desktop, right-click the conversation and choose **Show Times** to see timestamps until you scroll.

## Delivery and notifications

| Status | What happened |
| --- | --- |
| Clock or Queued | The message is waiting on this device. |
| Sent | Your node stored the message. |
| Delivered | The recipient’s node confirmed storage, even if their apps are closed. |
| Read | Their app reported the message visible in the active chat. |
| Not sent | Use **Retry** when available. |

Group delivery and read receipts require every other member at send time. The read time reflects the last member to read it. Solo groups stay at **Sent**.

The upload ring tracks progress to your node. Choose **×** to cancel just that attachment. After your node accepts it, use **Delete**. If your phone suspends Pepper, reopen it to resume pending sends.

**Online via relay** means you can keep chatting while Pepper retries a direct connection. A dot on a contact’s photo means Pepper was recently active on a device. It can linger briefly after a disconnect. Direct contacts can see your activity too. Your node keeps only the latest approximate activity time for a contact for up to 24 hours. Backups may retain it longer.

Offline, you can read cached chats and queue text, reactions and pin changes. Editing, deleting, forwarding and managing membership or invitations require a connection. If a message says **Sent** while the other node is offline, wait for delivery. You don't need to send it again.

Set notifications on each device. **No previews** hides the sender and message. Windows and Linux use the running desktop session. Reading a chat [clears matching alerts on other devices](../PUSH.md#notifications-across-devices) as they sync. [Unread counts](../PUSH.md#unread-counts) work with alerts off. If you enable icon badges, the push gateway and Apple or Google can see the total even with previews hidden.

## Install and update Pepper

- **iPhone and Android.** Open **Update** in Chats to install a downloaded update or get a new app build through TestFlight or Google Play. Compatible updates also apply automatically at a safe restart.
- **Mac.** On macOS 14 or later, unzip the download and drag Pepper into Applications. Use **Update** in the title bar or **Pepper → Check for Updates…**. Pepper supports Apple silicon and Intel.
- **Linux.** Use [Linux downloads](https://peppermessenger.com/get/linux) for verified packages and installation instructions. Update through APT or Nix if you installed with a package manager. Replace a standalone AppImage or .deb manually. Minimize Pepper to keep receiving notifications. Closing the window quits Pepper.
- **Windows.** The x64 installer lacks a publisher signature, so Windows may show an unknown publisher warning. The app checks a signed checksum before installing updates. Close the window to keep Pepper running in the tray or choose **Quit** to stop notifications.

Owners and [admins](../apps/node/ADMIN.md) can check for and install [node updates](../apps/node/README.md#node-updates) in **Settings → Pepper Node**. Automatic installation is off by default. Only the owner can turn it on or change the schedule. If both the app and node have updates, Pepper updates the node first and waits for it to reconnect.
