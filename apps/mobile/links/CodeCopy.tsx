import React, { createContext, useCallback, useEffect, useRef, useState } from 'react';

type CopyRequest = string | {
  subject: 'Photo' | 'Video';
  write: (isCurrent: () => boolean) => Promise<void>;
};
export const CopyCode = createContext<(request: CopyRequest, label?: 'Link') => void>(() => {});

// One non-interactive notice per conversation. Rapid copies restart the
// timeout, and an older async clipboard result cannot replace a newer one.
export function CodeCopy({ write, notice, systemConfirmation = false, children }: {
  write: (text: string) => void | Promise<void>;
  notice: (message: string) => React.ReactNode;
  systemConfirmation?: boolean;
  children: React.ReactNode;
}) {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  useEffect(() => () => {
    generation.current++;
    clearTimeout(timer.current);
  }, []);
  const copy = useCallback(async (request: CopyRequest, label?: 'Link') => {
    const current = ++generation.current;
    const isCurrent = () => current === generation.current;
    const subject = typeof request === 'string' ? label ?? 'Text' : request.subject;
    let result = systemConfirmation ? '' : subject + ' copied to clipboard.';
    clearTimeout(timer.current);
    try {
      if (typeof request === 'string') await write(request);
      else {
        setMessage('');
        timer.current = setTimeout(() => setMessage('Copying ' + subject.toLowerCase() + '…'), 350);
        await request.write(isCurrent);
      }
    } catch {
      result = 'Couldn’t copy ' + subject.toLowerCase() + '.';
    }
    if (!isCurrent()) return;
    clearTimeout(timer.current);
    setMessage(result);
    if (result) timer.current = setTimeout(() => setMessage(''), 1800);
  }, [write, systemConfirmation]);
  return <CopyCode.Provider value={copy}>
    {children}
    {message && notice(message)}
  </CopyCode.Provider>;
}
