import { useFocusEffect } from 'expo-router';
import { createContext, type Dispatch, type ReactNode, type SetStateAction, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { OverKeyboardView } from 'react-native-keyboard-controller';
import Animated, { FadeInDown, useReducedMotion } from 'react-native-reanimated';

import { callable, callUnavailable, type CallKind, isCallContact } from '../calling';
import { useChat } from '../chatContext';
import type { ChatsProps, Person } from '../model';
import { showAlert } from '../showAlert';
import { CallRoster } from './CallRoster';
import { callKinds } from './CallVideo';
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
export function useCover(close: Dismiss) {
  const setCovers = useContext(SetCovers);
  const top = useContext(TopCover);
  const id = useId();
  const latest = useRef(close);
  const covered = !!top && top !== id;
  useLayoutEffect(() => { latest.current = close; }, [close]);
  useLayoutEffect(() => {
    const dismiss = () => latest.current();
    setCovers?.(layers => [...layers, { id, dismiss }]);
    return () => {
      setCovers?.(layers => layers.filter(layer => layer.id !== id));
    };
  }, [setCovers, id]);
  return covered;
}

// Android needs its own dialog touch dispatcher, including for a second
// layer over a call. On iOS keep the composer's native responder and insets.
export function CallLayer({ close, children, full }: { close: () => void; children: ReactNode; full?: boolean }) {
  const covered = useCover(close);
  // Android's Modal copies status icon contrast from the activity only
  // when it opens. Give the stack's light call icons a commit first.
  const [ready, setReady] = useState(Platform.OS !== 'android' || !full);
  useEffect(() => {
    if (ready) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  if (!ready) return null;
  const content = <GestureHandlerRootView style={{ flex: 1 }} accessibilityViewIsModal={!covered} accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} onAccessibilityEscape={close}>
      {!full && <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={shade} onPress={close} />}
      {children}
    </GestureHandlerRootView>;
  if (Platform.OS === 'android') {
    return <Modal transparent statusBarTranslucent navigationBarTranslucent hardwareAccelerated onRequestClose={close}>
      {content}
    </Modal>;
  }
  return <OverKeyboardView visible>{content}</OverKeyboardView>;
}

const shade = { ...StyleSheet.absoluteFill, backgroundColor: mediaControl.fill };

// A declined availability check must never leave a waiting call or chooser
// that could spring open when the other device comes online.
export function canChooseCall(chat: ChatsProps, person: Person) {
  const reason = person.group ? undefined : callUnavailable(chat, person);
  if (reason) showAlert('Call unavailable', reason);
  return !reason && callable(chat, person);
}

export function useCallChooser(person?: Person, split?: boolean) {
  const chat = useChat();
  const [target, setTarget] = useState<string>();
  useFocusEffect(useCallback(() => () => setTarget(undefined), []));
  const visible = person && (person.group ? callable(chat, person) : isCallContact(chat, person));
  const open = target && visible && target === person.id && callable(chat, person);
  if (target && !open) setTarget(undefined);
  if (!visible) return;
  return {
    show: () => { if (canChooseCall(chat, person)) setTarget(person.id); },
    menu: open && <CallChooser person={person} split={split} close={() => setTarget(undefined)} />,
  };
}

export function CallChooser({ person, close, split }: { person: Person; close: () => void; split?: boolean }) {
  const chat = useChat();
  const { s } = useStyles();
  const { paddingTop, bottom, fold, paddingLeft, paddingRight } = useScreen();
  if (!callable(chat, person)) return null;
  return <CallLayer close={close}>
    <View pointerEvents="box-none" style={[s.frame, split && s.wide, {
      paddingLeft: paddingLeft + (fold ? fold.start + fold.gap : 0) + 12, paddingRight: paddingRight + 12,
      paddingTop: paddingTop + (split ? 68 : 12), paddingBottom: Math.max(16, bottom),
    }]}>
      <CallOptions person={person} close={close} compact={split} />
    </View>
  </CallLayer>;
}

export function CallOptions({ person, close, compact }: { person: Person; close: () => void; compact?: boolean }) {
  const chat = useChat();
  const { s, base, color } = useStyles();
  const reduced = useReducedMotion();
  if (!callable(chat, person)) return null;
  function choose(kind: CallKind) {
    close();
    if (canChooseCall(chat, person) && callable(chat, person, kind)) chat.calls?.start(person.id, kind);
  }
  return <Animated.View testID="call-choices" entering={reduced ? undefined : FadeInDown.duration(160)}
    style={[s.sheet, compact && s.compact]}>
    <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
      <View style={s.contact}>
        <Avatar person={person} size={38} />
        <Text accessibilityRole="header" style={[base.title, { flex: 1 }]}>{person.name}</Text>
        <IconButton name="xmark" label="Close" onPress={close} />
      </View>
      {person.group && <CallRoster group={person} />}
      {callKinds.map(kind => {
        if (!callable(chat, person, kind)) return null;
        const label = person.group ? 'Start voice call' : kind === 'voice' ? 'Voice call' : 'Video call';
        return <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label} testID={'choose-' + kind}
          onPress={() => choose(kind)} style={({ pressed }) => [s.choice, person.group && s.start,
            pressed && (person.group ? base.pressed : s.pressed)]}>
          <SymbolView name={kind === 'voice' ? 'phone' : 'video'} tintColor={person.group ? color.onPrimary : color.text} size={22} />
          <Text style={[s.label, person.group && s.startLabel]}>{label}</Text>
        </Pressable>;
      })}
    </ScrollView>
  </Animated.View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  frame: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  wide: { alignItems: 'flex-end', justifyContent: 'flex-start' },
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
