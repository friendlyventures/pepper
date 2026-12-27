import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, NativeModules, Pressable, StyleSheet, Text, View } from 'react-native';
import { deletionImpact } from '../../shared/selectionDelete';
import { checkDiameter, checkGutter, selectionEase, selectionEnterMs, selectionExitMs } from '../../shared/selectionMotion';
import type { AlbumRow } from '../../../mobile/albums';
import { useChat } from '../../../mobile/chatContext';
import { canForward } from '../../../mobile/forwarding';
import { messageSummary } from '../../../mobile/MessagePhoto';
import type { Person } from '../../../mobile/model';
import { useMessageSelection, type MessageSelection } from '../../../mobile/useMessageSelection';
import { Glass } from './Glass';
import { shareSelection } from './shareSelection';
import { Button, Glyph, Note, s, useColors } from './ui';

// One clock per transcript. Newly mounted rows join at the current position,
// and reversing a transition stops it in place without resetting the value.
export function useSelectionMotion(selection: MessageSelection, reduce: boolean) {
  const { active } = selection;
  const [progress] = useState(() => new Animated.Value(active ? 1 : 0));
  const styles = useMemo(() => {
    const between = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
    return {
      progress, resting: between(1, 0),
      check: { opacity: progress, transform: [{ translateX: between(-checkGutter, 0) }] },
      incoming: { transform: [{ translateX: between(0, checkGutter) }] },
      grid: { opacity: progress, transform: [{ scale: between(0.96, 1) }] },
    };
  }, [progress]);
  // Keep the final checkmarks for the exit only. The live selection still
  // owns every action, focus target and accessibility element.
  const [last, setLast] = useState<MessageSelection>();
  const shown = active ? selection : last;
  const mounted = !!shown;
  useLayoutEffect(() => { if (active) setLast(selection); }, [active, selection]);
  useLayoutEffect(() => {
    if (!mounted) return;
    const toValue = active ? 1 : 0;
    if (reduce) {
      progress.setValue(toValue);
      if (!active) setLast(undefined);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue, duration: active ? selectionEnterMs : selectionExitMs,
      easing: selectionEase, useNativeDriver: false, isInteraction: false,
    });
    animation.start(({ finished }) => { if (finished && !active) setLast(undefined); });
    return () => animation.stop();
  }, [active, mounted, progress, reduce]);
  return useMemo(() => shown && { ...styles, shown, active }, [styles, shown, active]);
}

export const Selection = React.createContext<ReturnType<typeof useSelectionMotion>>(undefined);

export function SelectionCheck({ checked, photo = false }: { checked: boolean; photo?: boolean }) {
  const c = useColors();
  return <View pointerEvents="none" accessibilityElementsHidden style={[s.center, {
    width: checkDiameter, height: checkDiameter, borderRadius: checkDiameter / 2, borderWidth: 1.5,
    borderColor: photo ? 'white' : checked ? c.primary : c.muted,
    backgroundColor: checked ? c.primary : photo ? '#00000055' : 'transparent',
  }]}>
    {checked && <Glyph name="checkmark" size={12} color={c.onPrimary} />}
  </View>;
}

// A single hit target covers a normal row. On albums only the gutter
// selects the whole group, leaving each tile independently accessible.
export function RowCheck({ row }: { row: AlbumRow }) {
  const { shown: selection, active, check } = React.useContext(Selection)!;
  const items = row.album?.filter(canForward);
  const checked = items ? items.length > 0 && items.every(selection.has) : selection.has(row);
  const c = useColors();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  if (items ? !items.length : !canForward(row)) return null;
  const disabled = !active || selection.busy;
  return <Pressable pointerEvents={active ? 'auto' : 'none'} accessible={active} accessibilityElementsHidden={!active}
    accessibilityRole="checkbox" focusable={!disabled} enableFocusRing={false}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    accessibilityState={{ checked, disabled }} disabled={disabled}
    accessibilityLabel={items ? `All ${items.length} photos` : messageSummary(row)}
    onPress={() => items ? selection.toggleAlbum(items) : selection.toggle(row)}
    style={[StyleSheet.absoluteFill, { right: items ? undefined : 0, width: items ? checkGutter : undefined,
      justifyContent: 'center', cursor: disabled ? 'auto' : 'pointer' }]}>
    <Animated.View style={[s.center, check, { width: checkGutter }]}>
      <View style={[s.center, {
        width: checkDiameter + 8, height: checkDiameter + 8, borderRadius: checkDiameter / 2 + 4,
        opacity: selection.busy ? 0.45 : 1, borderWidth: 2,
        borderColor: !disabled && focused ? c.primary : 'transparent',
        backgroundColor: !disabled && hover ? c.primary + '20' : 'transparent',
      }]}><SelectionCheck checked={checked} /></View>
    </Animated.View>
  </Pressable>;
}

