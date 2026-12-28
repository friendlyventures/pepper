import { type NativeModule, requireNativeModule } from 'expo';
import * as Notifications from 'expo-notifications';
import { observeReplies } from './appleReplies';
import type { NativeReply } from './notificationReply';

export const configured = true;
declare class Preview extends NativeModule<{ replyPending: () => void; inboxChanged: () => void }> {
  pendingMessages?(scope: string): Promise<unknown[]>;
  setKey(value: string | null): Promise<void>;
  reconcileInbox(json: string): Promise<void>;
  setAvatars(json: string): Promise<void>;
  pendingReplies(): Promise<NativeReply[]>;
  finishReply(id: string, accepted: boolean): Promise<void>;
}
const preview = requireNativeModule<Preview>('PepperPreview');
export const pendingMessages = (scope: string): Promise<unknown[]> =>
  preview.pendingMessages?.(scope) ?? Promise.resolve([]);
export const onMessages = (wake: () => void) =>
  preview.pendingMessages ? preview.addListener('inboxChanged', wake) : { remove() {} };
export const onReply = (handler: (reply: NativeReply) => Promise<boolean>) =>
  observeReplies(preview, wake => preview.addListener('replyPending', wake), handler);
export const supportsInbox = typeof preview.reconcileInbox === 'function' && typeof preview.setAvatars === 'function';
export const reconcileInbox = (json: string) => preview.reconcileInbox(json);
export const setAvatars = (json: string) => preview.setAvatars(json);
export const setKey = (value: string | null) => preview.setKey(value);

// Foreground messages come from authenticated sync. Never present the
// enrollment challenge or interpret a notification as a receipt.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false,
  }),
});

export async function permissions(request: boolean) {
  const result = request ? await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowSound: true, allowBadge: true },
  }) : await Notifications.getPermissionsAsync();
  return { granted: result.granted, badge: result.granted && !!result.ios?.allowsBadge };
}

export async function setBadge(count: number) {
  await Notifications.setBadgeCountAsync(count);
}

export async function register() {
  return (await Notifications.getDevicePushTokenAsync()).data;
}

export async function unregister() {
  await Promise.allSettled([
    Notifications.unregisterForNotificationsAsync(),
    Notifications.dismissAllNotificationsAsync(),
  ]);
}

export function onChallenge(receive: (value: unknown) => void) {
  return Notifications.addNotificationReceivedListener(({ request }) => receive(request.content.data?.challenge));
}

export function onRotation(receive: (address: string) => void) {
  return Notifications.addPushTokenListener(({ data }) => {
    if (typeof data === 'string') receive(data);
  });
}

export function onOpen(open: (target?: unknown) => void) {
  let handled: string | undefined;
  function receive(response: Notifications.NotificationResponse) {
    const { request } = response.notification;
    const data = request.content.data;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER ||
        (data?.kind !== 'message' && data?.kind !== 'request') || handled === request.identifier) return;
    handled = request.identifier;
    Notifications.clearLastNotificationResponse();
    // Alerts delivered before the extension included direct chats in body
    // already carry the same opaque destination in the native Reply metadata.
    const { trigger } = request;
    const payload = trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload : undefined;
    if (data.kind === 'request') {
      const inbox = payload?.inbox;
      if (inbox && typeof inbox === 'object' && 'scope' in inbox) open({ kind: 'request', scope: inbox.scope });
      return;
    }
    const reply = request.content.categoryIdentifier === 'pepper.message.reply' ? payload?.reply : undefined;
    open(data.groupTag ?? (reply && typeof reply === 'object' && 'target' in reply ? reply.target : undefined));
  }
  const listener = Notifications.addNotificationResponseReceivedListener(receive);
  const launch = Notifications.getLastNotificationResponse();
  if (launch) receive(launch);
  return listener;
}
