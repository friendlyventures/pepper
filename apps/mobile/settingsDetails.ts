import type { NotificationControl, NotificationMode } from './model';

export const pinLayoutLabels = ['Circles', 'Rows'] as const;
export const sampleMessages = [
  { text: 'Coffee tomorrow?', time: '9:41' },
  { text: 'See you at 10!', time: '9:42' },
] as const;

export const incomingDetails = 'Contacts can call you while your phone is locked. Pepper needs microphone access. Only answering turns on your mic and shares your IP address with the caller.';

export const notificationLabels = { preview: 'Previews', generic: 'No previews', off: 'Off' };
export const notificationDetails = {
  preview: 'The sender and message can appear on your lock screen.',
  generic: 'Get an alert without the sender’s name or message.',
  off: 'Stop notifications on this device.',
};

export function notificationMode(control?: NotificationControl): NotificationMode {
  return !control?.enabled ? 'off' : control.previews ? 'preview' : 'generic';
}

// An unavailable device can still turn notifications off. A device without
// preview support can still subscribe to generic notifications.
export function notificationChoices(control: NotificationControl, unavailable: boolean): NotificationMode[] {
  return unavailable ? ['off'] : control.supported ? ['preview', 'generic', 'off'] : ['generic', 'off'];
}
