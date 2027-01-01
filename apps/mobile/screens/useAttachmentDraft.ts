import { useFocusEffect } from 'expo-router';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { cancelVoice, onRecordingInterrupted, pauseRecording, resumeRecording, startVoice, stopVoice } from '../attachmentIO';
import { discardOriginal, pickOriginal } from '../mobileLargeFiles';
import type { ChatAttachment } from '../model';
import { stopVoiceMemo } from '../voiceMemo';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { CallAudio } from './CallAudio';
import type { OtherAttachment } from './PhotoTray';

type Pending = { kind: OtherAttachment; started?: number; pausedAt?: number; changing?: boolean; stopping?: boolean };
type Draft = Pending | { ready: ChatAttachment };

// Keep a synchronous reservation across permission prompts and native pickers.
// Discarding a pending operation invalidates its result even on the same chat.
export function useAttachmentDraft(writable: boolean, allowLarge: boolean, report: (error: string) => void, botRevision?: string) {
  const claimed = useContext(CallAudio);
  const current = useRef<Draft | undefined>(undefined);
  const finishing = useRef<Promise<ChatAttachment> | undefined>(undefined);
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

  // A change in write access invalidates the previous draft, as does unmount.
  useLayoutEffect(() => () => {
    if (current.current) discard();
  }, [writable, botRevision, discard]);

  const stop = useCallback(async () => {
    const active = current.current;
    if (!active || !('kind' in active) || !active.started || active.stopping) return;
    const pending = { ...active, stopping: true };
    put(pending);
    const result = finishing.current = stopVoice();
    try {
      const ready = await result;
      if (current.current === pending) put({ ready });
    } catch (error) {
      if (current.current !== pending) return;
      discard();
      report(error instanceof Error ? error.message : 'Couldn’t finish the recording.');
    } finally {
      if (finishing.current === result) finishing.current = undefined;
    }
  }, [discard, put, report]);

  useFocusEffect(useCallback(() => {
    const subscription = AppState.addEventListener('change', state => {
      // Native capture stops immediately on lock or background. Claim the
      // stopped bytes for review, without restarting the mic on return.
      if (state !== 'background') return;
      const active = current.current;
      if (!active || !('kind' in active) || active.kind !== 'voice' || active.stopping) return;
      if (active.started) void stop();
      // Android's microphone permission prompt can briefly background the
      // app. The native recorder checks foreground before starting.
      else if (Platform.OS !== 'android') discard();
    });
    return () => {
      subscription.remove();
      const active = current.current;
      if (active && 'kind' in active && active.kind === 'voice' && !active.stopping) discard();
    };
  }, [discard, stop]));
  useLayoutEffect(() => onRecordingInterrupted(stop), [stop]);

  async function toggle() {
    const active = current.current;
    if (!active || !('kind' in active) || !active.started || active.stopping || active.changing) return;
    const transition = { ...active, changing: true };
    put(transition);
    try {
      if (active.pausedAt === undefined) {
        await pauseRecording();
        if (current.current === transition) put({ ...active, pausedAt: Date.now() });
      } else {
        await resumeRecording();
        if (current.current === transition) {
          // Paused time counts toward neither the clock nor the two-minute limit.
          put({ kind: active.kind, started: active.started + Date.now() - active.pausedAt });
        }
      }
    } catch {
      // An interrupted recorder may still have usable audio. Recover it for
      // review rather than continuing to record with an ambiguous mic state.
      if (current.current === transition) await stop();
    }
  }

  // Finish into the unsent draft before handing off the microphone. If
  // permission is still pending, invalidate that request before it can start.
  useLayoutEffect(() => onPrepareCallAudio(async () => {
    const active = current.current;
    if (!active || !('kind' in active) || active.kind !== 'voice') return;
    if (active.started) {
      // stop() reports failures to the composer. Await the original native
      // operation as well so a failure also prevents call acquisition.
      if (!active.stopping) void stop();
      await finishing.current;
    } else {
      put();
      await cancelVoice();
    }
  }), [put, stop]);

  const pending = draft && 'kind' in draft ? draft : undefined;
  useEffect(() => {
    if (!pending?.started || pending.pausedAt !== undefined || pending.stopping) return;
    const timer = setTimeout(stop, Math.max(0, pending.started + 120000 - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, stop]);

  async function attach(kind: OtherAttachment) {
    if (!writable || current.current || (botRevision && kind !== 'voice')) return;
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
        await stopVoiceMemo();
        if (current.current !== task) return;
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
  return { attach, discard, queued: () => put(), stop, toggle, pending, active: !!draft, ready: draft && 'ready' in draft ? draft.ready : undefined };
}
