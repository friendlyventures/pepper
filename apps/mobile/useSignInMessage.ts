import { useCallback, useEffect, useRef, useState } from 'react';

import type { AdminSignIn } from './adminSignIn';

export function useCopySignInCode(message: AdminSignIn, write: (digits: string) => void | Promise<void>) {
  const [feedback, setFeedback] = useState('');
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    attempt.current++;
    clearTimeout(timer.current);
  }, [message.id]);

  const copy = async () => {
    const current = ++attempt.current;
    clearTimeout(timer.current);
    if (Date.now() >= message.expiresAt) {
      setFeedback('Code expired');
      return;
    }
    setFeedback('');
    let result = 'Copied';
    try {
      await write(message.code);
    } catch {
      result = 'Couldn’t copy';
    }
    if (attempt.current !== current) return;
    setFeedback(result);
    timer.current = setTimeout(() => setFeedback(''), 1800);
  };
  return { copy, feedback, label: 'Copy sign-in code ' + message.code.split('').join(' ') };
}

// An incoming challenge must never steal input focus, or replace an open
// code with a different one without a second, explicit user action.
export function useSignInMessage(request: AdminSignIn | undefined, focused = true) {
  const [opened, setOpened] = useState<string>();
  const [noticed, setNoticed] = useState<string>();
  const [dismissed, setDismissed] = useState<string>();
  // Dismissing a notice on this device doesn't consume the challenge.
  const entryVisible = !!request && request.id !== dismissed;
  const id = focused ? request?.id : undefined;
  const close = useCallback(() => setOpened(undefined), []);
  if (opened && opened !== id) setOpened(undefined);
  useEffect(() => {
    if (!id || !entryVisible) return;
    // While reading a conversation, keep the transient notice out of the
    // transcript layout. The entry in Chats can still be opened later.
    const timer = setTimeout(() => setNoticed(id), 10_000);
    return () => clearTimeout(timer);
  }, [id, entryVisible]);

  const show = () => {
    if (!id || !entryVisible || !request || request.expiresAt <= Date.now()) return;
    setNoticed(id);
    setOpened(id);
  };
  return {
    show, close, entryVisible,
    dismiss: () => setDismissed(request?.id),
    notice: entryVisible && !!id && id !== noticed,
    message: id && id === opened ? request : undefined,
  };
}
