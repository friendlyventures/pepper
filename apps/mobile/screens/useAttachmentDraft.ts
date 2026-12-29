import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { cancelVoice, startVoice, stopVoice } from '../attachmentIO';
import { discardOriginal, pickOriginal } from '../mobileLargeFiles';
import type { ChatAttachment } from '../model';
import { clearPlayback } from './AttachmentRow';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { CallAudio } from './CallAudio';
import type { OtherAttachment } from './PhotoTray';

type Pending = { kind: OtherAttachment; started?: number; stopping?: boolean };
type Draft = Pending | { ready: ChatAttachment };

// Keep a synchronous reservation across permission prompts and native pickers.
// Discarding a pending operation invalidates its result even on the same chat.
export function useAttachmentDraft(writable: boolean, allowLarge: boolean, report: (error: string) => void) {
  const claimed = useContext(CallAudio);
  const current = useRef<Draft | undefined>(undefined);
  const finishing = useRef<Promise<ChatAttachment> | undefined>(undefined);
  const handedOff = useRef<Draft | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>();
  const put = useCallback((value?: Draft) => {
    current.current = value;
    setDraft(value);
  }, []);

  const discard = useCallback(() => {
    const previous = current.current;
    put();
    if (previous && 'ready' in previous) discardOriginal(previous.ready);
    if (previous && 'kind' in previous && previous.kind === 'voice') void cancelVoice().catch(() => {});
  }, [put]);

  useFocusEffect(useCallback(() => {
    const cancelRecording = () => {
      const active = current.current;
      if (active && 'kind' in active && active.kind === 'voice') discard();
    };
    const subscription = AppState.addEventListener('change', state => {
      // A system permission prompt briefly makes iOS inactive, and the
      // Android document picker can put our activity in the background.
      if (state !== 'background') return;
      const active = current.current;
      // Android also backgrounds briefly while asking for microphone
      // permission. The native recorder checks foreground before starting.
      if (Platform.OS === 'android' && active && 'kind' in active && !active.started) return;
      // A call has already stopped this recorder. Let the in-flight
      // conversion finish into its own draft even if the screen locks.
      if (active && active === handedOff.current) return;
      cancelRecording();
    });
    return () => {
      subscription.remove();
      cancelRecording();
    };
  }, [discard]));
  // A change in write access invalidates the previous draft, as does unmount.
  useEffect(() => () => {
    if (current.current) discard();
  }, [writable, discard]);

  const stop = useCallback(async () => {
    const active = current.current;
    if (!active || !('kind' in active) || !active.started || active.stopping) return;
    const pending = { ...active, stopping: true };
    put(pending);
    try {
      finishing.current = stopVoice();
      const ready = await finishing.current;
      if (current.current === pending) put({ ready });
    } catch (error) {
      if (current.current !== pending) return;
      discard();
      report(error instanceof Error ? error.message : 'Couldn’t finish the recording.');
    } finally { finishing.current = undefined; }
  }, [discard, put, report]);

  // Finish into the unsent draft before handing off the microphone. If
  // permission is still pending, invalidate that request before it can start.
  useLayoutEffect(() => onPrepareCallAudio(async () => {
    const active = current.current;
    if (!active || !('kind' in active) || active.kind !== 'voice') return;
    if (active.started) {
      // stop() reports failures to the composer. Await the original native
      // operation as well so a failure also prevents call acquisition.
      if (!active.stopping) void stop();
      const handoff = handedOff.current = current.current;
      try { await finishing.current; }
      finally { if (handedOff.current === handoff) handedOff.current = undefined; }
    } else {
      put();
      await cancelVoice();
    }
  }), [put, stop]);

  const pending = draft && 'kind' in draft ? draft : undefined;
  useEffect(() => {
    if (!pending?.started || pending.stopping) return;
    const timer = setTimeout(stop, Math.max(0, pending.started + 120000 - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, stop]);

  async function attach(kind: OtherAttachment) {
    if (!writable || current.current) return;
    if (kind === 'voice' && claimed) return report('Finish your call before recording a voice message.');
    report('');
    const task = { kind };
    put(task);
    try {
      if (kind === 'file') {
        const ready = await pickOriginal(allowLarge);
        if (current.current === task) put(ready ? { ready } : undefined);
        else if (ready) discardOriginal(ready);
      } else {
        clearPlayback();
        await startVoice();
        if (current.current === task) put({ kind, started: Date.now() });
      }
    } catch (error) {
      if (current.current !== task) return;
      discard();
      report(error instanceof Error ? error.message : 'Couldn’t add this attachment.');
    }
  }

  // Once enqueued the outbox owns the staged copy, even while offline.
  return { attach, discard, queued: () => put(), stop, pending, active: !!draft, ready: draft && 'ready' in draft ? draft.ready : undefined };
}
