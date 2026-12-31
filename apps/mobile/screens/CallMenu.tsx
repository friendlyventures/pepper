import { useFocusEffect } from 'expo-router';
import { createContext, type Dispatch, type ReactNode, type SetStateAction, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { OverKeyboardView } from 'react-native-keyboard-controller';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import { chooseCall, type CallKind, isCallContact } from '../calling';
import { useChat } from '../chatContext';
import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { AttachedSheet, usePhoneSheet, useSheetMotion } from './AttachedSheet';
import { CallRoster } from './CallRoster';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { mediaControl, themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

type Dismiss = () => void;
type Cover = { id: string; dismiss: Dismiss };
const SetCovers = createContext<Dispatch<SetStateAction<Cover[]>> | null>(null);
const TopCover = createContext<string | undefined>(undefined);
export const CallCover = createContext<Dismiss | undefined>(undefined);

// Hardware keyboard edits still reach a focused input under a native overlay.
// Share its dismiss action so Escape, typing and reads respect the front layer.
export function CallCoverProvider({ children }: { children: ReactNode }) {
  // Cancelling first-use consent must restore the layer underneath it,
  // including Escape and the draft guard on the still-ringing call.
  const [covers, setCovers] = useState<Cover[]>([]);
  const top = covers.at(-1);
  return <SetCovers.Provider value={setCovers}>
    <TopCover.Provider value={top?.id}>
      <CallCover.Provider value={top?.dismiss}>{children}</CallCover.Provider>
    </TopCover.Provider>
  </SetCovers.Provider>;
}

// The inline drawer also guards the focused composer and read receipts.
export function useCover(close: Dismiss, active = true) {
  const setCovers = useContext(SetCovers);
  const top = useContext(TopCover);
  const id = useId();
  const latest = useRef(close);
  const covered = !!top && top !== id;
  useLayoutEffect(() => { latest.current = close; }, [close]);
  useLayoutEffect(() => {
    if (!active) return;
    const dismiss = () => latest.current();
    setCovers?.(layers => [...layers, { id, dismiss }]);
    return () => {
      setCovers?.(layers => layers.filter(layer => layer.id !== id));
    };
  }, [setCovers, id, active]);
  return covered;
}

// Android needs its own dialog touch dispatcher, including for a second
// layer over a call. On iOS keep the composer's native responder and insets.
export function CallLayer({ close, children, full, sheet, onPresented }: {
  close: () => void; children: ReactNode; full?: boolean; sheet?: boolean; onPresented?: () => void;
}) {
  const covered = useCover(close);
  // Let the activity commit light icons before Android's dialog takes its
  // initial snapshot. ChatStack also keeps the open dialog in sync.
  const [ready, setReady] = useState(Platform.OS !== 'android' || !full);
  useEffect(() => {
    if (ready) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  // Layout can arrive before Android's dialog is actually shown. Wait
  // for both and a foreground frame with this layer on top.
  const [shown, setShown] = useState(Platform.OS !== 'android');
  const [laidOut, setLaidOut] = useState(false);
  const visible = ready && shown && laidOut && !covered && !!onPresented;
  const report = useEffectEvent(() => {
    if (visible && AppState.currentState === 'active') onPresented?.();
  });
  useEffect(() => {
    if (!visible) return;
    let frame: number | undefined;
    function schedule() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = AppState.currentState === 'active' ? requestAnimationFrame(report) : undefined;
    }
    const subscription = AppState.addEventListener('change', schedule);
    schedule();
    return () => {
      subscription.remove();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [visible]);
  if (!ready) return null;
  const content = <GestureHandlerRootView style={{ flex: 1 }} accessibilityViewIsModal={!covered}
      onLayout={full ? event => {
        const { width, height } = event.nativeEvent.layout;
        setLaidOut(width > 0 && height > 0);
      } : undefined}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} onAccessibilityEscape={close}>
      {!full && !sheet && <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={shade} onPress={close} />}
      {children}
    </GestureHandlerRootView>;
  if (Platform.OS === 'android') {
    return <Modal transparent statusBarTranslucent navigationBarTranslucent hardwareAccelerated
      onRequestClose={close} onShow={full ? () => setShown(true) : undefined}>
      {content}
    </Modal>;
  }
  return <OverKeyboardView visible>{content}</OverKeyboardView>;
}

const shade = { ...StyleSheet.absoluteFill, backgroundColor: mediaControl.fill };

const actions = [
  { kind: 'voice', icon: 'phone', title: 'Voice call', compact: 'Voice' },
  { kind: 'video', icon: 'video', title: 'Video call', compact: 'Video' },
] as const;

export function ProfileCalls({ person, openChat }: { person: Person; openChat: () => void }) {
  const chat = useChat();
  const { s, color, base } = useStyles();
  if (!isCallContact(chat, person)) return null;
  return <View style={s.actions}>
    {actions.map(({ kind, icon, title, compact }) =>
      <Pressable key={kind} testID={'profile-' + kind} accessibilityRole="button" accessibilityLabel={title}
        onPress={() => {
          openChat();
          const reason = chooseCall(chat, person, kind);
          if (reason) showAlert('Call unavailable', reason);
        }} style={({ pressed }) => [s.action, pressed && base.pressed]}>
        <SymbolView name={icon} size={22} tintColor={color.primary} />
        <Text style={s.caption}>{compact}</Text>
      </Pressable>)}
  </View>;
}

export function useCallChooser(person?: Person, split?: boolean, openChat?: () => void) {
  const chat = useChat();
  const [target, setTarget] = useState<string>();
  useFocusEffect(useCallback(() => () => setTarget(undefined), []));
  const visible = person && (person.group ? !person.deleted && person.group.members.length === 3 : isCallContact(chat, person));
  const open = target && visible && target === person.id && !chat.calls?.current;
  if (target && !open) setTarget(undefined);
  if (!visible) return;
  return {
    show: () => {
      if (chat.calls?.current) showAlert('Call unavailable', 'Finish your current call before starting another.');
      else setTarget(person.id);
    },
    menu: open && <CallChooser person={person} split={split} close={() => setTarget(undefined)} openChat={openChat} />,
  };
}

type ChoiceProps = { person: Person; close: Dismiss; openChat?: () => void };

export function CallChooser({ split, ...choice }: ChoiceProps & { split?: boolean }) {
  const { close } = choice;
  const { s } = useStyles();
  const { paddingTop, bottom, fold, paddingLeft, paddingRight } = useScreen();
  const phone = usePhoneSheet() && !split;
  const motion = useSheetMotion(phone, close);
  if (phone) return <CallLayer close={motion.dismiss} sheet>
    <CallSheet {...choice} motion={motion} />
  </CallLayer>;
  return <CallLayer close={close}>
    <View pointerEvents="box-none" style={[s.frame, split && s.wide, {
      paddingLeft: paddingLeft + (fold ? fold.start + fold.gap : 0) + 12, paddingRight: paddingRight + 12,
      paddingTop: paddingTop + (split ? 68 : 12), paddingBottom: Math.max(16, bottom),
    }]}>
      <CallOptions {...choice} compact={split} />
    </View>
  </CallLayer>;
}

export function CallSheet({ motion, ...choice }: ChoiceProps & { motion: ReturnType<typeof useSheetMotion> }) {
  return <AttachedSheet motion={motion}>
    <CallOptions {...choice} motion={motion} />
  </AttachedSheet>;
}

export function CallOptions({ person, close, openChat, compact, motion }: ChoiceProps & {
  compact?: boolean; motion?: ReturnType<typeof useSheetMotion>;
}) {
  const chat = useChat();
  const { s, base, color } = useStyles();
  const reduced = useReducedMotion();
  function choose(kind: CallKind) {
    if (motion?.closing.get()) return;
    close();
    openChat?.();
    const reason = chooseCall(chat, person, kind);
    if (reason) showAlert('Call unavailable', reason);
  }
  return <Animated.View testID="call-choices" entering={reduced || motion ? undefined : FadeInDown.duration(160)}
    style={[motion ? s.attached : s.sheet, compact && s.compact]}>
    <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
      <View style={s.contact}>
        <Avatar person={person} size={38} />
        <Text accessibilityRole="header" style={[base.title, { flex: 1 }]}>{person.name}</Text>
        <IconButton name="xmark" label="Close" onPress={motion?.dismiss ?? close} />
      </View>
      {person.group && <CallRoster group={person} />}
      {actions.map(({ kind, icon, title }) => {
        if (person.group && kind !== 'voice') return null;
        const label = person.group ? 'Start voice call' : title;
        return <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label} testID={'choose-' + kind}
          onPress={() => choose(kind)} style={({ pressed }) => [s.choice, person.group && s.start,
            pressed && (person.group ? base.pressed : s.pressed)]}>
          <SymbolView name={icon} tintColor={person.group ? color.onPrimary : color.text} size={22} />
          <Text style={[s.label, person.group && s.startLabel]}>{label}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </Animated.View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  actions: { flexDirection: 'row', gap: 8, marginBottom: 20 },
  action: { flex: 1, borderRadius: 18, borderCurve: 'continuous', backgroundColor: color.surface,
    justifyContent: 'center', alignItems: 'center', gap: 6, paddingVertical: 12, paddingHorizontal: 3 },
  caption: { color: color.primary, fontSize: 14, fontWeight: '500', textAlign: 'center' },
  frame: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  wide: { alignItems: 'flex-end', justifyContent: 'flex-start' },
  attached: { width: '100%', flexShrink: 1, paddingHorizontal: 18, paddingTop: 4 },
  sheet: { width: '100%', maxWidth: 420, maxHeight: '100%', backgroundColor: color.background, borderRadius: 28, padding: 12 },
  compact: { maxWidth: 264, borderRadius: 20 },
  contact: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 6, paddingBottom: 10,
    borderBottomColor: color.line, borderBottomWidth: StyleSheet.hairlineWidth },
  choice: { flexDirection: 'row', gap: 14, alignItems: 'center', minHeight: 54, padding: 12, borderRadius: 14 },
  start: { backgroundColor: color.primary, justifyContent: 'center', marginTop: 8 },
  startLabel: { color: color.onPrimary, fontWeight: '600' },
  pressed: { backgroundColor: color.selection },
  label: { color: color.text, fontSize: 17, fontWeight: '500', flexShrink: 1 },
}));
