import { NativeEventEmitter, NativeModules } from 'react-native';
import { observeReplies } from '../../../mobile/appleReplies';
import type { NativeReply } from '../../../mobile/notificationReply';

const native = NativeModules.PepperPush;
const events = new NativeEventEmitter(native);

export const configured: boolean = native.configured;
export const pendingMessages = (scope: string): Promise<unknown[]> =>
  native.pendingMessages?.(scope) ?? Promise.resolve([]);
export const onMessages = (wake: () => void) =>
  native.pendingMessages ? events.addListener('pepperPushInbox', wake) : { remove() {} };
export const supportsInbox = typeof native.reconcileInbox === 'function' && typeof native.setAvatars === 'function';
export const reconcileInbox = (json: string): Promise<void> => native.reconcileInbox(json);
export const setAvatars = (json: string): Promise<void> => native.setAvatars(json);
export const permissions = (request: boolean): Promise<{ granted: boolean; badge: boolean }> =>
  native.permissions(request);
export const setKey = (value: string | null): Promise<void> => native.setKey(value);
export const setBadge = (count: number): Promise<void> => native.setBadge(count);
export const register = (): Promise<string> => native.register();
export const unregister = (): Promise<void> => native.unregister();
export const onChallenge = (receive: (value: unknown) => void) =>
  events.addListener('pepperPushChallenge', receive);
export const onRotation = (receive: (token: string) => void) =>
  events.addListener('pepperPushRotation', receive);
export const onOpen = (open: (groupTag?: unknown) => void) => events.addListener('pepperPushOpen', open);

export function onReply(handler: (reply: NativeReply) => Promise<boolean>) {
  if (typeof native.pendingReplies !== 'function' || typeof native.finishReply !== 'function') {
    return { remove() {} };
  }
  return observeReplies(native, wake => events.addListener('pepperPushReply', wake), handler);
}
