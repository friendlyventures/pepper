import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { CircleStop, Mic, Pause, Trash2 } from 'lucide-react';
import type { ChatAttachment } from '../../../mobile/model';
import { onPrepareCallAudio } from '../../../mobile/prepareCallAudio';
import { memoTime, stopVoiceMemo, useVoiceMeter } from '../../../mobile/voiceMemo';
import * as io from './attachmentIO';
import { Waveform } from './VoiceMemo';

// Mounted only by an explicit Record action. Stop at blur or interruption
// and keep the draft for review. Never resume the microphone automatically.
export function VoiceRecorder({ focused, finish }: {
  focused: boolean; finish: (clip?: ChatAttachment, error?: string) => void;
}) {
  const [ms, setTime] = useState<number>();
  const [paused, setPaused] = useState(false);
  const [stopping, setStopping] = useState(false);
  const bars = useVoiceMeter(io, ms !== undefined && !stopping, paused);
  const live = useRef(false);
  const started = useRef(false);
  const stoppingNow = useRef(false);
  const complete = useEffectEvent((clip?: ChatAttachment, reason?: unknown) => {
    if (!live.current) return;
    finish(clip, !reason ? undefined : reason instanceof Error && !(reason instanceof DOMException)
      ? reason.message : 'Couldn’t record. Check your microphone access.');
  });

  async function stop() {
    if (stoppingNow.current) return;
    stoppingNow.current = true;
    setStopping(true);
    if (!started.current) {
      await io.cancelVoice();
      complete();
      return;
    }
    try { complete(await io.stopVoice()); }
    catch (error) { complete(undefined, error); }
  }
  const interrupt = useEffectEvent(stop);
  useLayoutEffect(() => {
    live.current = true;
    let canceled = false;
    let timer: number | undefined;
    void stopVoiceMemo().then(async () => {
      if (canceled || stoppingNow.current) return;
      await io.startVoice();
      if (canceled || stoppingNow.current) return;
      started.current = true;
      setTime(0);
      timer = window.setInterval(() => {
        if (stoppingNow.current) return;
        const elapsed = io.recordingTime();
        if (elapsed === undefined) void interrupt();
        else setTime(elapsed);
      }, 100);
    }).catch(error => {
      if (!canceled && !stoppingNow.current) complete(undefined, error);
    });
    const release = onPrepareCallAudio(interrupt);
    return () => {
      release();
      canceled = true;
      live.current = false;
      window.clearInterval(timer);
      void io.cancelVoice();
    };
  }, []);
  useLayoutEffect(() => { if (!focused) void interrupt(); }, [focused]);

  async function togglePause() {
    try {
      if (paused) await io.resumeRecording();
      else await io.pauseRecording();
      if (live.current && !stoppingNow.current) setPaused(!paused);
    } catch {
      // A failed pause or resume must never leave a hot microphone.
      await stop();
    }
  }
  const pauseLabel = paused ? 'Resume recording' : 'Pause recording';
  const PauseIcon = paused ? Mic : Pause;
  const busy = ms === undefined || stopping;
  return <div className="chat-recording" dir="ltr" data-paused={paused || undefined}
    onClick={event => event.stopPropagation()}>
    <button type="button" className="chat-round" aria-label="Discard recording" title="Discard recording"
      onClick={() => finish()}><Trash2 size={16}/></button>
    <span role="timer" title="Two-minute limit" aria-label={ms === undefined ? 'Starting' :
      (paused ? 'Recording paused, ' : 'Recording, ') + memoTime(ms)}>
      {ms === undefined ? 'Starting…' : memoTime(ms)}
    </span>
    <Waveform bars={bars}/>
    <button type="button" className="chat-round" aria-label={pauseLabel} title={pauseLabel} disabled={busy}
      onClick={togglePause}><PauseIcon size={15} fill="currentColor"/></button>
    <button type="button" className="chat-round" aria-label="Stop and review recording" title="Stop and review"
      disabled={busy} onClick={stop}><CircleStop size={21}/></button>
  </div>;
}
