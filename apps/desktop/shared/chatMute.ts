import type { ChatMuteMenu } from '../../mobile/chatMuteMenu';
import type { Person } from '../../mobile/model';

export function chatMuteHint(peer: Person, appOnly: boolean) {
  if (peer.bot || appOnly) return;
  return peer.group ? 'Muting includes mentions and replies. Calls still ring.' : 'Calls still ring when muted.';
}

export function notificationLabel(mute: ChatMuteMenu | undefined, alerts: boolean, fallback: string) {
  if (!mute) return fallback;
  return 'Notifications, ' + (mute.muted ? mute.status : alerts ? 'On' : 'Tab muted');
}
