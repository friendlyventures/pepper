import { requireOptionalNativeModule } from 'expo';

type ReconnectEvents = {
  hasReconnectEvents?: boolean;
  hasNetworkCost?: boolean;
  addListener(event: 'onNetworkCost', listener: (cost: { unmetered: boolean }) => void): { remove(): void };
  addListener(event: 'onReconnect', listener: () => void): { remove(): void };
};

// Older binaries still retry on a timer and foreground. A path change is
// only a prompt to try sooner, never evidence that the node is reachable.
export function subscribeReconnect(reconnect: () => void, onCost?: (unmetered: boolean) => void): () => void {
  const native = requireOptionalNativeModule<ReconnectEvents>('PepperIroh');
  if (!native?.hasReconnectEvents) return () => {};
  // Direct and relay describe the route to the node, not the cost of the link.
  onCost?.(false);
  const cost = native.hasNetworkCost && onCost
    ? native.addListener('onNetworkCost', event => onCost(event.unmetered)) : undefined;
  const listener = native.addListener('onReconnect', reconnect);
  return () => {
    listener.remove();
    cost?.remove();
  };
}
