import { useLayoutEffect, useRef, useState } from 'react';
import type { IntentBlock, ShareText } from './botLayout';

// Intent text is always literal, never interpolated from private drafts.
// The review is local. A changed payload, disabled control or dismissed
// view invalidates the corresponding permission even during a handoff.
export function useBotIntent(block: IntentBlock, disabled: boolean, share: ShareText, copy: ShareText) {
  const [phase, setPhase] = useState<'idle' | 'review' | 'pending' | 'copied' | 'failed'>('idle');
  const token = useRef<object | undefined>(undefined);
  const approval = useRef(false);
  useLayoutEffect(() => {
    return () => { approval.current = false; token.current = undefined; };
  }, [block.kind, block.label, block.text, disabled]);
  const verb = block.kind === 'copy' ? 'Copy' : 'Share';
  return {
    verb,
    status: phase === 'failed' ? verb + ' unavailable' : phase === 'copied' ? 'Copied' : undefined,
    reviewing: phase === 'review',
    busy: phase === 'pending',
    review() {
      if (!disabled && !token.current) {
        approval.current = true;
        setPhase('review');
      }
    },
    cancel() { approval.current = false; setPhase('idle'); },
    async confirm() {
      if (disabled || phase !== 'review' || token.current || !approval.current) return;
      approval.current = false;
      const request = {};
      token.current = request;
      const active = () => token.current === request;
      setPhase('pending');
      try {
        await (block.kind === 'copy' ? copy : share)(block.text, active);
        if (active()) setPhase(block.kind === 'copy' ? 'copied' : 'idle');
      } catch {
        if (active()) setPhase('failed');
      } finally {
        if (active()) token.current = undefined;
      }
    },
  };
}
