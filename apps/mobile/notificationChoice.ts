import { ActionSheetIOS, Platform } from 'react-native';
import type { NotificationControl, NotificationMode } from './model';
import { showAlert } from './showAlert';

export const notificationLabels = { preview: 'Previews', generic: 'No previews', off: 'Off' };

export function notificationMode(control?: NotificationControl): NotificationMode {
  return !control?.enabled ? 'off' : control.previews ? 'preview' : 'generic';
}

// Opening the picker never registers a device or grants preview access.
export function chooseNotifications(control: NotificationControl, unavailable = false, notice?: string) {
  if (control.busy) return;
  const mode = notificationMode(control);
  const choices: NotificationMode[] = unavailable ? ['off'] : control.supported ? ['preview', 'generic', 'off'] : ['generic', 'off'];
  const title = 'Notifications';
  const privacy = choices.includes('preview')
    ? 'Previews can show the sender and message on your lock screen.' : undefined;
  const message = [notice, privacy].filter(Boolean).join('\n\n');
  const current = choices.indexOf(mode);
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({
      title, message, options: [...choices.map(choice => notificationLabels[choice]), 'Cancel'],
      cancelButtonIndex: choices.length, disabledButtonIndices: current === -1 ? [] : [current],
    }, index => {
      if (choices[index] && index !== current) control.change(choices[index]);
    });
  } else {
    // Android dialogs fit three buttons, including Cancel.
    showAlert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      ...choices.filter(choice => choice !== mode).reverse().map(choice => ({
        text: notificationLabels[choice], onPress: () => control.change(choice),
      })),
    ]);
  }
}
