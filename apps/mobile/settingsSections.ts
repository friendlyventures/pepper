// Keep the same destinations and order wherever a platform supports them.
export const settingsTitles = {
  chats: 'Chats',
  appearance: 'Appearance',
  notifications: 'Notifications',
  media: 'Data and media',
  account: 'Account and privacy',
  node: 'Pepper Node',
} as const;

export type SettingsSection = keyof typeof settingsTitles;

export function isSettingsSection(value: unknown): value is SettingsSection {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(settingsTitles, value);
}
