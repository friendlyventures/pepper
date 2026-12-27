import { randomUUID } from 'expo-crypto';
import { createContext, type PropsWithChildren, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { startLocation, stopLocation, subscribeLocation } from './locationNative';
import { type ActiveLocation, createLocationSession } from './locationSession';
import { locationSubmission } from './mailbox';
import { showAlert } from './showAlert';
import type { useMailbox } from './useMailbox';

type Book = ReturnType<typeof useMailbox>;
type LocationSharing = Pick<ReturnType<typeof createLocationSession>, 'start' | 'sendLocation' | 'stop'> & {
  active?: ActiveLocation;
};

const LocationContext = createContext<LocationSharing>({
  start: async () => { throw new Error('Pair your device to share a location.'); },
  sendLocation: () => { throw new Error('Pair your device to share a location.'); },
  stop: () => {},
});

export function useLocationSharing() {
  return useContext(LocationContext);
}

export function LocationProvider({ book, children }: PropsWithChildren<{ book: Book }>) {
  const latest = useRef(book);
  const [active, display] = useState<ActiveLocation>();
  const session = useRef<ReturnType<typeof createLocationSession> | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = book;
    session.current?.advance();
  }, [book]);

  const beforeClose = book.location.beforeClose;
  useLayoutEffect(() => {
    const controller = createLocationSession({
      book: () => latest.current,
      identify: randomUUID, begin: startLocation, end: stopLocation,
      lookup: locationSubmission,
      initial: (peer, body, deadline) => latest.current.location.initial(peer, body, deadline),
      cancel: draft => latest.current.location.cancel(draft),
      edit: (message, body) => latest.current.location.edit(message, body),
      display,
      warn: message => showAlert('Live location', message),
    });
    session.current = controller;
    const detach = beforeClose(controller.dispose);
    const remove = subscribeLocation(controller.onFix, controller.onStop);
    return () => {
      session.current = undefined;
      detach();
      remove();
      controller.dispose();
    };
  }, [beforeClose]);

  // Keep a background OTA reload from tearing down an initiated share.
  const sharing = !!active;
  const { setBusy } = book;
  useLayoutEffect(() => {
    if (sharing) {
      setBusy(true);
      return () => setBusy(false);
    }
  }, [sharing, setBusy]);

  const value = useMemo<LocationSharing>(() => {
    function get() {
      if (!session.current) throw new Error('The session ended.');
      return session.current;
    }
    return {
      active, start: (peer, fix, minutes) => get().start(peer, fix, minutes),
      sendLocation: (peer, fix) => get().sendLocation(peer, fix),
      stop: () => session.current?.stop(),
    };
  }, [active]);
  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}
