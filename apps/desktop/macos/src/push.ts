import { useEffect } from 'react';
import { NativeModules } from 'react-native';
import { usePush as useSharedPush } from '../../../mobile/push.native';

export { revokePush } from '../../../mobile/push.native';

// Use the same total as the Dock, even when notification badges are disabled.
export function usePush(...args: Parameters<typeof useSharedPush>) {
  const [device, , , unreadCount] = args;
  useEffect(() => () => NativeModules.MacWindow.setUnreadCount(0), [device]);
  useEffect(() => {
    NativeModules.MacWindow.setUnreadCount(unreadCount ?? 0);
  }, [device, unreadCount]);
  return useSharedPush(...args);
}
