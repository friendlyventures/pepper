import type { NotificationMode } from '../../../mobile/model';

const key = 'pepper.windows.notifications';
type Choice = NotificationMode | 'later';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function notificationPolicy(selected: Choice | undefined): { mode: NotificationMode; offer: boolean } {
  return { mode: selected === 'preview' || selected === 'generic' ? selected : 'off', offer: selected === undefined };
}

// Only the account already signed in on this PC can inherit an explicit
// installation-wide choice. Never assign it to the next person who signs in.
export function restoreNotificationChoice(account?: string, store: Store = localStorage) {
  const value = store.getItem(key);
  if (value === null) return;
  store.removeItem(key);
  if (account && store.getItem(key + '.' + account) === null &&
      (value === 'preview' || value === 'generic' || value === 'off')) {
    // Running out of space must not block sign-in or enable alerts.
    try { store.setItem(key + '.' + account, value); } catch { /* Offer setup again. */ }
  }
}

export function notificationChoice(account: string, store: Store = localStorage) {
  const name = key + '.' + account;
  function read(): Choice | undefined {
    const value = store.getItem(name);
    return value === 'preview' || value === 'generic' || value === 'off' || value === 'later' ? value : undefined;
  }
  function save(choice: Choice) {
    try { store.setItem(name, choice); }
    catch { store.removeItem(name); } // Never leave Previews on after a failed opt-out.
  }
  return { read, save };
}
