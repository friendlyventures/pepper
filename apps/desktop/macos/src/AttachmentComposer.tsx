import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActionSheetIOS, findNodeHandle, Text, View } from 'react-native';
import type { ChatAttachment } from '../../../mobile/model';
import { onPrepareCallAudio } from '../../../mobile/prepareCallAudio';
import { CallAudio } from '../../shared/useCalls';
import { memoTime, stopVoiceMemo, useVoiceMeter } from '../../../mobile/voiceMemo';
import * as io from './attachmentIO';
import { Waveform } from './VoiceMemo';
import { Button, Glyph, s, useColors } from './ui';

type Operation = 'file' | 'starting' | 'recording' | 'pausing' | 'paused' | 'resuming' | 'stopping';

function capturing(phase?: Operation) {
  return phase === 'recording' || phase === 'paused' || phase === 'pausing' || phase === 'resuming';
}

export function useAttachmentComposer(active: boolean, focused: boolean, large: boolean,
  attach: (file: ChatAttachment) => void, onError: (message: string) => void, botRevision?: string) {
  const [phase, setPhase] = useState<Operation>();
  const session = useRef<Operation | undefined>(undefined);
  const clock = useRef({ elapsed: 0, start: 0 });
  const elapsed = useCallback(() => clock.current.elapsed + (clock.current.start ? Date.now() - clock.current.start : 0), []);
  const generation = useRef(0);
  const anchor = useRef<View>(null);
  const callAudio = React.useContext(CallAudio);
  const change = useCallback((next?: Operation) => {
    session.current = next;
    setPhase(next);
  }, []);
  const cancel = useCallback(() => {
    generation.current++;
    if (!session.current) return;
    if (session.current !== 'file') void io.cancelVoice().catch(() => {});
    change();
  }, [change]);
  useLayoutEffect(() => {
    if (active) return () => {
      cancel();
      void stopVoiceMemo();
    };
  }, [active, cancel, botRevision]);

  const fail = useCallback((cause: unknown) => {
    if (!session.current) return;
    cancel();
    onError(cause instanceof Error ? cause.message : 'Couldn’t add this attachment.');
  }, [onError, cancel]);

  const finish = useCallback(async () => {
    if (!capturing(session.current)) return;
    const id = generation.current;
    change('stopping');
    try {
      const file = await io.stopVoice();
      if (id !== generation.current) return;
      change();
      attach(file);
    } catch (cause) { if (id === generation.current) fail(cause); }
  }, [attach, change, fail]);

  useLayoutEffect(() => onPrepareCallAudio(async () => {
    // Invalidate a pending permission request or an open AppKit chooser.
    if (!active || session.current === 'file') return;
    if (capturing(session.current)) await finish();
    else if (session.current !== 'stopping') {
      generation.current++;
      change();
    }
    await io.cancelVoice();
  }), [active, change, finish]);

  // A native permission sheet can take focus while the recorder is starting.
  // Once recording, losing focus always stops the mic and keeps the draft.
  useEffect(() => {
    if (!capturing(phase)) return;
    if (!focused) { void finish(); return; }
    if (phase !== 'recording') return;
    const timer = setTimeout(finish, Math.max(0, 120000 - elapsed()));
    return () => clearTimeout(timer);
  }, [phase, focused, finish, elapsed]);

  async function togglePause() {
    const current = session.current;
    if (current !== 'recording' && current !== 'paused') return;
    const id = generation.current;
    const pause = current === 'recording';
    const pending = pause ? 'pausing' : 'resuming';
    change(pending);
    try {
      if (pause) await io.pauseRecording();
      else await io.resumeRecording();
      // A call, focus change or discard may have already taken over.
      if (id !== generation.current || session.current !== pending) return;
      clock.current = { elapsed: elapsed(), start: pause ? 0 : Date.now() };
      change(pause ? 'paused' : 'recording');
    } catch {
      // AppKit may have already stopped the mic before the blur event reached
      // JS. Keep the captured audio for review just as we do on normal blur.
      if (id === generation.current && session.current === pending) await finish();
    }
  }

  async function add(voice: boolean, ticket?: string) {
    if (session.current || (botRevision && !voice)) return;
    const id = ++generation.current;
    onError('');
    try {
      if (voice) {
        if (!active || !focused || callAudio) return;
        change('starting');
        await stopVoiceMemo();
        if (id !== generation.current) return;
        await io.startVoice();
        if (id !== generation.current) return;
        clock.current = { elapsed: 0, start: Date.now() };
        change('recording');
      } else {
        change('file');
        const file = await io.pickFile(large, ticket);
        if (id !== generation.current) return io.discardDraft(file);
        change();
        if (file) attach(file);
      }
    } catch (cause) { if (id === generation.current) fail(cause); }
  }

  function choose(photos?: () => void, gif?: () => void) {
    // React Native macOS presents an AppKit menu anchored at the plus.
    const actions = [
      ...(photos ? [{ title: 'Photos or Videos…', run: photos }] : []),
      ...(gif ? [{ title: 'Search GIFs…', run: gif }] : []),
      { title: 'Choose File…', run: () => add(false) },
      ...(!callAudio ? [{ title: 'Record Voice Message', run: () => add(true) }] : []),
    ];
    const id = generation.current;
    ActionSheetIOS.showActionSheetWithOptions({
      options: actions.map(action => action.title), anchor: findNodeHandle(anchor.current) ?? undefined,
    }, index => {
      if (!anchor.current || id !== generation.current) return;
      void actions[index]?.run();
    });
  }

  return { phase, anchor, choose, finish, cancel, elapsed, togglePause,
    canRecord: !callAudio, record: () => void add(true), takeDrop: (ticket: string) => void add(false, ticket) };
}

