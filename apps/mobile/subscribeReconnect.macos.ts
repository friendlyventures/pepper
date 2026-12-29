import { DeviceEventEmitter, NativeModules } from 'react-native';

export function subscribeReconnect(reconnect: () => void, _onCost?: (unmetered: boolean) => void) {
  const subscription = DeviceEventEmitter.addListener('PepperPathAvailable', reconnect);
  NativeModules.MacWindow.observeNetwork(true);
  return () => {
    subscription.remove();
    NativeModules.MacWindow.observeNetwork(false);
  };
}
