import { type RefObject, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, type TextInput, useWindowDimensions, View } from 'react-native';
import { KeyboardController } from 'react-native-keyboard-controller';
import Animated, { type DerivedValue, Easing, useAnimatedStyle, useDerivedValue, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { BotConversation, BotView } from '../botUi';
import { attachmentHeights, maxColumn } from '../conversationLayout';
import { BotContent } from './BotConversation';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { noScrollIndicators } from './ui';

type Input = RefObject<React.ComponentRef<typeof TextInput> | null>;
const slide = { duration: 260, easing: Easing.bezier(0.34, 0.72, 0.45, 1) };

// Share the attachment tray's inset, including the height of the outgoing
// IME. Opening a bot keyboard never mounts the media picker.
export function useBotKeyboard(bot: BotConversation | undefined, available: boolean, empty: boolean,
  input: Input, ime: DerivedValue<number>, bottom: number) {
  const { height, width } = useWindowDimensions();
  const [panel, show] = useState<{ id?: string; layout: string; size: number }>();
  const [closing, setClosing] = useState(false);
  const layout = width + 'x' + height;
  const selected = bot?.keyboards.find(view => view.id === panel?.id);
  const allowed = !!bot?.keyboards.length && available;
  const visible = !!panel && allowed && (!panel.id || !!selected);
  const active = visible && !closing;
  const progress = useSharedValue(0);
  const transferring = useSharedValue(false);
  const { regular } = attachmentHeights(height, layout, panel);
  const keyHeight = useDerivedValue(() => {
    // Forms inside a panel may themselves focus a text input.
    const room = height - Math.max(0, -ime.value) - 156;
    return Math.min(regular, Math.max(112, room));
  });
  const inset = useDerivedValue(() => {
    if (!visible) return ime.value;
    // During a handoff the panel and IME occupy the same space. Only a
    // text field inside a bot form needs space for both at once.
    if (transferring.value) return Math.min(ime.value, -regular * progress.value);
    const panelHeight = keyHeight.value * progress.value;
    return ime.value - panelHeight;
  });
  const frame = useAnimatedStyle(() => ({ height: transferring.value ? regular : keyHeight.value }));
  const finish = useCallback(() => { show(undefined); setClosing(false); }, []);
  if (panel && !visible) finish();
  const close = useCallback(() => {
    if (active) {
      Keyboard.dismiss();
      setClosing(true);
      progress.set(withTiming(0, slide, done => { if (done) scheduleOnRN(finish); }));
    }
  }, [active, progress, finish]);
  const open = useCallback((view?: BotView) => {
    if (!allowed || !bot) return;
    const size = Math.max(0, -ime.get());
    // Replace the outgoing software keyboard without a second lift.
    const swap = size > 0 || !!input.current?.isFocused();
    transferring.set(swap);
    if (swap) void KeyboardController.dismiss({ animated: false }).then(() => transferring.set(false));
    const id = view?.id ?? (bot.keyboards.length === 1 ? bot.keyboards[0].id : undefined);
    show({ id, size, layout });
    setClosing(false);
    progress.set(size >= 180 || active ? 1 : 0);
    if (size < 180 && !active) progress.set(withTiming(1, slide));
  }, [allowed, bot, ime, layout, input, active, progress, transferring]);

  const requested = useEffectEvent((view: BotView) => {
    if (allowed && empty && !closing && !active && bot?.keyboards.some(next => next.id === view.id && next.revision === view.revision)) open(view);
  });
  const deferred = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (deferred.current !== undefined) cancelAnimationFrame(deferred.current); }, []);
  useEffect(() => {
    if (!bot) return;
    for (const view of bot.keyboards) {
      if (!view.open) continue;
      if (bot.consume(view)) deferred.current = requestAnimationFrame(() => requested(view));
    }
  }, [bot]);
  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => sub.remove();
  }, [active, close]);
  const typing = () => {
    if (!active) return;
    transferring.set(true);
    setClosing(true);
    // Keep the composer pinned while UIKit / Android swaps in the IME.
    // If a hardware keyboard is attached, gracefully collapse instead.
    progress.set(withDelay(260, withTiming(0, slide, done => { if (done) scheduleOnRN(finish); })));
  };
  return {
    inset, active, visible, finish, frame, bottom, selected, open, close, typing,
    shortcut: allowed && empty && !closing ? <Shortcut active={active} press={active ? () => input.current?.focus() : () => open()} /> : null,
  };
}

function Shortcut({ active, press }: { active: boolean; press: () => void }) {
  const { color, s, base } = useStyles();
  return <Pressable accessibilityRole="button" testID="bot-keyboard-toggle"
    accessibilityLabel={active ? 'Show typing keyboard' : 'Show bot keyboard'}
    style={({ pressed }) => [s.toggle, pressed && base.pressed]} onPress={press}>
    {active ? <Text style={s.abc}>ABC</Text> : <SymbolView name="keyboard" size={21} tintColor={color.muted} />}
  </Pressable>;
}

export function BotKeyboard({ panel, bot, scope }: {
  panel: ReturnType<typeof useBotKeyboard>; bot: BotConversation; scope: string;
}) {
  const { s, base, color } = useStyles();
  const view = panel.selected;
  return <Animated.View style={[panel.frame, s.panel]} testID="bot-keyboard">
    <View style={s.row}>
      <Text numberOfLines={1} style={[base.title, s.title]}>
        {view ? view.botName === view.title ? view.botName : view.botName + ' · ' + view.title : 'Bot keyboards'}
      </Text>
      {view?.private && <Text style={base.note}>Only you</Text>}
      <Pressable accessibilityRole="button" style={base.action} accessibilityLabel="Dismiss bot keyboard" onPress={panel.close}>
        <SymbolView name="chevron.down" size={19} tintColor={color.muted} />
      </Pressable>
    </View>
    <ScrollView key={view?.id} keyboardShouldPersistTaps="handled" {...noScrollIndicators}
      contentContainerStyle={{ paddingBottom: panel.bottom + 12, gap: 8 }}>
      {view ? <BotContent {...{ bot, view, scope }} disabled={!panel.active} /> :
        bot.keyboards.map(item => <Pressable key={item.id} accessibilityRole="button" style={s.choice}
          onPress={() => panel.open(item)}>
          <View style={s.title}>
            <Text style={base.title}>{item.title}</Text>
            {item.botName !== item.title && <Text style={base.note}>{item.botName}</Text>}
          </View>
          <SymbolView name="chevron.right" size={16} tintColor={color.muted} />
        </Pressable>)}
    </ScrollView>
  </Animated.View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  panel: { paddingHorizontal: 14, width: '100%', alignSelf: 'center', maxWidth: maxColumn, backgroundColor: color.background },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flex: 1 },
  toggle: { alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', width: 46, marginEnd: 2 },
  abc: { fontWeight: '600', fontSize: 14, color: color.muted },
  choice: { paddingVertical: 9, paddingHorizontal: 13, borderRadius: 16, flexDirection: 'row',
    backgroundColor: color.surface, alignItems: 'center' },
}));
