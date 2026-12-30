import { requireOptionalNativeModule } from 'expo';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import type { LiveCall } from './calling';

type KeepAwake = {
  activate(tag: string): Promise<unknown>;
  deactivate(tag: string): Promise<unknown>;
};

const display = requireOptionalNativeModule<KeepAwake>('ExpoKeepAwake');
const tag = 'pepper-call';

// A live local capture can continue over the transcript. A hidden remote
// picture alone needs no assertion. The OS owns background PiP and locking.
export function useCallDisplay(call?: LiveCall) {
  const visual = call?.visual;
  const needed = call?.phase === 'active' && !!visual?.ready &&
    (visual.local !== 'off' || ((!call.minimized || !!call.pictureActive) && visual.remote !== 'off'));

  useEffect(() => {
    if (!needed || !display) return;
    let held = false;
    const setAwake = (active: boolean) => {
      if (held === active) return;
      held = active;
      // Expo queues these in order. An Android activity may already be gone.
      void display[active ? 'activate' : 'deactivate'](tag).catch(() => {});
    };
    const subscription = AppState.addEventListener('change', state => setAwake(state === 'active'));
    setAwake(AppState.currentState === 'active');
    return () => {
      subscription.remove();
      setAwake(false);
    };
  }, [needed]);
}
