// Published releases, newest UTC date first. See docs/changelog.md. Keep IDs stable.
export const releases = [
  {
    date: '2027-01-02', id: 'lighter-message-animation',
    builds: { ios: 'App update · Internal TestFlight 1.1.24 (43)', android: 'App update · Google Play internal 1.1.24 (33)' },
    changes: [
      'Your phone does less work animating a text message as it moves from the composer into the chat.',
    ],
  },
  {
    date: '2027-01-02', id: 'ios-send-corrections',
    builds: { ios: 'App update · Internal TestFlight 1.1.24 (43)' },
    changes: [
      'When the keyboard corrects a word as you tap Send, the sent text stays out of your next draft.',
      'Longer messages move more smoothly into place as you send them.',
    ],
  },
  {
    date: '2027-01-02', id: 'chat-list-checks',
    builds: { ios: 'App update · Internal TestFlight 1.1.24 (43)', android: 'App update · Google Play internal 1.1.24 (33)', mac: '1.1.66', windows: '1.1.59', linux: '1.1.36' },
    changes: [
      'Beside each chat’s timestamp, one check means sent, two mean delivered, and two in your theme’s accent color mean read.',
    ],
  },
  {
    date: '2027-01-02', id: 'native-pepper-apps',
    builds: { ios: 'App update · Internal TestFlight 1.1.24 (43)', android: 'App update · Google Play internal 1.1.24 (33)', mac: '1.1.65', windows: '1.1.58', linux: '1.1.35' },
    changes: [
      'Update your node to Pepper Node 1.1.26 to use the new app controls.',
      'You can search a downloaded collection as you type, even when your connection drops.',
      'App developers can use the Python SDK to build native views and supply their own catalogs and illustrations.',
    ],
  },
  {
    date: '2027-01-02', id: 'node-app-packs',
    builds: { node: '1.1.26' },
    changes: [
      'Direct upgrades to this release start at Pepper Node 1.1.25.',
      'App workers can publish collections for devices to download and search locally.',
      'Update your devices and app workers together to use the new views.',
    ],
  },
  {
    date: '2027-01-02', id: 'public-link-previews',
    builds: { ios: '1.1.24 · Internal TestFlight build 43', android: '1.1.24 · Google Play internal build 33', mac: '1.1.64', windows: '1.1.57', linux: '1.1.34' },
    changes: [
      'Update to Pepper Node 1.1.25 or later to share previews for more public links, including articles with accented characters in their addresses.',
      'When you paste an Amazon product link, the preview can show the product photo even if the link includes a referral code.',
      'Pepper leaves common tracking parameters out of preview requests and keeps the original link for taps.',
    ],
  },
  {
    date: '2027-01-02', id: 'node-public-link-previews', builds: { node: '1.1.25' },
    changes: [
      'Updated apps can share previews for more public product and article links.',
      'People on older nodes can still open the original link when a preview is unavailable.',
    ],
  },
  {
    date: '2027-01-02', id: 'shopping-list-search',
    builds: { ios: 'App update · Internal TestFlight 1.1.23 (42)', android: 'App update · Google Play internal 1.1.23 (32)', mac: '1.1.63', windows: '1.1.56', linux: '1.1.33' },
    changes: [
      'In Bushel, type a few letters to find groceries and household supplies. Try “rocket” for arugula or “2 kg app” for apples.',
      'Tap a suggestion, choose a quantity and keep typing to add the next item.',
      'Tap a recent purchase to put it back on the list with its quantity and notes. You can adjust the amount right away.',
    ],
  },
  {
    date: '2027-01-02', id: 'chats-search-scroll',
    builds: { ios: 'App update · Internal TestFlight 1.1.23 (42)', android: 'App update · Google Play internal 1.1.23 (32)', mac: '1.1.62', windows: '1.1.55', linux: '1.1.32' },
    changes: [
      'On desktop, Chats opens with your pins in view.',
      'Scroll up to reveal the smaller search field in Chats, or press ⌘F on Mac or Ctrl+F on Windows and Linux.',
      'Press Esc once to close search, clear filters and return to your place in Chats.',
      'On Mac, typing immediately after ⌘F puts the first character in search and leaves your draft intact.',
      'On iOS and Android, the slimmer search field keeps its full touch area and leaves more room at the top when you tap it.',
    ],
  },
  {
    date: '2027-01-02', id: 'voice-button',
    builds: { ios: '1.1.23 · Internal TestFlight build 42', android: '1.1.23 · Google Play internal build 32', mac: '1.1.61', windows: '1.1.54', linux: '1.1.31' },
    changes: [
      'Public Reddit post links copied from the Share menu can show the title and author when Reddit provides them.',
      'The voice message button now shows a five-bar waveform when the message field is empty.',
      'Deleting tall photos with captions is smoother on iPhone and iPad.',
    ],
  },
  {
    date: '2027-01-02', id: 'instant-tiles',
    builds: { ios: 'App update · Internal TestFlight 1.1.22 (41)', android: 'App update · Google Play internal 1.1.22 (31)', mac: '1.1.60', windows: '1.1.53', linux: '1.1.30' },
    changes: [
      'Apps can now move a tile as soon as you tap it. In Bushel, check off an item and it moves out of your shopping list right away.',
      'If the app rejects the change, the tile moves back.',
      'Search suggests new items instead of repeating your recent ones. Type a name to find it again.',
      'On iPhone and Android, tap the menu on a list to see its name and actions. Send and Save also respond to taps a little beyond the button.',
    ],
  },
  {
    date: '2027-01-02', id: 'app-tab-keyboard',
    builds: { ios: 'App update · Internal TestFlight 1.1.22 (41)', android: 'App update · Google Play internal 1.1.22 (31)' },
    changes: [
      'When you search a list in a chat tab, the field stays just above the keyboard. You can see and tap matches as you type.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-app-actions', builds: { node: '1.1.24' },
    changes: [
      'Adding an item to a shared list or checking one off moves the group up in Chats on your devices. Other members keep their own chat order.',
      'Opening an app or refreshing it in the background leaves your chat order unchanged.',
      'For groups hosted on another node, both your node and the group host need Pepper Node 1.1.24 or later to record this activity.',
    ],
  },
  {
    date: '2027-01-01', id: 'chats-search',
    builds: { ios: 'App update · Internal TestFlight 1.1.22 (41)', android: 'App update · Google Play internal 1.1.22 (31)', mac: '1.1.59', windows: '1.1.52', linux: '1.1.29' },
    changes: [
      'When you search in Chats, the search field moves into the header to make room for more conversations.',
      'Close search to return to the same spot in your list.',
      'When you search for an item in an app, suggestions show its icon or an illustrated initial.',
      'With Pepper Node 1.1.23 or later, a new app alert moves its conversation up in Chats. Reading it keeps the conversation in place.',
      'With Pepper Node 1.1.24 or later, taking an action in an app moves its chat up for you without adding an unread badge.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-app-activity', builds: { node: '1.1.23' },
    changes: [
      'Pepper remembers when each account last received an alert from an app so your devices can sort Chats consistently.',
      'Silent updates leave the order of your chats alone. Pinned chats stay at the top.',
    ],
  },
  {
    date: '2027-01-01', id: 'multiple-reactions',
    builds: { ios: '1.1.22 · Internal TestFlight build 41', android: '1.1.22 · Google Play internal build 31', mac: '1.1.58', windows: '1.1.51', linux: '1.1.28' },
    changes: [
      'With Pepper Node 1.1.22 or later, you can add up to eight different emoji to a message or caption.',
      'Tap one of your reactions again to remove it and keep the others.',
      'On Mac, app text fields now show a single rounded border as you type.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-multiple-reactions', builds: { node: '1.1.22' },
    changes: [
      'Each person can leave several reactions on the same message or caption.',
      'People on older nodes see only your latest reaction.',
    ],
  },
  {
    date: '2027-01-01', id: 'shared-tab-alerts', builds: { node: '1.1.21' },
    changes: [
      "Turn on alerts for a shared tab to hear when someone else makes a change. Apps can group nearby edits into one notification that opens the tab.",
    ],
  },
  {
    date: '2027-01-01', id: 'tile-gestures',
    builds: { ios: 'App update · Internal TestFlight 1.1.21 (40)', android: 'App update · Google Play internal 1.1.21 (30)', mac: '1.1.57', windows: '1.1.50', linux: '1.1.27' },
    changes: [
      "Shopping tiles stay the same size when you check off an item or bring it back. Quick updates finish without a spinner.",
      "On Pepper Node 1.1.21 or later, open a shared tab in a compatible app and use the bell to turn on notifications. You get one alert 45 seconds after the last edit by others.",
    ],
  },
  {
    date: '2027-01-01', id: 'mac-back-arrow',
    builds: { mac: '1.1.56' },
    changes: [
      'When you swipe back on the trackpad, the arrow stays at the left edge and fades as the page slides away.',
    ],
  },
  {
    date: '2027-01-01', id: 'app-tile-search',
    builds: { ios: 'App update · Internal TestFlight 1.1.21 (40)', android: 'App update · Google Play internal 1.1.21 (30)', mac: '1.1.55', windows: '1.1.49', linux: '1.1.26' },
    changes: [
      'Search from the bottom of a supported app tab. Type a quantity and part of a name to find matching items.',
      'In shopping lists, tap a filled tile to check it off. Tap it under Recently used to put it back with its quantity and notes.',
      'Group owners see one setup invitation for each app, even after a change to posting permissions.',
    ],
  },
  {
    date: '2027-01-01', id: 'shared-group-apps',
    builds: { ios: 'App update · Internal TestFlight 1.1.21 (40)', android: 'App update · Google Play internal 1.1.21 (30)', mac: '1.1.54', windows: '1.1.48', linux: '1.1.25' },
    changes: [
      'With Pepper Node 1.1.20, you can set up an app you host when you add it to a group you own.',
      'Choose Chat only to skip setup and open the app’s group profile when you’re ready.',
      'Apps can offer a named tab for each list, with instant search as you type.',
      'Press and hold or right-click an item to edit it without checking it off.',
      'Choose a bot’s photo as the group picture to keep it in sync.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-group-apps', builds: { node: '1.1.20' },
    changes: [
      'You can approve a bot you host for one existing group you own without changing access to other groups.',
      'An app needs separate permission to post updates in chat, even after you approve its shared tabs.',
      'When a bot answers your group mention or reply, only your devices on the same node can see its typing indicator.',
    ],
  },
  {
    date: '2027-01-01', id: 'new-group-picker',
    builds: { ios: 'App update · Internal TestFlight 1.1.21 (40)', android: 'App update · Google Play internal 1.1.21 (30)', mac: '1.1.53', windows: '1.1.47', linux: '1.1.24' },
    changes: [
      'To add bots and apps when creating a group, update to Pepper Node 1.1.19 or later.',
      'In New group, choose Bots and apps and review who receives your mentions and replies.',
      'Name the group if you want to start with just a bot.',
      'Choose Allow updates separately if you want a bot you host to post without a mention or reply.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-group-creation', builds: { node: '1.1.19' },
    changes: [
      'Groups you create appear at the top of your unpinned chats across paired devices, even before the first message.',
      'You can grant a bot access to the group you are creating without changing access to any other group.',
    ],
  },
  {
    date: '2027-01-01', id: 'voice-message-tools',
    builds: { ios: 'App update · Internal TestFlight 1.1.21 (40)', android: 'App update · Google Play internal 1.1.21 (30)', mac: '1.1.52', windows: '1.1.46', linux: '1.1.23' },
    changes: [
      'Reverse a swipe or catch a moving photo without the stack snapping back.',
      'See the waveform before you press Play, even for recordings sent from another device.',
      'Turn on Share voice transcripts in Settings → Chats to let a linked Apple device with a supported speech model transcribe new voice messages you send. People in the conversation can read and search the text. Both nodes need version 1.1.18 or later.',
      'Send a voice message to a supported bot in a private chat. Review the recording before you send it. The bot receives the audio and can process it outside Pepper.',
    ],
  },
  {
    date: '2027-01-01', id: 'node-voice-messages', builds: { node: '1.1.18' },
    changes: [
      'Your node can store searchable transcripts when the sender opts in and show waveform previews before playback.',
      'Under Manage node → Bots, select a bot, choose Edit access and enable My voice messages to let a bot receive recordings you send it directly. This permission starts off for every bot.',
    ],
  },
  {
    date: '2027-01-01', id: 'copy-message-links',
    builds: { ios: '1.1.21 · Internal TestFlight build 40', android: '1.1.21 · Google Play internal build 30', mac: '1.1.51', windows: '1.1.45', linux: '1.1.22' },
    changes: [
      'Press and hold or right-click a link or its preview and choose Copy link. If a message has two links, you can copy either address without opening it.',
      'For messages with a link and other text, choose Copy text to copy the whole message.',
      'Bots can reply with a card right in your chat. Bot apps can show illustrated buttons and a search field.',
    ],
  },
  {
    date: '2027-01-01', id: 'direct-bot-cards', builds: { node: '1.1.17' },
    changes: [
      'After you message a bot, it can keep a private card up to date in your chat. Bot apps can also show illustrated items you can search on your device.',
    ],
  },
  {
    date: '2027-01-01', id: 'personal-apps',
    builds: { ios: 'App update · Internal TestFlight 1.1.20 (39)', android: 'App update · Google Play internal 1.1.20 (29)', mac: '1.1.50', windows: '1.1.44', linux: '1.1.21' },
    changes: [
      'Each person can use the same Pepper RSS bot with their own feeds, reading history and alerts on Pepper Node 1.1.16 or later.',
      'When bot access changes, Pepper clears the old app page and any unsent changes as soon as the device syncs.',
    ],
  },
  {
    date: '2027-01-01', id: 'personal-app-access', builds: { node: '1.1.16' },
    changes: [
      'To offer a bot’s app to more people on your node, review its contacts and turn on Personal apps in Edit access.',
      'Each person’s app and notifications stay separate and sync across their paired devices.',
    ],
  },
  {
    date: '2027-01-01', id: 'ios-draft-height', builds: { ios: 'App update · Internal TestFlight 1.1.20 (39)' },
    changes: [
      'When you cancel an edit, the message field resizes to fit your draft and keeps the cursor in view.',
    ],
  },
  {
    date: '2027-01-01', id: 'mac-composer-wrap', builds: { mac: '1.1.49' },
    changes: [
      'The message field grows as soon as your text wraps, keeping the first line visible.',
    ],
  },
  {
    date: '2027-01-01', id: 'mac-background-delete', builds: { mac: '1.1.48' },
    changes: [
      'When you right-click a message in a background window and choose Delete, Pepper now asks for confirmation.',
    ],
  },
  {
    date: '2027-01-01', id: 'conversation-mutes',
    builds: { ios: '1.1.20 · Internal TestFlight build 39', android: '1.1.20 · Google Play internal build 29', mac: '1.1.47', windows: '1.1.43', linux: '1.1.20' },
    changes: [
      'Press and hold or right-click a chat to mute a contact, group or bot for an hour, eight hours, a day, a week or until you unmute it.',
      'Muted chats still show unread messages. Their mentions, replies, reactions and bot notices stay quiet. Calls still ring.',
      'On desktop, press Enter or Return to open a web link when Pepper asks. Escape still cancels.',
    ],
  },
  {
    date: '2027-01-01', id: 'synced-mutes', builds: { node: '1.1.15' },
    changes: [
      'Your mute settings follow you across paired devices with the latest apps. Offline changes sync when you reconnect.',
    ],
  },
  {
    date: '2027-01-01', id: 'in-app-browser',
    builds: { ios: '1.1.19 · Internal TestFlight build 38', android: '1.1.19 · Google Play internal build 28', mac: '1.1.46', windows: '1.1.42', linux: '1.1.19' },
    changes: [
      'Web links in chats and bot apps now open in Pepper by default.',
      'Close a page to return to the same spot with your draft intact.',
      'In the RSS reader, you can open a story from its headline, picture or Read article link.',
      'To use your usual browser instead, turn off Settings → Chats → In-app browser on this device.',
    ],
  },
  {
    date: '2027-01-01', id: 'bot-app-menu-position',
    builds: { ios: '1.1.19 · Internal TestFlight build 38' },
    changes: [
      'Opening a bot app menu on the iPhone Duo keeps your place in the feed.',
    ],
  },
  {
    date: '2027-01-01', id: 'bot-app-edge',
    builds: { ios: 'App update · Internal TestFlight 1.1.18 (37)', android: 'App update · Google Play internal 1.1.18 (27)' },
    changes: [
      'Bot apps now scroll to the bottom of the screen. The last row stays clear of system controls.',
    ],
  },
  {
    date: '2027-01-01', id: 'app-reading-progress',
    builds: { ios: 'App update · Internal TestFlight 1.1.18 (37)', android: 'App update · Google Play internal 1.1.18 (27)', mac: '1.1.45', windows: '1.1.41', linux: '1.1.18' },
    changes: [
      'Switch between periods in a bot dashboard without changing anyone else’s view. App-only groups and bots now keep everything on the page, with no separate Updates inbox.',
      'Supported apps can mark what’s new since your last visit. Those marks stay visible while you browse, and your progress follows you across paired devices.',
    ],
  },
  {
    date: '2027-01-01', id: 'bot-app-notifications', builds: { node: '1.1.14' },
    changes: [
      'Bots can send app notifications without posting in chat. Each app keeps its own alert setting.',
      'A direct bot can learn which version of its page you last saw. Opening a group app keeps that information private unless you send the bot an action.',
    ],
  },
  {
    date: '2027-01-01', id: 'switcher-heart', builds: { linux: '1.1.17' },
    changes: [
      'Typing <3 and pressing Enter now sends a heart even while the chat switcher is closing.',
    ],
  },
  {
    date: '2027-01-01', id: 'voice-waveforms',
    builds: { ios: '1.1.18 · Internal TestFlight build 37', android: '1.1.18 · Google Play internal build 27', mac: '1.1.44', windows: '1.1.40', linux: '1.1.16' },
    changes: [
      'Drag across a voice message to find a phrase, pause and resume, or choose a playback speed up to 2×.',
      'On desktop, you can switch to another app and keep listening.',
      'Choose the microphone in an empty message field to record, pause and listen before sending.',
      'Switching apps while recording stops the microphone and keeps the clip in your open chat for review.',
      'On iOS 26 and macOS 26 or later, the speech bubble lets you read an on-device transcript when a compatible speech model is installed for your language.',
      'Apple devices now keep the final fraction of a second that could go missing from a recording.',
    ],
  },
  {
    date: '2027-01-01', id: 'bot-app-menus',
    builds: { ios: '1.1.18 · Internal TestFlight build 37', android: '1.1.18 · Google Play internal build 27', mac: '1.1.44', windows: '1.1.40', linux: '1.1.16' },
    changes: [
      'With a compatible bot and Pepper Node 1.1.13 or later, use the three-dot menu in the app for more actions.',
      'You can select text in an article without opening its link.',
    ],
  },
  {
    date: '2027-01-01', id: 'bot-menu-support', builds: { node: '1.1.13' },
    changes: [
      'Bot apps can offer menus, illustrated articles and prompts.',
      'Confirmations appear on the device that requested the action.',
    ],
  },
  {
    date: '2027-01-01', id: 'direct-group-app',
    builds: { ios: 'App update · Internal TestFlight 1.1.17 (36)', android: 'App update · Google Play internal 1.1.17 (26)', mac: '1.1.43', windows: '1.1.39', linux: '1.1.15' },
    changes: [
      'Group creators can open group info and choose App only as soon as a bot offers an app. You can skip Add tab.',
      'Group info gives app controls more room on small screens and keeps them separate from Group call.',
    ],
  },
  {
    date: '2027-01-01', id: 'restore-group-tabs', builds: { node: '1.1.12' },
    changes: [
      'Switching a group to App only preserves its previous tabs. Choose Restore chat to bring them back with the conversation.',
    ],
  },
  {
    date: '2026-12-31', id: 'bot-apps',
    builds: { ios: '1.1.17 · Internal TestFlight build 36', android: '1.1.17 · Google Play internal build 26', mac: '1.1.42', windows: '1.1.38', linux: '1.1.14' },
    changes: [
      'Open a feed or dashboard beside Chat. Pepper remembers your tab across paired devices.',
      'Bots can also open as standalone apps. Group creators can choose App only in group info and restore Chat later without losing history.',
      'Use buttons in a message or open the bot keyboard from an empty message field. Personal results are marked Only you.',
      'Bot apps require Pepper Node 1.1.11 or later and a compatible bot.',
    ],
  },
  {
    date: '2026-12-31', id: 'menu-return',
    builds: { ios: '1.1.17 · Internal TestFlight build 36', android: '1.1.17 · Google Play internal build 26', mac: '1.1.42', windows: '1.1.38', linux: '1.1.14' },
    changes: [
      'After opening a conversation from Calls or Contacts, go back to the same spot in the list.',
      'Search Contacts on a phone or tablet.',
    ],
  },
  {
    date: '2026-12-31', id: 'node-bot-apps', builds: { node: '1.1.11' },
    changes: [
      'Authorized bots can publish interactive pages and messages, receive button taps and send personal updates to individual group members.',
      'Group creators approve bot tabs and can choose to show just the app. Members on older nodes may still send chat messages.',
    ],
  },
  {
    date: '2026-12-31', id: 'chat-recovery',
    builds: { ios: '1.1.16 · Internal TestFlight build 35', android: '1.1.16 · Google Play internal build 25', mac: '1.1.41', windows: '1.1.37', linux: '1.1.13' },
    changes: [
      'When Pepper loses its connection, you can select Reconnect beside a queued message to try again sooner.',
      'New messages arrive while Pepper sends a backlog on a slow connection.',
      'Large downloads can continue after a brief interruption without starting over.',
    ],
  },
  {
    date: '2026-12-31', id: 'unread-alerts',
    builds: { ios: '1.1.16 · Internal TestFlight build 35', android: '1.1.16 · Google Play internal build 25', mac: '1.1.41', windows: '1.1.37', linux: '1.1.13' },
    changes: [
      'Reading an older message on one device keeps alerts for newer messages on your other devices.',
    ],
  },
  {
    date: '2026-12-31', id: 'locked-desktop', builds: { windows: '1.1.37', linux: '1.1.13' },
    changes: [
      'Messages in an open chat stay unread while your computer is locked.',
    ],
  },
  {
    date: '2026-12-31', id: 'node-message-alerts', builds: { node: '1.1.10' },
    changes: [
      'A slow device no longer holds up message alerts on your other devices.',
      'Pepper combines read updates so they are less likely to delay new alerts.',
    ],
  },
  {
    date: '2026-12-31', id: 'lock-screen-video', builds: { ios: '1.1.15 · Internal TestFlight build 34' },
    changes: [
      'Pepper tells iOS when a verified incoming call includes video, so the Lock Screen can show it as a video call.',
      'Your camera stays off when you answer on the Lock Screen until you open Pepper and turn it on.',
    ],
  },
  {
    date: '2026-12-31', id: 'android-call-sound', builds: { android: '1.1.15 · Google Play internal build 24' },
    changes: [
      'Improved audio buffering helps reduce clicks and gaps during video calls.',
    ],
  },
  {
    date: '2026-12-31', id: 'apple-call-pictures', builds: { android: '1.1.15 · Google Play internal build 24', windows: '1.1.36', linux: '1.1.12' },
    changes: [
      'Video and shared screens from Apple devices can now appear in calls that previously stayed on “Waiting for video” or “Waiting for screen”.',
    ],
  },
  {
    date: '2026-12-31', id: 'screen-share-recovery', builds: { ios: '1.1.15 · Internal TestFlight build 34', mac: '1.1.40' },
    changes: [
      'When your shared screen gets stuck on a slow connection, Pepper reduces picture detail to help the other person see it again.',
    ],
  },
  {
    date: '2026-12-31', id: 'desktop-drawer-return', builds: { mac: '1.1.39', windows: '1.1.35', linux: '1.1.11' },
    changes: [
      'Calls slides in over the main menu, and Back returns you to the menu.',
      'When you open a chat from Contacts or Saved Messages from Settings, Back returns you to the same spot in the list.',
      'You return to the main menu when you close My Profile or Settings or cancel a new group you started there.',
    ],
  },
  {
    date: '2026-12-31', id: 'mobile-drawer-return', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14' },
    changes: [
      'Contacts slides in over the main menu.',
      'When you open a conversation, profile or Settings from the menu, Back returns you to the menu.',
      'When you open Saved Messages from Settings, Back takes you to Settings.',
      'On tablets, go back from a conversation to return to the same spot in Calls.',
    ],
  },
  {
    date: '2026-12-31', id: 'desktop-history-navigation', builds: { mac: '1.1.38', windows: '1.1.34', linux: '1.1.10' },
    changes: [
      'Calls remembers your All or Missed filter and your place in each list until you sign out.',
    ],
  },
  {
    date: '2026-12-31', id: 'calls-navigation', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14' },
    changes: [
      'When you open Calls from the main menu, Back returns to that menu. All and Missed remember where you scrolled during this session.',
      'On Android, photos stay visible as the full-screen viewer opens.',
    ],
  },
  {
    date: '2026-12-31', id: 'photo-return', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14' },
    changes: [
      'When you drag a photo back to the chat, its corners round smoothly as it settles into the message.',
    ],
  },
  {
    date: '2026-12-31', id: 'media-search-desktop', builds: { mac: '1.1.37', windows: '1.1.33', linux: '1.1.9' },
    changes: [
      'Right-click a search result to copy the message. For a link with a caption, choose Copy link or Copy text.',
      'Photos and clips now dissolve when deleted on Mac. Windows and Linux also show the effect when you delete a whole album.',
    ],
  },
  {
    date: '2026-12-31', id: 'mobile-search-menu', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14' },
    changes: [
      'Press and hold a message while searching to copy it without losing your place. If it includes one link and a caption, choose Copy link or Copy text.',
      'On Android, animated GIFs keep their image during the deletion effect.',
    ],
  },
  {
    date: '2026-12-31', id: 'profile-presence', builds: { mac: '1.1.36', windows: '1.1.32', linux: '1.1.8' },
    changes: [
      'The green online dot stays with the portrait as you open and close a profile.',
    ],
  },
  {
    date: '2026-12-31', id: 'link-captions', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14', mac: '1.1.35', windows: '1.1.31', linux: '1.1.7' },
    changes: [
      'Put a link on its own line above or below a short caption. The preview stays on the same side of the caption when you send.',
      'Links inside a sentence stay in the text, with the preview below.',
    ],
  },
  {
    date: '2026-12-31', id: 'link-preview-motion', builds: { ios: 'App update · 1.1.14', android: 'App update · 1.1.14', mac: '1.1.34', windows: '1.1.30', linux: '1.1.6' },
    changes: [
      'When you paste a link and send it, the preview moves into the conversation without flashing back to a plain URL.',
      'If you send while the page is loading, the preview fills in where the message landed.',
    ],
  },
  {
    date: '2026-12-31', id: 'mac-signed-out-launch', builds: { mac: '1.1.33' },
    changes: [
      'Fixed a crash that could prevent Pepper from opening on a Mac when you were signed out.',
      'If Pepper quits before it can update, download the latest Mac app and replace Pepper in Applications. You can leave your other devices signed in.',
    ],
  },
  {
    date: '2026-12-30', id: 'safari-sharing', builds: { ios: '1.1.14 · Internal TestFlight build 33' },
    changes: [
      'Sharing a page from Safari now sends one link even when Safari supplies two versions of the same address.',
    ],
  },
  {
    date: '2026-12-30', id: 'link-preview-redirects', builds: { ios: '1.1.14 · Internal TestFlight build 33', android: '1.1.14 · Google Play internal build 23', mac: '1.1.32', windows: '1.1.29', linux: '1.1.5' },
    changes: [
      'Link previews can now show the page title and artwork when a site redirects between addresses with and without www.',
    ],
  },
  {
    date: '2026-12-30', id: 'duo-video-clock', builds: { ios: 'App update · 1.1.13' },
    changes: [
      'On iPhone Duo, the clock stays readable when video call controls fade.',
    ],
  },
  {
    date: '2026-12-30', id: 'camera-and-screen', builds: { ios: '1.1.13 · Internal TestFlight build 32', android: '1.1.13 · Google Play internal build 22', mac: '1.1.31', windows: '1.1.28', linux: '1.1.4' },
    changes: [
      'Update both devices to keep your camera on while you share a screen and stop either feed separately.',
      'Choose Auto, Save data or HD in Settings → Data and media to set camera quality on this device.',
      'Video adjusts to the connection, and the display stays awake while you watch or share.',
    ],
  },
  {
    date: '2026-12-30', id: 'call-windows', builds: { mac: '1.1.31', windows: '1.1.28', linux: '1.1.4' },
    changes: [
      'Open the other person’s video or shared screen in a floating window and keep working in Pepper or another app.',
      'On Mac, Escape leaves full screen before minimizing a call.',
      'Incoming calls can alert you while you’re working in another app.',
    ],
  },
  {
    date: '2026-12-30', id: 'phone-call-picture', builds: { ios: '1.1.13 · Internal TestFlight build 32', android: '1.1.13 · Google Play internal build 22' },
    changes: [
      'On supported devices, tap Picture in Picture to keep watching a call when you switch apps.',
      'The floating picture shows the shared screen first and returns to the other person’s camera when sharing ends.',
      'On Android, this update fixes a camera freeze after switching lenses and reduces audio gaps during video calls.',
    ],
  },
  {
    date: '2026-12-30', id: 'locked-video-invitations', builds: { node: '1.1.9' },
    changes: [
      'Update your node and phone to receive video invitations on the lock screen when incoming calls are on.',
      'Answering from the lock screen starts with audio only, and you can open Pepper to turn on your camera.',
    ],
  },
  {
    date: '2026-12-30', id: 'transcript-header', builds: { ios: 'App update · 1.1.12', android: 'App update · 1.1.12', mac: '1.1.30', windows: '1.1.27', linux: '1.1.3' },
    changes: [
      'Messages and photos scroll behind the chat controls without a visible band across the top.',
      'On iPhone, Back and Search are easier to see over bright photos.',
      'On phones, Share screen opens the system picker without an extra countdown in Pepper.',
    ],
  },
  {
    date: '2026-12-30', id: 'composer-links', builds: { ios: '1.1.12 · Internal TestFlight build 31', android: '1.1.12 · Google Play internal build 21', mac: '1.1.29', windows: '1.1.26', linux: '1.1.2' },
    changes: [
      'Paste a supported public link to see its preview above your draft.',
      'Close the preview to send just the link.',
      'Public GitHub repository links can show the project’s artwork.',
    ],
  },
  {
    date: '2026-12-30', id: 'separate-map-window', builds: { mac: '1.1.29', windows: '1.1.26', linux: '1.1.2' },
    changes: [
      'Open a shared map in its own window to keep it in view while you chat.',
      'Your map keeps its position and zoom when you move it into the new window.',
      'On Pepper Node 1.1.8 or later, supported map links can show a place name and address.',
      'Nearby messages slide into place when you delete a message.',
    ],
  },
  {
    date: '2026-12-30', id: 'mobile-map-links', builds: { ios: '1.1.11 · Internal TestFlight build 30', android: '1.1.11 · Google Play internal build 20' },
    changes: [
      'On Pepper Node 1.1.8 or later, supported map links can show a place name and address.',
      'Nearby messages slide into place when you delete a message.',
      'Photos keep their shading as you open and close reactions.',
      'On iPhone, sharing a Google Maps link works when the app supplies the URL as text.',
    ],
  },
  {
    date: '2026-12-30', id: 'node-1-1-8', builds: { node: '1.1.8' },
    changes: [
      'Update your node to share place previews for supported Google Maps, Apple Maps and OpenStreetMap links.',
    ],
  },
  {
    date: '2026-12-30', id: 'linux-desktop', builds: { linux: '1.1.1' },
    changes: [
      'Install Pepper on x86-64 Linux with APT, a Debian package, an AppImage or Nix.',
      'To pair your computer, unlock your desktop keyring and open Settings → Link desktop on your phone. Pairing requires Pepper Node 1.1.7 or later.',
    ],
  },
  {
    date: '2026-12-30', id: 'iphone-video-motion', builds: { ios: '1.1.10 · Internal TestFlight build 29' },
    changes: [
      'Video calls use speakerphone unless you’re using an accessory or chose another audio output.',
      'You can drag your preview to another corner without interrupting video.',
      'Video playback handles several frames arriving together.',
      'Switch between your camera and screen sharing during a direct call, or turn both off to keep talking.',
      'Add Pinned chats or Shortcuts to your Home Screen.',
      'Ask Siri to write a message in Pepper, then review it before you send.',
    ],
  },
  {
    date: '2026-12-30', id: 'public-testflight-27', builds: { ios: '1.1.8 · Public TestFlight build 27' },
    changes: [
      'A second voice call can ring when someone hangs up and calls right back.',
      'You hear ringing once a device on the other end confirms the call appeared.',
    ],
  },
  {
    date: '2026-12-30', id: 'android-video-motion', builds: { android: '1.1.10 · Google Play internal build 19' },
    changes: [
      'Video calls start on speakerphone unless you’re using headphones, Bluetooth or a route you chose.',
      'The camera preview stays in its corner as the call connects, and you can drag it to another corner.',
      'Corrects the orientation of Android camera video and handles video frames that arrive together.',
      'Press and hold a message to react or tap a shared location to see the map and directions.',
      'Add Pinned chats or Shortcuts to your Home Screen.',
    ],
  },
  {
    date: '2026-12-30', id: 'desktop-call-upgrades', builds: { mac: '1.1.28', windows: '1.1.25' },
    changes: [
      'After answering from the lock screen, you can open Pepper on the same phone and turn on video or share your screen.',
      'Both people need compatible apps and Pepper Node 1.1.7 or later.',
      'On Windows, you can drag the camera preview to another corner and switch between camera, screen sharing and voice during a direct call.',
      'On Windows, you hear a tone while the call connects and a different one if it fails.',
    ],
  },
  {
    date: '2026-12-30', id: 'mac-video-preview', builds: { mac: '1.1.27' },
    changes: [
      'Drag your camera preview to another corner or switch between your camera and a shared window during a direct call.',
      'You hear a tone while a call connects and a different one if it fails.',
      'Opening the reaction menu lifts the message into focus.',
      'Select a shared location to see the map and directions together.',
    ],
  },
  {
    date: '2026-12-30', id: 'node-1-1-7', builds: { node: '1.1.7' },
    changes: [
      'Update both nodes to let the phone that answered a voice call from the lock screen add video or screen sharing after opening Pepper.',
      'You can link a Linux computer from your phone.',
    ],
  },
  {
    date: '2026-12-30', id: 'mac-pinned-photos', builds: { mac: '1.1.26' },
    changes: [
      'Pinned chats keep the correct contact photo as you return to Chats.',
    ],
  },
  {
    date: '2026-12-30', id: 'public-testflight-22', builds: { ios: '1.1.3 · Public TestFlight build 22' },
    changes: [
      'Public TestFlight testers can make one-to-one voice calls when both people have Pepper 1.1.3 or later on their devices and nodes.',
      'To receive calls on a locked iPhone, use Pepper Node 1.1.4 or later and finish setup in Settings → Notifications.',
    ],
  },
  {
    date: '2026-12-30', id: 'call-controls', builds: { ios: '1.1.9 · Internal TestFlight build 28', android: '1.1.9 · Google Play internal build 18', mac: '1.1.25', windows: '1.1.23' },
    changes: [
      'Starting or answering a call on a slow connection no longer gets stuck waiting for repeated updates.',
      'A second call can ring while the phone finishes closing the previous one.',
      'Call controls leave more room for video on phones and in narrow desktop windows.',
      'You can see when you’re sharing your screen and stop from Chats, even with larger text.',
      'Shared screens refresh after movement stops, and audio recovers more quickly after a burst of delayed packets.',
      'On Windows, minimizing the window stops screen sharing.',
    ],
  },
  {
    date: '2026-12-30', id: 'new-message-picker', builds: { ios: 'App update · 1.1.8', android: 'App update · 1.1.8', mac: '1.1.24', windows: '1.1.22' },
    changes: [
      'In New message, search for a person, group or bot, or choose Add contact to paste a contact link.',
      'On desktop, the New message title and search field stay in place as you scroll.',
      'Press Escape to go back a step or close the desktop picker.',
      'On Mac, opening the camera preview, incoming video or a shared screen no longer crashes Pepper.',
    ],
  },
  {
    date: '2026-12-30', id: 'node-1-1-6', builds: { node: '1.1.6' },
    changes: [
      'When you call back right away, Pepper allows more time for the other node to finish ending the first call before reporting a busy line.',
      'An incoming call alert no longer keeps an inactive device marked as active.',
    ],
  },
  {
    date: '2026-12-30', id: 'incoming-voice-calls', builds: { ios: '1.1.8 · Internal TestFlight build 27', android: '1.1.8 · Google Play internal build 17', mac: '1.1.23', windows: '1.1.21' },
    changes: [
      'Fixed a problem that could leave your phone silent when someone hung up and called right back.',
      'You’ll hear ringing once a device on the other end confirms the incoming call appeared. With older apps or nodes, you may see Calling until someone answers.',
    ],
  },
  {
    date: '2026-12-30', id: 'node-1-1-5', builds: { node: '1.1.5' },
    changes: [
      'A delayed invitation can no longer take the place of a newer call. Pepper also retries alerts when the node’s clock runs a few seconds fast.',
      'Update both homes to let callers know when an incoming call appears on a device.',
    ],
  },
  {
    date: '2026-12-30', id: 'foreground-calls', builds: { ios: 'App update · 1.1.7', android: 'App update · 1.1.7' },
    changes: [
      'Fixed a problem that could keep an incoming voice call from appearing while Pepper was open or when you returned to the app.',
    ],
  },
  {
    date: '2026-12-30', id: 'profile-calls', builds: { ios: 'App update · 1.1.7', android: 'App update · 1.1.7', mac: '1.1.22', windows: '1.1.20' },
    changes: [
      'Select a contact’s name at the top of a chat to open their profile and choose Voice, Video or Call & share.',
      'Call & share starts a voice call. Once you’re connected directly, you can choose what to show, even on a computer without a camera.',
      'When you call back from a chat or your call history, you can choose how to call before dialing.',
    ],
  },
  {
    date: '2026-12-30', id: 'chats-drawer', builds: { ios: 'App update · 1.1.7', android: 'App update · 1.1.7' },
    changes: [
      'Opening the menu in Chats no longer draws a dark stripe across contact photos.',
      'On phones, call options slide up from the bottom. Drag down to dismiss them.',
    ],
  },
  {
    date: '2026-12-30', id: 'glass-controls', builds: { ios: 'App update · 1.1.7', mac: '1.1.22' },
    changes: [
      'Toolbar buttons respond to presses with native Liquid Glass on supported devices.',
      'Messages fade behind the controls as you scroll so the chat stays readable.',
    ],
  },
  {
    date: '2026-12-30', id: 'voice-alerts', builds: { ios: '1.1.7 · Internal TestFlight build 26', android: '1.1.7 · Google Play internal build 16' },
    changes: [
      'Open Pepper once after updating so your phone can refresh incoming calls and caller names.',
      'With Previews on in Settings → Notifications, your phone can show the caller’s name after Pepper verifies the call.',
      'Android can also show the contact photo saved for notifications.',
      'Android can recover incoming calls after a notification registration changes or you grant microphone access for the first time.',
      'If your Android phone misses a ring, check Settings → Notifications → Calls on this device for the last alert status.',
    ],
  },
  {
    date: '2026-12-30', id: 'call-audio-recovery', builds: { ios: '1.1.7 · Internal TestFlight build 26', android: '1.1.7 · Google Play internal build 16', mac: '1.1.21', windows: '1.1.19' },
    changes: [
      'Pepper recovers more speech when audio packets arrive late or go missing.',
      'Video calls and screen sharing no longer interrupt audio when both need to read the same call details at once.',
    ],
  },
  {
    date: '2026-12-30', id: 'desktop-video-calls', builds: { mac: '1.1.20', windows: '1.1.18' },
    changes: [
      'Open Pepper on both devices and choose Video call in a contact’s chat.',
      'You can answer with audio only and turn on your camera later.',
      'On a direct call, choose Share to show a window or display without sending its sound.',
      'To start a voice call in a three-person group, all three people need compatible apps open and accounts on the same Pepper Node.',
      'Select a call in the conversation to call your contact back.',
    ],
  },
  {
    date: '2026-12-30', id: 'group-call-audio', builds: { ios: '1.1.6 · Internal TestFlight build 25', android: '1.1.6 · Google Play internal build 15' },
    changes: [
      'On iOS and iPadOS 16.4 through 26, choose Share screen, tap the broadcast button and select Start Broadcast.',
      'You can choose where you hear a three-person call and see who is still talking after the person who started it leaves.',
    ],
  },
  {
    date: '2026-12-30', id: 'mobile-video-calls', builds: { ios: '1.1.5 · Internal TestFlight build 24', android: '1.1.5 · Google Play internal build 14' },
    changes: [
      'With both apps open, you can make a direct video call or answer with audio only on supported devices.',
      'Choose Share screen during a direct call on iOS or iPadOS 27 or later, or Android 14 or later.',
      'Calls answered from the lock screen stay voice only.',
      'You can start a voice call in a three-person group when everyone has Pepper open and uses the same Pepper Node.',
      'Tap a call in a chat to call your contact back.',
      'Open the menu in Chats to see recent calls and missed calls.',
    ],
  },
  {
    date: '2026-12-30', id: 'call-setup', builds: { ios: 'App update', android: 'App update' },
    changes: [
      'On Pepper 1.1.4, you can start a call without a separate first-call notice.',
      'If you already allow notifications and microphone access, Pepper tries to set up incoming calls unless you turned them off.',
    ],
  },
  {
    date: '2026-12-29', id: 'voice-call-audio', builds: { ios: '1.1.4 · Internal TestFlight build 23', android: '1.1.4 · Google Play internal build 13', mac: '1.1.18', windows: '1.1.17' },
    changes: [
      'Update both apps so either device can make the direct audio connection after you answer.',
      'You can hear when a call rings, connects, reconnects or ends.',
      'During a call, choose where you hear the other person, including your phone’s speaker or a connected Bluetooth headset.',
      'On Windows, a dropped microphone frame no longer ends the call.',
    ],
  },
  {
    date: '2026-12-29', id: 'incoming-call-setup', builds: { ios: 'App update', android: 'App update' },
    changes: [
      'On Pepper 1.1.3, incoming calls are now selected when you set up notifications. If you turned them off, they stay off. Check Settings → Notifications to finish setup on each phone.',
      'The phone button stays in your contact’s chat. Voice call and Close now respond to taps on Android even if your finger moves slightly.',
      'Answering near the end of a ring gives you the full time to connect. If the call ends before audio starts, Pepper tells you and offers the caller a retry.',
    ],
  },
  {
    date: '2026-12-29', id: 'node-1-1-4', builds: { node: '1.1.4' },
    changes: [
      'Everyone on the node can now turn on incoming voice calls on a supported phone. No server configuration is required.',
      'The original 1.1.3 apps required you to turn on lock-screen ringing separately on each phone.',
    ],
  },
  {
    date: '2026-12-29', id: 'voice-calls', builds: { ios: '1.1.3 · Internal TestFlight build 22', android: '1.1.3 · Google Play internal build 12', mac: '1.1.17', windows: '1.1.16' },
    changes: [
      'Both people need an updated app and Pepper Node 1.1.3 or later.',
      'Choose the phone button in a contact’s chat, then Voice call.',
      'Use the down arrow to keep chatting during a call and select the name in the call bar to return.',
      'Open Calls in the Chats menu to see recent and missed calls across your devices.',
      'To answer calls on a locked phone, update to Pepper Node 1.1.4 or later. Turn on message notifications and Incoming voice calls in Settings → Notifications on each phone.',
    ],
  },
  {
    date: '2026-12-29', id: 'public-testflight-21', builds: { ios: '1.1.2 · Public TestFlight build 21' },
    changes: [
      'Public TestFlight testers can swipe through photos and videos in chat and limit nearby media downloads in Settings → Data and media.',
    ],
  },
  {
    date: '2026-12-29', id: 'node-1-1-3', builds: { node: '1.1.3' },
    changes: [
      'This update prepares your node for voice calls between contacts once compatible apps are available.',
      'Background ringing and forwarding encrypted audio through your node are off by default.',
    ],
  },
  {
    date: '2026-12-29', id: 'viewer-playback', builds: { ios: 'App update', android: 'App update', mac: '1.1.16', windows: '1.1.15' },
    changes: [
      'On Mac and Windows, narrowing the window with Search open keeps the viewer on screen.',
      'On Mac, the viewer stays open when your display changes or you return to Pepper from the Dock.',
      'On Windows, leaving full screen keeps your photo or video open in the Pepper window.',
      'On iOS and Android, deleting a different photo no longer restarts a large video during playback. Requires Pepper 1.1.2 or later.',
    ],
  },
  {
    date: '2026-12-29', id: 'location-messages', builds: { ios: 'App update', android: 'App update', mac: '1.1.15', windows: '1.1.14' },
    changes: [
      'Shared locations now show the map across the full width of the bubble, with location details below.',
      'On iOS and Android, this change requires Pepper 1.1.2 or later.',
    ],
  },
  {
    date: '2026-12-29', id: 'transcript-scrolling', builds: { ios: 'App update', android: 'App update', mac: '1.1.14', windows: '1.1.13' },
    changes: [
      'On iOS and Android, these changes require Pepper 1.1.2 or later.',
      'Link previews use the message bubble itself, with your comments above the preview.',
      'On Mac and Windows, you keep your place when older messages load as you scroll up.',
      'On Windows, resizing the message field no longer pulls you back to the latest message while you scroll.',
    ],
  },
  {
    date: '2026-12-29', id: 'video-controls', builds: { ios: 'App update', android: 'App update', mac: '1.1.13', windows: '1.1.12' },
    changes: [
      'On iOS and Android, these changes require Pepper 1.1.2 or later.',
      'Check the length of a video in the top left of its preview when the duration is available.',
      'With Conserve mobile data on, large videos also show the download size until the video is on your device.',
      'Use the bar at the bottom of a video to play, pause, mute or skip to another point.',
      'The controls stay visible while you pause or drag the timeline.',
      'On macOS, the timeline no longer covers More or Close.',
    ],
  },
  {
    date: '2026-12-29', id: 'video-replay', builds: { ios: 'App update', android: 'App update', mac: '1.1.12', windows: '1.1.11' },
    changes: [
      'On iOS and Android, these changes require Pepper 1.1.2 or later.',
      'See a still frame from a large video before you play it. On metered connections, Conserve mobile data limits previews to what’s on your device.',
      'Return to a chat and replay a video without downloading it again while it’s still cached on this device.',
    ],
  },
  {
    date: '2026-12-29', id: 'desktop-slash-search', builds: { mac: '1.1.11', windows: '1.1.10' },
    changes: [
      'Press / in the chat list to search all chats. In a text field, / still types a slash.',
      'Press Escape to return to the same spot in the chat list.',
    ],
  },
  {
    date: '2026-12-29', id: 'settings-previews', builds: { ios: 'App update', android: 'App update', mac: '1.1.10', windows: '1.1.9' },
    changes: [
      'On iOS and Android, these changes require Pepper 1.1.2 or later.',
      'Settings → Chats shows how pinned chats look as Circles or Rows.',
      'In Appearance, preview a conversation as you change themes or turn timestamps on and off.',
      'Data and media shows the photo and video resolutions for each quality setting.',
      'Notifications explains what each option shows on this device.',
      'Pepper Node separates connection details, access and diagnostics.',
    ],
  },
  {
    date: '2026-12-29', id: 'public-testflight-20', builds: { ios: '1.1.1 · Public TestFlight build 20' },
    changes: [
      'Public TestFlight testers can now send larger videos and play them in chat.',
      'For videos over 64 MiB, everyone’s node must be online and running Pepper Node 1.1.1 or later.',
    ],
  },
  {
    date: '2026-12-29', id: 'settings-by-topic', builds: { ios: 'App update', android: 'App update', mac: '1.1.9', windows: '1.1.8' },
    changes: [
      'You can find Chats, Appearance, Notifications and Data and media in the same order on your phone and computer.',
      'Open Settings → Account and privacy to change forwarding defaults or log out.',
      'Check your connection in Settings and open Pepper Node for updates and diagnostics.',
      'The mobile update requires Pepper 1.1.2, available through internal testing on TestFlight and Google Play.',
    ],
  },
  {
    date: '2026-12-29', id: 'return-to-chats', builds: { ios: 'App update', android: 'App update', mac: '1.1.8', windows: '1.1.7' },
    changes: [
      'When you go back to Chats, the list stays where you left it, including in the sidebar on tablets.',
      'Chats open more smoothly on Mac and Windows.',
      'On all devices, reopening a chat reuses recently viewed photos.',
    ],
  },
  {
    date: '2026-12-29', id: 'open-a-photo', builds: { ios: 'App update', android: 'App update', mac: '1.1.7', windows: '1.1.6' },
    changes: [
      'On iOS and Android, photos expand without a flash of color and the keyboard stays in place behind the viewer.',
      'On Mac, photos keep their colors when you click them or move keyboard focus to them.',
      'On Windows, closing a photo returns the cursor to the same spot in your draft.',
    ],
  },
  {
    date: '2026-12-29', id: 'group-photo-labels', builds: { ios: 'App update', android: '1.1.2 · Google Play internal build 11', mac: '1.1.6', windows: '1.1.5' },
    changes: [
      'Group photos and videos show the sender’s avatar without repeating their name above the image, unless the message includes a reply or a forward.',
      'Consecutive messages from the same person share one avatar when they arrive less than ten minutes apart on the same day.',
    ],
  },
  {
    date: '2026-12-29', id: 'gallery-previews', builds: { ios: '1.1.2 · Internal TestFlight build 21', android: '1.1.2 · Google Play internal build 11', mac: '1.1.5', windows: '1.1.5' },
    changes: [
      'Pepper loads nearby photos and videos ahead of time and keeps previews visible while videos start.',
      'On each phone or tablet, turn on Conserve mobile data in Settings → Data and media to skip preloading on cellular and metered networks.',
    ],
  },
  {
    date: '2026-12-29', id: 'mac-1-1-4-windows-1-1-3', builds: { mac: '1.1.4', windows: '1.1.3' },
    changes: [
      'Jump to latest now reaches the last message even if you’re far back in a chat or the message field grows during the jump.',
      'On Windows, right-click a misspelled word to see spelling suggestions.',
      'On Windows, reading the latest Pepper News post clears the unread badge across your devices.',
    ],
  },
  {
    date: '2026-12-29', id: 'node-1-1-2', builds: { node: '1.1.2' },
    changes: [
      'On Yeet OS with UDP lease support, Pepper automatically requests a separate port for each account so devices can connect directly.',
      'For an existing installation, recreate the service with the latest Compose template and keep your current data volume.',
    ],
  },
  {
    date: '2026-12-28', id: 'connection-status', builds: { ios: 'App update', android: 'App update', mac: '1.1.3', windows: '1.1.2' },
    changes: [
      'Settings keeps showing whether you’re connected directly or through a relay when a notification refreshes your chats.',
    ],
  },
  {
    date: '2026-12-28', id: 'mac-1-1-2', builds: { mac: '1.1.2' },
    changes: [
      'Fixed a Mac issue that left :p as plain text after you pressed Space. It now turns into 😛.',
    ],
  },
  {
    date: '2026-12-28', id: 'ios-android-mac-windows-1-1-1', builds: { ios: '1.1.1 · Internal TestFlight build 20', android: '1.1.1 · Google Play internal build 10', mac: '1.1.1', windows: '1.1.1' },
    changes: [
      'You can send larger videos and play them in chat.',
      'For videos over 64 MiB, everyone’s node must be online and running Pepper Node 1.1.1 or later when you send.',
      'If the owner makes you an admin, you can check for and install node updates in Settings → Account & node.',
      'Type :pray to find 🙏. For 😛, type :p and press Space. Backspace brings back :p.',
    ],
  },
  {
    date: '2026-12-28', id: 'node-1-1-1', builds: { node: '1.1.1' },
    changes: [
      'Sign in to Manage node again after updating.',
      'In People, the owner can give members permission to check for and install node updates or revoke that permission.',
      'Only the owner can change the update schedule or see the registration link after setup.',
      'To send a video over 64 MiB, use Pepper 1.1.1 or later and make sure everyone’s node is online and running Pepper Node 1.1.1 or later.',
    ],
  },
  {
    date: '2026-12-28', id: 'apps-1-1-0', builds: { ios: '1.1.0 · Internal TestFlight build 19', android: '1.1.0 · Google Play internal build 9', mac: '1.1.0', windows: '1.1.0' },
    changes: [
      'Open Requests above your chats to review contact requests and group invitations in one place.',
      'With Pepper Node 1.1.0 or later, new contacts appear just below your pins and any pending requests.',
      'Pepper Node 1.1.0 or later also supports previews for links you send to Saved Messages.',
      'Pepper shows previews for public posts on X, Reddit, YouTube, TikTok and Instagram when the site provides one.',
      'When your device requests a preview, the site and its image host can see your IP address.',
      'Turn on Show node route in Settings → Advanced to see a green dot for a direct connection or an amber dot for a relay.',
      'When you drop a pinned chat, its avatar no longer appears twice.',
    ],
  },
  {
    date: '2026-12-28', id: 'mac-windows-keyboard-1-1-0', builds: { mac: '1.1.0', windows: '1.1.0' },
    changes: [
      'When you browse Chats with ↑ and ↓ or J and K, the highlight clears after two seconds of inactivity.',
    ],
  },
  {
    date: '2026-12-28', id: 'node-1-1-0', builds: { node: '1.1.0' },
    changes: [
      'You can update directly from Pepper Node 0.66.0 or later to this beta.',
      'Your node records when a contact request is accepted so Pepper 1.1.0 or later can show new contacts near the top of Chats.',
      'When you add or remove a link preview in Saved Messages, the change syncs to your other devices.',
      'If you log connection paths, session summaries show how much data each device sent and received directly and through a relay.',
    ],
  },
  {
    date: '2026-12-28', id: 'windows-1-0-18', builds: { windows: '1.0.18' },
    changes: [
      'Keep Pepper running in the system tray to get alerts for contact requests and group invitations while the window is closed.',
      'You can paste a file or drop it into a chat even if Pepper can’t preview it.',
      'Use ↑ and ↓ or J and K to browse chats and pins without marking them as read, then press Enter to open one.',
    ],
  },
  {
    date: '2026-12-28', id: 'ios-18', builds: { ios: '1.0.0 · Public TestFlight build 18' },
    changes: [
      'On iPad, drag the divider to resize the chat list or tap it to show just the avatars.',
      'In Files, choose Share → Pepper, then select Saved Messages or a chat.',
      'Pepper sends the document the next time you open the app.',
      'Press and hold a message marked Not sent to delete it from this device.',
    ],
  },
  {
    date: '2026-12-28', id: 'android-8', builds: { android: '1.0.0 · Google Play internal build 8' },
    changes: [
      'On a tablet, drag the divider to resize Chats beside your conversation or tap it to show just the avatars.',
      'You can share a file from another app to Pepper and choose Saved Messages or a chat.',
      'Press and hold a message marked Not sent to delete it from this device.',
      'The gallery shows a video’s cached thumbnail as you first swipe to it.',
    ],
  },
  {
    date: '2026-12-28', id: 'mac-1-0-21', builds: { mac: '1.0.21' },
    changes: [
      'In Finder, choose Share → Pepper → Save to add a file to Saved Messages.',
      'Use ↑ and ↓ or J and K to browse chats and pins without marking them as read, then press Return to open one.',
    ],
  },
  {
    date: '2026-12-28', id: 'apps-photo-replies', builds: { ios: '1.0.0 · Public TestFlight build 18', android: '1.0.0 · Google Play internal build 8', mac: '1.0.21', windows: '1.0.18' },
    changes: [
      'You can reply to an individual photo in an album and open that photo from the thumbnail in your reply.',
      'In the photo viewer, choose Show in Chat to read the messages around the original photo.',
      'Pepper keeps nearby photos ready as you move through the gallery.',
      'With Pepper Node 0.76.6 or later, notifications for contact requests and group invitations open Requests.',
    ],
  },
  {
    date: '2026-12-28', id: 'node-0-76-6', builds: { node: '0.76.6' },
    changes: [
      'If you use PEPPER_IROH_ADDR, keep the owner’s port fixed and publish each member’s assigned UDP port on your trusted LAN for direct connections.',
      'Existing devices stay paired and can still use a relay.',
      'If notifications are on, supported devices alert you to contact requests and group invitations without changing your unread count.',
    ],
  },
  {
    date: '2026-12-28', id: 'mac-1-0-20', builds: { mac: '1.0.20' },
    changes: [
      'Pepper for Mac now signs updates separately from the app build. Choose Pepper → Check for Updates… to install this release.',
    ],
  },
  {
    date: '2026-12-28', id: 'node-0-76-5', builds: { node: '0.76.5' },
    changes: [
      'Pepper Node now uses a separate service to sign updates. Your archive and Docker Compose settings stay the same.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-76-4', builds: { node: '0.76.4' },
    changes: [
      'Pepper Node uses salted Argon2id hashes for the optional registration password. Existing accounts and invitations keep working.',
    ],
  },
  {
    date: '2026-12-27', id: 'desktop-delivery', builds: { mac: '1.0.19', windows: '1.0.17' },
    changes: [
      'Right-click a message marked Not sent to delete it.',
      'The unread divider appears with the first new message even when Pepper is in the background.',
      'Back and Search stay in place when you open group details.',
      'The pointer changes to a hand over links in messages.',
      'Settings shows the version of Pepper Node you’re connected to.',
      'With Pepper Node 0.76.3, Sent means your node has saved the message. Delivered means every recipient’s node has it.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-76-3', builds: { node: '0.76.3' },
    changes: [
      'Your node queues photos and videos while a recipient is offline.',
      'Small PNG images keep their transparency when everyone can receive them. Otherwise, Pepper sends a JPEG.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-76-2', builds: { node: '0.76.2' },
    changes: [
      'Update your Docker Compose file to include the isolated preview service when upgrading to Pepper Node 0.76.2.',
      'PDF, EPUB and Office files still download with the old Compose file, but their previews are blank until the service runs.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-76-1', builds: { node: '0.76.1' },
    changes: [
      'A security update to SQLite fixes a memory disclosure issue when opening a specially crafted database or write-ahead log.',
    ],
  },
  {
    date: '2026-12-27', id: 'apps-group-contacts', builds: { ios: 'App update', android: 'App update', mac: '1.0.18', windows: '1.0.16' },
    changes: [
      'You can request a private chat from a group member’s profile when both nodes run 0.76.0 or later.',
      'In Settings → Invitations, you can revoke unused contact links or require a six-digit code.',
    ],
  },
  {
    date: '2026-12-27', id: 'mobile-pins-emoticons', builds: { ios: 'App update', android: 'App update' },
    changes: [
      'Turn on Show pins as chat rows in Settings → Chats to keep pinned chats at the top of the list.',
      'Type <3 followed by a space to insert a heart, or press Backspace after it appears to restore the original text.',
    ],
  },
  {
    date: '2026-12-27', id: 'mac-1-0-17', builds: { mac: '1.0.17' },
    changes: [
      'Opening a chat with one unread message brings it into view above the composer.',
    ],
  },
  {
    date: '2026-12-27', id: 'mac-1-0-16', builds: { mac: '1.0.16', windows: '1.0.15' },
    changes: [
      'Pinned chats can appear as regular rows at the top of Chats.',
      'A single emoji sent as a reply appears beside the quote.',
      'Returning to an unread chat keeps the first unread message in view.',
    ],
  },
  {
    date: '2026-12-27', id: 'mac-1-0-15', builds: { mac: '1.0.15', windows: '1.0.14' },
    changes: [
      'The unread badge clears when all new messages are visible.',
      'Type <3 followed by a space to insert a heart, then press Backspace once to restore <3.',
    ],
  },
  {
    date: '2026-12-27', id: 'apps-photo-notifications', builds: { ios: 'TestFlight 17', android: 'internal beta 7', mac: '1.0.14', windows: '1.0.13' },
    changes: [
      'Photo notifications include a thumbnail when previews are on and your node runs 0.74.2 or later.',
      'Albums keep their place in the chat while photos load.',
    ],
  },
  {
    date: '2026-12-27', id: 'mac-1-0-13', builds: { mac: '1.0.13', windows: '1.0.12' },
    changes: [
      'Unsubscribe is in the Pepper News menu and asks for confirmation.',
    ],
  },
  {
    date: '2026-12-27', id: 'mac-1-0-12', builds: { mac: '1.0.12', windows: '1.0.11' },
    changes: [
      'Dragging an EPUB into a chat attaches it as a file.',
      'You can close the update window and check progress later while your node updates.',
    ],
  },
  {
    date: '2026-12-27', id: 'apps-file-previews', builds: { ios: 'TestFlight 16', android: 'internal beta 6', mac: '1.0.11', windows: '1.0.10' },
    changes: [
      'You can read PDFs and text files in a chat without opening another app.',
      'Pepper Node 0.74.0 or later adds page previews, book covers and text excerpts to older messages.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-76-0', builds: { node: '0.76.0' },
    changes: [
      'With both nodes on 0.76.0 or later, you can send a contact request from a group member’s profile.',
      'In Settings → Invitations, you can revoke unused contact links or require a six-digit code.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-75-0', builds: { node: '0.75.0' },
    changes: [
      'Your choice of circles or rows for pinned chats syncs across your devices.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-74-2', builds: { node: '0.74.2' },
    changes: [
      'Photo notifications can include an encrypted thumbnail so your chat can show the photo or album while the full images load.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-74-1', builds: { node: '0.74.1' },
    changes: [
      'Pull the new container image once to get faster update checks and automatic retries for slow downloads.',
      'Your installation window stays the same.',
    ],
  },
  {
    date: '2026-12-27', id: 'node-0-74-0', builds: { node: '0.74.0' },
    changes: [
      'Your node generates previews for PDFs, EPUBs and text files locally, including files already in your chats.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-73-0', builds: { node: '0.73.0' },
    changes: [
      'Reading a Pepper News post or unsubscribing on one device updates your other devices.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-72-0', builds: { node: '0.72.0' },
    changes: [
      'Your pinned chats keep the same order across devices.',
      'When a bot sends an alert about an edit, the chat moves to the top of the list.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-71-1', builds: { node: '0.71.1' },
    changes: [
      'Updated nodes can exchange Live Photos, Motion Photos and HDR videos.',
      'Older apps can still display the photo or play the video in standard dynamic range.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-70-0', builds: { node: '0.70.0' },
    changes: [
      'Bots can send transparent PNGs in private replies and alerts to the node owner.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-69-0', builds: { node: '0.69.0' },
    changes: [
      'Photo and video quality settings sync across devices.',
      'Updated nodes can exchange larger photos and videos.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-68-1', builds: { node: '0.68.1' },
    changes: [
      'The setup page refreshes its sign-in QR code when you return to the page.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-68-0', builds: { node: '0.68.0' },
    changes: [
      'Nodes can continue exchanging direct and group messages while one side updates.',
    ],
  },
  {
    date: '2026-12-26', id: 'node-0-67-0', builds: { node: '0.67.0' },
    changes: [
      'The setup page offers a separate sign-in link and QR code for existing accounts, even when registration is open.',
    ],
  },
  {
    date: '2026-12-26', id: 'ios-15', builds: { ios: 'TestFlight 15' },
    changes: [
      'Tap + and choose GIF to search from the message field.',
      'A single emoji appears larger and without a chat bubble.',
      'Drag a pinned chat onto the chat list to unpin it.',
    ],
  },
  {
    date: '2026-12-26', id: 'mobile-emoji-search', builds: { ios: 'App update', android: 'App update' },
    changes: [
      'Type a colon followed by a name to find an emoji as you write.',
      'Pepper News brings release highlights to your chat list.',
    ],
  },
  {
    date: '2026-12-26', id: 'android-5', builds: { android: 'internal beta 5' },
    changes: [
      'Drag pinned chats to rearrange them across devices with Pepper Node 0.72.0 or later.',
    ],
  },
  {
    date: '2026-12-26', id: 'android-4', builds: { android: 'internal beta 4' },
    changes: [
      'Tap the motion icon on a supported Motion Photo to send the clip and sound along with the still image.',
      'High quality can preserve HDR video for compatible displays.',
    ],
  },
  {
    date: '2026-12-26', id: 'android-3', builds: { android: 'internal beta 3' },
    changes: [
      'Choose separate photo and video quality defaults in Settings → Chats → Media quality.',
      'Tap an attachment before sending to change its quality just this once.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-10', builds: { mac: '1.0.10', windows: '1.0.9' },
    changes: [
      'A single emoji appears full size without a message bubble.',
      'Choose GIF from the + menu to search for a GIF.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-9', builds: { mac: '1.0.9', windows: '1.0.8' },
    changes: [
      'Pepper News shows short demos of new features in Chats on Pepper Node 0.73.0 or later.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-8', builds: { mac: '1.0.8', windows: '1.0.7' },
    changes: [
      'Type a colon and a few letters to find an emoji without leaving the composer.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-7', builds: { mac: '1.0.7', windows: '1.0.6' },
    changes: [
      'Drag pinned chats to reorder them across devices with Pepper Node 0.72.0 or later.',
      'A bot edit that sends a notification moves the chat up the list and marks it unread.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-6', builds: { mac: '1.0.6', windows: '1.0.5' },
    changes: [
      'You can play Live Photos and Motion Photos with sound.',
      'On Mac, compatible displays also play video in HDR.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-5', builds: { mac: '1.0.5', windows: '1.0.4' },
    changes: [
      'An empty composer no longer blocks updates.',
      'You can choose Update anyway if you have unsent changes.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-4', builds: { mac: '1.0.4', windows: '1.0.3' },
    changes: [
      'Choose Apply to all in a photo or video preview to change the quality of the whole selection.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-3', builds: { mac: '1.0.3', windows: '1.0.2' },
    changes: [
      'You can set separate upload quality defaults for photos and videos in Settings.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-2', builds: { mac: '1.0.2', windows: '1.0.1' },
    changes: [
      'You can share a contact link from My Profile.',
    ],
  },
  {
    date: '2026-12-26', id: 'mac-1-0-1', builds: { mac: '1.0.1' },
    changes: [
      'Signing back in restores the notification preference for that account.',
    ],
  },
  {
    date: '2026-12-25', id: 'node-0-66-0', builds: { node: '0.66.0' },
    changes: [
      'Group members can see each other’s names, profile photos and bios without adding each other as contacts.',
      'Existing profile photos appear automatically once both nodes update.',
    ],
  },
  {
    date: '2026-12-25', id: 'node-0-65-0', builds: { node: 'Preview 0.65.0' },
    changes: [
      'Bots can notify a group about an edit without replacing the original message.',
    ],
  },
  {
    date: '2026-12-25', id: 'node-0-64-0', builds: { node: 'Preview 0.64.0' },
    changes: [
      'Photos sent as PNGs keep their transparent backgrounds when all the nodes in the chat support PNG.',
    ],
  },
  {
    date: '2026-12-25', id: 'node-0-63-0', builds: { node: 'Preview 0.63.0' },
    changes: [
      'Install the updated container image to manage signed node updates from the app or web console.',
      'Automatic installation is off by default and runs in a daily window you choose.',
    ],
  },
  {
    date: '2026-12-25', id: 'mobile-group-profiles', builds: { ios: 'Preview', android: 'Preview' },
    changes: [
      'People in the same group can see each other’s profile photos and bios before they become contacts.',
    ],
  },
  {
    date: '2026-12-25', id: 'mac-1-0-0', builds: { mac: '1.0.0', windows: '1.0.0' },
    changes: [
      'You can link a computer by scanning its QR code with a signed-in phone or sign in with a passkey.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-125', builds: { mac: 'Preview 1.0.125', windows: 'Preview 1.0.99' },
    changes: [
      'Messages continue over a relay while the app retries a direct connection.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-124', builds: { mac: 'Preview 1.0.124', windows: 'Preview 1.0.98' },
    changes: [
      'Location previews show the streets around the shared pin.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-123', builds: { mac: 'Preview 1.0.123', windows: 'Preview 1.0.97' },
    changes: [
      'People in a group can see each other’s names, photos and bios before they become contacts.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-121', builds: { mac: 'Preview 1.0.121', windows: 'Preview 1.0.95' },
    changes: [
      'Transparent PNGs keep their backgrounds clear in chat.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-120', builds: { mac: 'Preview 1.0.120' },
    changes: [
      'Leaving a chat open on Mac no longer causes high CPU usage.',
    ],
  },
  {
    date: '2026-12-25', id: 'preview-mac-1-0-117', builds: { mac: 'Preview 1.0.117', windows: 'Preview 1.0.91' },
    changes: [
      'Node owners can schedule automatic updates from Settings.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-62-0', builds: { node: 'Preview 0.62.0' },
    changes: [
      'Location notifications omit coordinates, and forwarding a live location shares a fixed pin.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-61-0', builds: { node: 'Preview 0.61.0' },
    changes: [
      'Bots can edit and delete their own group posts when all participating nodes support those actions.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-60-0', builds: { node: 'Preview 0.60.0' },
    changes: [
      'A slow media transfer no longer holds up other requests to your node.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-59-0', builds: { node: 'Preview 0.59.0' },
    changes: [
      'Your choice to hide the original sender when forwarding messages syncs across devices.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-58-0', builds: { node: 'Preview 0.58.0' },
    changes: [
      'Node owners can edit a hosted bot’s name, description and photo from a linked device.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-57-0', builds: { node: 'Preview 0.57.0' },
    changes: [
      'With notification previews enabled, iOS, Android and macOS can show incoming messages in the chat while reconnecting.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-56-0', builds: { node: 'Preview 0.56.0' },
    changes: [
      'You can start a draft on one device and finish it on another.',
      'Unsent attachments stay on the device where you selected them.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-55-0', builds: { node: 'Preview 0.55.0' },
    changes: [
      'Bots can confirm delivery and show a typing indicator while preparing a reply.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-54-0', builds: { node: 'Preview 0.54.0' },
    changes: [
      'Bots can opt in to receive reactions to their messages in direct and group chats.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-53-0', builds: { node: 'Preview 0.53.0' },
    changes: [
      'Node owners can send a photo in a private chat with a bot that accepts photos.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-52-0', builds: { node: 'Preview 0.52.0' },
    changes: [
      'Bots can attach a JPEG to a private reply or alert for the node owner.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-51-0', builds: { node: 'Preview 0.51.0' },
    changes: [
      'Profile photos for people and bots keep transparent backgrounds.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-50-0', builds: { node: 'Preview 0.50.0' },
    changes: [
      'Node owners can sign in to the web console with a one-time code sent to their linked devices.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-49-0', builds: { node: 'Preview 0.49.0' },
    changes: [
      'Node owners can turn direct messages and owner alerts on or off separately and limit a bot to selected groups.',
    ],
  },
  {
    date: '2026-12-24', id: 'node-0-48-0', builds: { node: 'Preview 0.48.0' },
    changes: [
      'Bots can send private alerts to their node owner and post in groups that grant permission.',
    ],
  },
  {
    date: '2026-12-24', id: 'mobile-forwarding', builds: { ios: 'Preview', android: 'Preview' },
    changes: [
      'Turn on Hide sender when forwarding in Settings → Chats to leave out the original sender’s name by default.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-116', builds: { mac: 'Preview 1.0.116', windows: 'Preview 1.0.90' },
    changes: [
      'You can follow a live location in a chat and see when it last changed.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-115', builds: { mac: 'Preview 1.0.115', windows: 'Preview 1.0.89' },
    changes: [
      'You can keep writing while a photo uploads on a slow connection.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-113', builds: { mac: 'Preview 1.0.113', windows: 'Preview 1.0.87' },
    changes: [
      'You can hide the original sender’s name by default when forwarding messages.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-107', builds: { mac: 'Preview 1.0.107', windows: 'Preview 1.0.82' },
    changes: [
      'Pepper Node 0.56.0 or later syncs text drafts across your devices.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-103', builds: { mac: 'Preview 1.0.103', windows: 'Preview 1.0.78' },
    changes: [
      'You can send a photo with a question in its caption to a bot you host.',
    ],
  },
  {
    date: '2026-12-24', id: 'preview-mac-1-0-100', builds: { mac: 'Preview 1.0.100', windows: 'Preview 1.0.75' },
    changes: [
      'Node owners can sign in to the web admin with a one-time code from the app.',
    ],
  },
  {
    date: '2026-12-23', id: 'node-0-47-1', builds: { node: 'Preview 0.47.1' },
    changes: [
      'A delayed photo upload during registration no longer replaces a newer profile photo.',
    ],
  },
  {
    date: '2026-12-23', id: 'node-0-47-0', builds: { node: 'Preview 0.47.0' },
    changes: [
      'Node owners can create bots and manage their credentials in the web console.',
    ],
  },
  {
    date: '2026-12-23', id: 'node-0-46-0', builds: { node: 'Preview 0.46.0' },
    changes: [
      'Mentions work across nodes, and group chats show who’s typing.',
    ],
  },
  {
    date: '2026-12-23', id: 'node-0-45-1', builds: { node: 'Preview 0.45.1' },
    changes: [
      'Linked devices can identify which recent messages are unread.',
    ],
  },
  {
    date: '2026-12-23', id: 'mobile-mentions', builds: { ios: 'Preview', android: 'Preview' },
    changes: [
      'Type @ in a group chat to mention a member without overriding their mute settings.',
      'The typing indicator shows the photos of up to three people typing in a group.',
    ],
  },
  {
    date: '2026-12-23', id: 'preview-windows-1-0-71', builds: { windows: 'Preview 1.0.71' },
    changes: [
      'Press Ctrl+K and type part of a name to switch chats.',
    ],
  },
  {
    date: '2026-12-23', id: 'preview-windows-1-0-70', builds: { windows: 'Preview 1.0.70' },
    changes: [
      'Type @ to mention someone in a chat.',
    ],
  },
  {
    date: '2026-12-23', id: 'preview-windows-1-0-69', builds: { windows: 'Preview 1.0.69' },
    changes: [
      'Reading offline clears the unread count even if you restart the app before reconnecting.',
    ],
  },
  {
    date: '2026-12-22', id: 'node-0-45-0', builds: { node: 'Preview 0.45.0' },
    changes: [
      'You can react to a photo and its caption separately.',
    ],
  },
  {
    date: '2026-12-22', id: 'node-0-44-0', builds: { node: 'Preview 0.44.0' },
    changes: [
      'A contact’s approximate last active time remains available for up to 24 hours, even after your node restarts.',
    ],
  },
  {
    date: '2026-12-22', id: 'node-0-43-0', builds: { node: 'Preview 0.43.0' },
    changes: [
      'You can send files up to 4 GiB between compatible nodes.',
      'Nodes can resume interrupted file transfers.',
    ],
  },
  {
    date: '2026-12-22', id: 'mobile-caption-reactions', builds: { ios: 'Preview', android: 'Preview' },
    changes: [
      'You can react to a photo and its caption separately.',
    ],
  },
  {
    date: '2026-12-22', id: 'preview-windows-1-0-65', builds: { windows: 'Preview 1.0.65' },
    changes: [
      'Large file transfers that previously stalled can start and resume.',
    ],
  },
  {
    date: '2026-12-22', id: 'preview-windows-1-0-63', builds: { windows: 'Preview 1.0.63' },
    changes: [
      'You can select several messages to forward, share or delete together.',
    ],
  },
  {
    date: '2026-12-22', id: 'preview-windows-1-0-60', builds: { windows: 'Preview 1.0.60' },
    changes: [
      'With node version 0.43.0 or later, you can send files up to 4 GiB.',
    ],
  },
];
