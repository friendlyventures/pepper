import { Alert, type AlertButton, type AlertOptions } from 'react-native';

// Android requires explicit opt-in for outside taps. Dismissal cancels
// the prompt and never selects a button. UIKit keeps its native behavior.
export function showAlert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
  Alert.alert(title, message, buttons, { cancelable: true, ...options });
}
