import { type NativeModule, requireNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';

type Events = {
  challenge: (event: { value: string }) => void;
  registered: (event: { value: string }) => void;
  opened: (event: { groupTag?: string }) => void;
  messages: () => void;
};

declare class AndroidPush extends NativeModule<Events> {
  configured: boolean;
  takeLaunchGroup?(): string | null;
  takeNotificationOpen?(): { groupTag?: string | null; kind?: string; scope?: string } | null;
  setKey(value: string | null): Promise<void>;
  reconcileInbox(json: string): Promise<void>;
  pendingMessages?(scope: string): Promise<unknown[]>;
  setAvatars(json: string): Promise<void>;
  createChannel(): Promise<void>;
  allowed(): Promise<boolean>;
  badgeAllowed(): Promise<boolean>;
  setBadge(count: number): Promise<void>;
  finishReply(id: string, accepted: boolean): Promise<void>;
  register(): Promise<string>;
  unregister(): Promise<void>;
}

const native = requireNativeModule<AndroidPush>('PepperPush');
export const configured = native.configured;
export const supportsInbox = typeof native.reconcileInbox === 'function' && typeof native.setAvatars === 'function';
export const reconcileInbox = (json: string) => native.reconcileInbox(json);
export const pendingMessages = (scope: string) => native.pendingMessages?.(scope) ?? Promise.resolve([]);
export const onMessages = (wake: () => void) =>
  native.pendingMessages ? native.addListener('messages', wake) : { remove() {} };
export const setAvatars = (json: string) => native.setAvatars(json);
export const setKey = (value: string | null) => native.setKey(value);

export async function permissions(request: boolean) {
  if (request) {
    await native.createChannel();
    if (Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
  }
  const granted = await native.allowed();
  return { granted, badge: granted && await native.badgeAllowed() };
}

export const setBadge = (count: number) => native.setBadge(count);
export const finishReply = (id: string, accepted: boolean) => native.finishReply(id, accepted);
// RemoteInput always runs through the headless task, even with a warm app.
export function onReply(_handler: (reply: { id: string; target: string; text: string }) => Promise<boolean>) {
  return { remove() {} };
}
export const register = () => native.register();
export const unregister = () => native.unregister();
export const onChallenge = (receive: (value: unknown) => void) =>
  native.addListener('challenge', ({ value }) => receive(value));
export const onRotation = (receive: (address: string) => void) =>
  native.addListener('registered', ({ value }) => receive(value));
export function onOpen(open: (groupTag?: unknown) => void) {
  if (native.takeNotificationOpen) {
    function drain() {
      const tap = native.takeNotificationOpen?.();
      if (tap) open(tap.kind === 'request' ? tap : tap.groupTag);
    }
    const listener = native.addListener('opened', drain);
    drain();
    return listener;
  }
  // Older Android runtimes supply the target in the event itself.
  const listener = native.addListener('opened', event => open(event?.groupTag));
  const groupTag = native.takeLaunchGroup?.();
  if (groupTag) open(groupTag);
  return listener;
}
