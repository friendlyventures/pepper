import { useSyncExternalStore } from 'react';

export const Platform = { OS: 'windows' };
// The portable mailbox only raises notices. Interactive prompts belong
// in a desktop Dialog so a button callback can never be silently dropped.
export type AlertButton = never;
export type AlertOptions = { cancelable?: boolean };
export const Alert = {
  alert(title: string, message?: string, _buttons?: AlertButton[], options?: AlertOptions) {
    const dialog = document.createElement('dialog');
    dialog.className = 'win-group-dialog';
    dialog.setAttribute('aria-label', title);
    dialog.setAttribute('closedby', options?.cancelable ? 'any' : 'closerequest');
    const form = document.createElement('form');
    form.className = 'win-form';
    form.method = 'dialog';
    const heading = document.createElement('h2');
    heading.textContent = title;
    form.append(heading);
    if (message) {
      const body = document.createElement('p');
      body.textContent = message;
      form.append(body);
    }
    const close = document.createElement('button');
    close.className = 'win-action';
    close.textContent = 'Close';
    form.append(close);
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  },
};

type AppStateStatus = 'active' | 'background';

function state(): AppStateStatus {
  return document.visibilityState === 'visible' && document.hasFocus() ? 'active' : 'background';
}

export const AppState = {
  get currentState() { return state(); },
  addEventListener(_name: 'change', listener: (status: AppStateStatus) => void) {
    let current = state();
    function update() {
      const next = state();
      if (next === current) return;
      current = next;
      listener(next);
    }
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return { remove() {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    } };
  },
};

const dark = window.matchMedia('(prefers-color-scheme: dark)');
function subscribe(listener: () => void) {
  dark.addEventListener('change', listener);
  return () => dark.removeEventListener('change', listener);
}

export const Appearance = {
  setColorScheme(mode: 'light' | 'dark' | 'unspecified') {
    document.documentElement.style.colorScheme = mode === 'unspecified' ? 'light dark' : mode;
  },
};
export function useColorScheme() {
  return useSyncExternalStore(subscribe, () => dark.matches ? 'dark' : 'light');
}