const recorderButton = { width: 28, paddingHorizontal: 0 };

export function VoiceRecorder({ phase, cancel, finish, elapsed, togglePause }: ReturnType<typeof useAttachmentComposer>) {
  const c = useColors();
  const [ms, setMs] = useState(0);
  const paused = phase === 'paused' || phase === 'resuming';
  const bars = useVoiceMeter(io, capturing(phase), paused);
  useEffect(() => {
    if (!capturing(phase)) return;
    setMs(elapsed());
    if (phase !== 'recording') return;
    const timer = setInterval(() => setMs(elapsed()), 250);
    return () => clearInterval(timer);
  }, [phase, elapsed]);
  return <View style={[s.row, { paddingTop: 6, paddingLeft: 6, paddingRight: 5, gap: 4 }]}>
    <Button label="Discard recording" onPress={cancel} style={recorderButton}>
      <Glyph name="trash" size={14} color={c.muted} />
    </Button>
    {capturing(phase) ? <>
      <View style={{ backgroundColor: paused ? c.muted : c.error, width: 7, height: 7, borderRadius: 4 }} />
      <Text accessibilityLabel={(paused ? 'Recording paused, ' : 'Recording, ') + memoTime(ms)}
        style={[s.note, { color: c.text, fontVariant: ['tabular-nums'] }]}>{memoTime(ms)}</Text>
      <Waveform color={paused ? c.muted : c.error} bars={[...Array(48 - bars.length).fill(0), ...bars]} />
      <Button label={paused ? 'Resume recording' : 'Pause recording'} onPress={togglePause}
        disabled={phase !== 'recording' && phase !== 'paused'} style={recorderButton}>
        <Glyph name={paused ? 'mic.fill' : 'pause.fill'} size={15} color={c.primary} />
      </Button>
      <Button label="Stop recording for review" onPress={finish} style={recorderButton}>
        <Glyph name="stop.circle.fill" size={21} color={c.error} />
      </Button>
    </> : <Text style={[s.fill, s.note, { color: c.text }]}>{phase === 'starting' ? 'Starting…' : 'Finishing…'}</Text>}
  </View>;
}
