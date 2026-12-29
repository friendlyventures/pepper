import { ActionSheetIOS, Platform } from 'react-native';
import type { NotificationControl } from './model';
import { showAlert } from './showAlert';
import { incomingDetails, notificationChoices, notificationLabels, notificationMode } from './settingsDetails';

export { notificationLabels, notificationMode };

// Opening the picker never registers a device or grants preview access.
export function chooseNotifications(control: NotificationControl, unavailable = false, notice?: string) {
  if (control.busy) return;
  const mode = notificationMode(control);
  const choices = notificationChoices(control, unavailable);
  const title = 'Notifications';
  const privacy = choices.includes('preview')
    ? 'Previews can show the sender and message on your lock screen.' : undefined;
  const includeCalls = !control.enabled && !!control.incomingCalls?.wanted;
  const message = [notice, privacy, includeCalls && incomingDetails].filter(Boolean).join('\n\n');
  const current = choices.indexOf(mode);
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({
      title, message, options: [...choices.map(choice => notificationLabels[choice]), 'Cancel'],
      cancelButtonIndex: choices.length, disabledButtonIndices: current === -1 ? [] : [current],
    }, index => {
      if (choices[index] && index !== current) control.change(choices[index], includeCalls);
    });
  } else {
    // Android dialogs fit three buttons, including Cancel.
    showAlert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      ...choices.filter(choice => choice !== mode).reverse().map(choice => ({
        text: notificationLabels[choice], onPress: () => control.change(choice, includeCalls),
      })),
    ]);
  }
}
