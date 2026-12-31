import { DeviceEventEmitter } from 'react-native';

// Notification taps raise the Mac window via AppDelegate, even on cold launch.
// There is no mobile navigation stack to pop in the desktop split view.
export const router = {
  canDismiss: () => false,
  dismissAll: () => {},
  navigate: (route:
    | { pathname: '/conversation'; params: { peer: string; notificationVisit?: string; botView?: string } }
    | { pathname: '/requests'; params: { requestVisit: string } }
  ) => {
    if (route.pathname === '/requests') DeviceEventEmitter.emit('PepperCommand', 'requests');
    else DeviceEventEmitter.emit('PepperOpenConversation', route.params.peer, route.params.botView);
  },
};
