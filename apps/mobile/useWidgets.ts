import { router } from 'expo-router';
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { AppState } from 'react-native';

import type { ChatsProps, Device } from './model';
import { widgetDestination, stillVisible } from './widgetDirectory';
import { widgetHash, widgets } from './widgets';

export type WidgetTap = { device: Device; target: string; expires: number };

export function useWidgets(device: Device, book: ChatsProps, tap: WidgetTap | undefined, busy: boolean,
  allowsWidget: () => Promise<boolean>) {
  const handled = useRef<WidgetTap | undefined>(undefined);
  const interrupted = useRef<WidgetTap | undefined>(undefined);
  const blocked = busy || !!book.calls?.current || book.connection === 'revoked';
  // A pin digest may outlive an intervening review or call. Closing the
  // sheet must not make the earlier tap valid again.
  useLayoutEffect(() => {
    if (blocked) interrupted.current = tap;
  }, [tap, blocked]);
  const publish = useEffectEvent(() => { void widgets?.sync(device, book); });
  useEffect(() => { publish(); }, [device, book.contacts, book.pinned, book.connection]);

  // Like notification taps, widget links can arrive before the app is active.
  // Never defer navigation past a pending review or replay a tap on account change.
  const present = useEffectEvent((request: WidgetTap, destination: Awaited<ReturnType<typeof widgetDestination>>) => {
    if (!destination || request !== tap || interrupted.current === request || handled.current !== request || request.device !== device ||
        request.expires < Date.now() || AppState.currentState !== 'active' || blocked ||
        book.account.id !== device.account.id) return;
    if (destination === 'contacts') {
      router.navigate({ pathname: '/contacts', params: { widget: 'contacts' } });
    } else if (typeof destination === 'string') {
      router.navigate({ pathname: '/', params: { widget: destination } });
    } else if (stillVisible(request.target, destination.peer, book)) {
      router.navigate({ pathname: '/conversation', params: destination });
    }
  });
  const open = useEffectEvent(() => {
    if (!tap || tap === handled.current || tap === interrupted.current || AppState.currentState !== 'active') return;
    handled.current = tap;
    if (tap.device !== device || tap.expires < Date.now() || blocked) return;
    void widgetDestination(tap.target, device, book, widgetHash).then(async result => {
      if (await allowsWidget()) present(tap, result);
    }).catch(() => {});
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
