import { useSyncExternalStore } from 'react';

export const Platform = { OS: 'windows' };
export type AlertButton = { text: string; style?: 'cancel' | 'default'; onPress?: () => void };
export type AlertOptions = { cancelable?: boolean };
export const Alert = {
  alert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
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
    const actions = buttons?.length ? buttons : [{ text: 'Close' }];
    for (const [index, action] of actions.entries()) {
      const button = document.createElement('button');
      button.className = 'win-action';
      button.textContent = action.text;
      button.value = String(index);
      form.append(button);
    }
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      // Escape and outside clicks have no submitter. Never infer a retry.
      if (dialog.returnValue !== '') actions[Number(dialog.returnValue)]?.onPress?.();
    }, { once: true });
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
