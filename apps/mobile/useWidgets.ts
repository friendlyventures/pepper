import { router } from 'expo-router';
import { useEffect, useEffectEvent, useRef } from 'react';
import { AppState } from 'react-native';

import type { ChatsProps, Device } from './model';
import { widgetDestination, stillVisible } from './widgetDirectory';
import { widgetHash, widgets } from './widgets';

export type WidgetTap = { device: Device; target: string; expires: number };

export function useWidgets(device: Device, book: ChatsProps, tap: WidgetTap | undefined, busy: boolean) {
  const handled = useRef<WidgetTap | undefined>(undefined);
  const publish = useEffectEvent(() => { void widgets?.sync(device, book); });
  useEffect(() => { publish(); }, [device, book.contacts, book.pinned, book.connection]);

  // Like notification taps, widget links can arrive before the app is active.
  // Never defer navigation past a pending review or replay a tap on account change.
  const present = useEffectEvent((request: WidgetTap, destination: Awaited<ReturnType<typeof widgetDestination>>) => {
    if (!destination || request !== tap || handled.current !== request || request.device !== device ||
        request.expires < Date.now() || AppState.currentState !== 'active' || busy || book.calls?.current ||
        book.account.id !== device.account.id || book.connection === 'revoked') return;
    if (typeof destination === 'string') {
      router.navigate({ pathname: '/', params: { widget: destination } });
    } else if (stillVisible(request.target, destination.peer, book)) {
      router.navigate({ pathname: '/conversation', params: destination });
    }
  });
  const open = useEffectEvent(() => {
    if (!tap || tap === handled.current || AppState.currentState !== 'active') return;
    handled.current = tap;
    if (tap.device !== device || tap.expires < Date.now() || busy || book.calls?.current) return;
    void widgetDestination(tap.target, device, book, widgetHash).then(result => present(tap, result)).catch(() => {});
  });
  useEffect(() => {
    if (!tap) return;
    open();
    const subscription = AppState.addEventListener('change', open);
    return () => {
      subscription.remove();
      handled.current = undefined;
    };
  }, [tap]);
}
