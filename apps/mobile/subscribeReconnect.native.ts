import { requireOptionalNativeModule } from 'expo';

type ReconnectEvents = {
  hasReconnectEvents?: boolean;
  addListener(event: 'onReconnect', listener: () => void): { remove(): void };
};

// Older binaries still retry on a timer and foreground. A path change is
// only a prompt to try sooner, never evidence that the node is reachable.
export function subscribeReconnect(reconnect: () => void): () => void {
  const native = requireOptionalNativeModule<ReconnectEvents>('PepperIroh');
  if (!native?.hasReconnectEvents) return () => {};
  const listener = native.addListener('onReconnect', reconnect);
  return () => listener.remove();
}
