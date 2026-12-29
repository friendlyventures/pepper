import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActionSheetIOS, findNodeHandle, Text, View } from 'react-native';
import type { ChatAttachment } from '../../../mobile/model';
import { onPrepareCallAudio } from '../../../mobile/prepareCallAudio';
import { CallAudio } from '../../shared/useCalls';
import { discardDraft, cancelVoice, pickFile, startVoice, stopVoice } from './attachmentIO';
import { stopVoicePreview, voiceTime } from './AttachmentRow';
import { Button, Glyph, s, useColors } from './ui';

type Operation = 'file' | 'starting' | 'recording' | 'stopping';

export function useAttachmentComposer(active: boolean, focused: boolean, large: boolean,
  attach: (file: ChatAttachment) => void, onError: (message: string) => void) {
  const [phase, setPhase] = useState<Operation>();
  const session = useRef<Operation | undefined>(undefined);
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
    if (session.current !== 'file') void cancelVoice().catch(() => {});
    change();
  }, [change]);
  useLayoutEffect(() => {
    if (active) return () => {
      cancel();
      stopVoicePreview();
    };
  }, [active, cancel]);

  const fail = useCallback((cause: unknown) => {
    if (!session.current) return;
    cancel();
    onError(cause instanceof Error ? cause.message : 'Couldn’t add this attachment.');
  }, [onError, cancel]);

  const finish = useCallback(async () => {
    if (session.current !== 'recording') return;
    const id = generation.current;
    change('stopping');
    try {
      const file = await stopVoice();
      if (id !== generation.current) return;
      change();
      attach(file);
    } catch (cause) { if (id === generation.current) fail(cause); }
  }, [attach, change, fail]);

  useLayoutEffect(() => onPrepareCallAudio(async () => {
    // Invalidate a pending permission request or an open AppKit chooser.
    if (!active || session.current === 'file') return;
    if (session.current === 'recording') await finish();
    else if (session.current !== 'stopping') {
      generation.current++;
      change();
    }
    await cancelVoice();
  }), [active, change, finish]);

  // A native permission sheet can take focus while the recorder is starting.
  // Once recording, losing focus always stops the mic and keeps the draft.
  useEffect(() => {
    if (phase !== 'recording') return;
    if (!focused) { void finish(); return; }
    const timer = setTimeout(finish, 120000);
    return () => clearTimeout(timer);
  }, [phase, focused, finish]);

  async function add(voice: boolean, ticket?: string) {
    if (session.current) return;
    const id = ++generation.current;
    onError('');
    try {
      if (voice) {
        stopVoicePreview();
        change('starting');
        await startVoice();
        if (id === generation.current) change('recording');
      } else {
        change('file');
        const file = await pickFile(large, ticket);
        if (id !== generation.current) return discardDraft(file);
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

  return { phase, anchor, choose, finish, cancel, takeDrop: (ticket: string) => void add(false, ticket) };
}

export function VoiceRecorder({ phase, cancel, finish }: ReturnType<typeof useAttachmentComposer>) {
  const c = useColors();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (phase !== 'recording') return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  return <View style={[s.row, { paddingTop: 6, paddingLeft: 12, paddingRight: 5 }]}>
    <Glyph name="mic.fill" color={c.error} size={15} />
    <Text numberOfLines={1} style={[s.fill, s.note, { color: c.text, fontVariant: ['tabular-nums'] }]}>
      {phase === 'recording' ? 'Recording ' + voiceTime(seconds) : phase === 'starting' ? 'Starting…' : 'Finishing…'}
    </Text>
    <Button label="Discard recording" onPress={cancel} style={{ width: 30, paddingHorizontal: 0 }}>
      <Glyph name="trash" size={14} color={c.muted} />
    </Button>
    <Button label="Stop recording" disabled={phase !== 'recording'} onPress={finish}
      style={{ width: 30, paddingHorizontal: 0 }}>
      <Glyph name="stop.circle.fill" size={20} color={c.error} />
    </Button>
  </View>;
}
