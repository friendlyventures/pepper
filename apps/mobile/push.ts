import type { ChatsProps, Device, NotificationControl } from './model';
import type { AddressBook, PushSnapshot } from './pushInbox';
import type { ReplyHandler } from './notificationReply';

// Other platforms stay independent of APNs, permissions, and provider SDKs.
export function usePush(_device: Device, _setBusy: ChatsProps['setBusy'], _previews: boolean, _unreadCount?: number,
  _snapshot?: PushSnapshot, _book?: AddressBook, _unreadByPeer?: Record<string, number>, _reply?: ReplyHandler,
  _wake?: () => void, _canRing?: boolean, _inCall?: boolean): NotificationControl | undefined {
  return undefined;
}

export function revokePush() {}
