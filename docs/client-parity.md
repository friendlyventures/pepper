# Client parity

Compare the same account, node version and conversation on iOS, Android, macOS and Windows. Use disposable accounts. Record the native build and active mobile update because an installed build can be running a newer bundle.

Start with the outcome a person expects. A keyboard shortcut, a native sheet, or the Duo side rail can change how they get there. Check the narrowest layout, larger text, and keyboard or pointer access where applicable.

## Profile regression checks

| Scenario | Expected on all four clients |
| --- | --- |
| A direct contact becomes active or starts typing | The dot agrees across Chats, the chat header and the profile. The profile says Online. |
| The contact leaves | After activity expires, the profile uses the node’s last-seen age. A missing observation shows Last seen unavailable. |
| Disconnect, then reconnect with messages to catch up on | Status unavailable while disconnected. The first fresh page restores status. A late response from before suspension cannot restore stale activity. |
| Open Saved Messages, a group, or a deleted profile | No personal activity label or dot. A deleted chat shows Deleted account even with retained history. |
| Open a contact photo and dismiss it | Return to the same profile. No photo action for initials. |
| Open a group containing two people with the same name | The roster distinguishes joined members by stable ID prefixes. Check the target in the removal confirmation and cancel. |
| Browse Shared links | Check a rich card, a broken thumbnail, a removed preview, and two links in one post. Verify the destination and date for each. Opening the list should make no requests to those sites. |

## Deleting messages

On iOS, Android, macOS, Windows and Linux, send five short test messages in Saved Messages. Delete the third. At the live end, the first two should slide down together and the last two should stay still. Then delete the last message. Try two separated selections and deleting the last message on a day. The transcript should close only the space that disappeared, including any date label that went away. Check with reduced motion and after scrolling into older history. Paging alone should never look like a deletion.

The slide follows the change in the transcript. The particle effect needs a visible bubble. Mobile captures one bubble from the message menu. For a selection or a deletion arriving from another device, mobile closes the gaps without keeping snapshots through a series of network requests. Desktop can capture several visible bubbles just before the rows disappear. Canceling or failing a deletion should leave the remaining messages and draft in place.

## Other screens

Compare pins, search and result jumps, unread counts, reply and reaction actions, forwarding options, group editing, invitation controls and account settings. Check the same actions after backgrounding, including an unsent draft. For updates, distinguish signed mobile bundles, desktop installers and store-managed builds.

Forward a message with a comment to multiple chats. If the comment fails after the message goes through, retry and check that each chat receives one copy of the message and one comment.

The December 2026 source audit found these remaining differences to track separately.

- Mobile can reshare or cancel an active node invitation. Desktop copies the link without retaining the invitation controls.
- Account deletion with typed confirmation and passkey verification is available on mobile. Desktop offers logout.