export function useChatSelection(peer: Person, active: boolean) {
  const chat = useChat();
  const selection = useMessageSelection(chat, peer);
  const [pending, setPending] = useState<'delete' | 'share'>();
  const [error, setError] = useState('');
  const current = useRef<MessageSelection | null>(null);
  const request = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    current.current = active && selection.active ? selection : null;
    return () => { current.current = null; };
  });
  useLayoutEffect(() => { setError(''); }, [selection.messages]);
  useLayoutEffect(() => {
    if (!active || !selection.active) {
      request.current = null;
      setPending(undefined);
    }
  }, [active, selection.active]);

  function cancel() {
    if (pending === 'share') {
      // Invalidate the chunk reader immediately, even if the same photos
      // are shared again before this transfer finishes unwinding.
      request.current = null;
      setPending(undefined);
    } else if (!request.current) selection.cancel();
  }

  async function perform(action: 'delete' | 'share') {
    const { messages, deleteChoices } = selection;
    if (request.current || !messages.length || current.current !== selection || selection.busy) return;
    const token = request.current = Symbol();
    const valid = () => request.current === token && current.current?.messages === messages && !current.current.busy;
    setPending(action);
    setError('');
    try {
      if (action === 'share') {
        await shareSelection(chat, messages, valid);
        return;
      }
      if (!selection.canDelete) return;
      const scope = await NativeModules.MessageMenu.confirmSelection({
        count: messages.length, choices: deleteChoices, explanation: deletionImpact(peer, deleteChoices),
      });
      const latest = current.current;
      if (valid() && latest?.canDelete && latest.deleteChoices.some(choice => choice.scope === scope)) {
        await latest.remove(scope);
      }
    } catch (cause) {
      if (valid()) setError(cause instanceof Error ? cause.message : 'Couldn’t complete this action.');
    } finally {
      if (request.current === token) {
        request.current = null;
        setPending(undefined);
      }
    }
  }

  const locked = useMemo(() => pending ? { ...selection, busy: true } : selection, [pending, selection]);
  return { selection: locked, cancel, sharing: pending === 'share', perform, error: error || selection.error };
}

type Controls = ReturnType<typeof useChatSelection>;

export function SelectionTitle({ controls: { selection, sharing, cancel } }: { controls: Controls }) {
  const c = useColors();
  const button = useRef<View>(null);
  const disabled = selection.busy && !sharing;
  useLayoutEffect(() => { if (!disabled) button.current?.focus(); }, [disabled, sharing]);
  return <>
    <Glass style={{ flexShrink: 1, height: 36, justifyContent: 'center', paddingHorizontal: 14 }}>
      <Text numberOfLines={1} accessibilityLiveRegion="polite" style={[s.name, { color: c.text }]}>
        {sharing ? 'Preparing to share…' : selection.messages.length ? `${selection.messages.length} selected` : 'Select messages'}
      </Text>
    </Glass>
    <View style={s.fill} pointerEvents="none" />
    <Glass toolbarButton>
      <Pressable ref={button} accessibilityRole="button" focusable={!disabled} disabled={disabled}
        accessibilityState={{ disabled }} accessibilityLabel={sharing ? 'Cancel preparing share' : 'Cancel selection'}
        onPress={cancel} style={({ pressed }) => [s.center, {
          height: 36, paddingHorizontal: 14, borderRadius: 18, opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        }]}>
        <Text style={{ color: c.primary, fontWeight: '600', fontSize: 13 }}>Cancel</Text>
      </Pressable>
    </Glass>
  </>;
}

export function SelectionBar({ controls: { selection, perform, sharing, error }, forward }: {
  controls: Controls; forward?: (messages: MessageSelection['messages']) => void;
}) {
  const c = useColors();
  const circle = { width: 36, height: 36, paddingHorizontal: 0, borderRadius: 18 };
  const disabled = selection.busy || !selection.messages.length;
  return <>
    {!!error && <Glass style={{ padding: 8 }}><Note error>{error}</Note></Glass>}
    <View style={[s.row, { alignSelf: 'center', gap: 20 }]}>
      <Glass><Button label="Delete selected messages" disabled={disabled || !selection.canDelete}
        onPress={() => void perform('delete')} style={circle}>
        <Glyph name="trash" color={c.error} size={17} />
      </Button></Glass>
      <Glass><Button label="Share selected messages" disabled={disabled}
        onPress={() => void perform('share')} style={circle}>
        {sharing ? <ActivityIndicator color={c.primary} /> : <Glyph name="square.and.arrow.up" color={c.primary} size={17} />}
      </Button></Glass>
      <Glass><Button label="Forward selected messages" disabled={disabled || !forward || !selection.canForward}
        onPress={() => forward?.(selection.messages)} style={circle}>
        <Glyph name="arrowshape.turn.up.right" color={c.primary} size={17} />
      </Button></Glass>
    </View>
  </>;
}
