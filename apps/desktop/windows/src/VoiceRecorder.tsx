import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { onPrepareCallAudio } from '../../../mobile/prepareCallAudio';
import { Mic, Square, Trash2 } from 'lucide-react';
import type { ChatAttachment } from '../../../mobile/model';
import { cancelVoice, startVoice, stopVoice } from './attachmentIO';
import { elapsed, stopVoicePreview } from './AttachmentRow';

// Mounted only by the explicit Record action. Never send on timeout or blur.
export function VoiceRecorder({ focused, finish }: {
  focused: boolean; finish: (clip?: ChatAttachment, error?: string) => void;
}) {
  const [seconds, setSeconds] = useState<number>();
  const [stopping, setStopping] = useState(false);
  const active = useRef(false);
  const stoppingNow = useRef(false);
  const fail = (cause: unknown) => {
    if (active.current) finish(undefined, cause instanceof Error && !(cause instanceof DOMException)
      ? cause.message : 'Couldn’t record. Check your microphone access.');
  };

  async function stop() {
    if (stoppingNow.current) return;
    stoppingNow.current = true;
    setStopping(true);
    try {
      const clip = await stopVoice();
      if (active.current) finish(clip);
    } catch (cause) { fail(cause); }
  }
  const timeout = useEffectEvent(stop);
  const discard = useEffectEvent(() => finish());
  useLayoutEffect(() => onPrepareCallAudio(async () => {
    if (stoppingNow.current) return;
    if (seconds !== undefined) return stop();
    // Ignore a late getUserMedia grant and release its stream immediately.
    active.current = false;
    await cancelVoice();
    finish();
  }));
  useEffect(() => {
    active.current = true;
    stopVoicePreview();
    let timer: number | undefined;
    startVoice().then(() => {
      if (!active.current) return;
      const start = performance.now();
      setSeconds(0);
      timer = window.setInterval(() => {
        const duration = Math.floor((performance.now() - start) / 1000);
        setSeconds(Math.min(120, duration));
        if (duration >= 120) void timeout();
      }, 250);
    }, fail);
    return () => {
      active.current = false;
      window.clearInterval(timer);
      void cancelVoice();
    };
  }, []);
  useEffect(() => {
    if (!focused && seconds !== undefined && !stopping) discard();
  }, [focused, seconds, stopping]);

  return <div className="chat-recording">
    <button className="chat-round" aria-label="Discard recording" onClick={() => finish()}><Trash2 size={16}/></button>
    <Mic size={16}/>
    <span>{seconds === undefined ? 'Starting…' : elapsed(seconds) + ' / 2:00'}</span>
    <button autoFocus className="chat-round" aria-label="Stop recording" title="Stop and review"
      disabled={seconds === undefined || stopping} onClick={stop}><Square size={15} fill="currentColor"/></button>
  </div>;
}
