import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { colorsById, useAppearance } from '../appearance';
import type { BotBlock, BotConversation, BotView } from '../botUi';
import { useChat } from '../chatContext';
import { noScrollIndicators } from '../scrollIndicators';
import { useQuickAdd } from '../useQuickAdd';

const desktop = String(Platform.OS) === 'macos';
// Android's single-line ReactEditText hides the IME on hardware Enter, even
// with submitBehavior="submit". Keep the same one-row layout and Done action.
const android = Platform.OS === 'android';
type Props = { bot: BotConversation; view: BotView };
type Catalog = Extract<BotBlock, { type: 'quickAdd' }>;

export function QuickAdd({ bot, view }: Props) {
  const first = view.blocks[0];
  if (!view.approved || view.surface !== 'tab' || first?.type !== 'quickAdd') return null;
  return <Entry key={JSON.stringify([view.id, first.id])} bot={bot} view={view} block={first} />;
}

function Entry({ bot, view, block }: Props & { block: Catalog }) {
  const c = colorsById[useAppearance().active];
  const online = useChat().connection === 'online';
  const field = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  const entry = useQuickAdd(bot, view, block, online);
  const height = desktop ? 34 : 44;
  const size = desktop ? 14 : 16;
  const disabled = entry.disabled;
  const plus = { backgroundColor: disabled ? c.muted : c.onPrimary, borderRadius: 1 };
  // Some Android keyboards deliver both Enter down and up as submits.
  // Consume each draft once, even before React commits the cleared field.
  const draft = useRef(entry.text);
  const send = (value?: string) => {
    if (!entry.send(value)) return;
    draft.current = '';
    field.current?.focus();
  };
  const frame = {
    minHeight: height, minWidth: 0, flex: 1, paddingHorizontal: 12, borderRadius: 12,
    color: c.text, backgroundColor: c.surface, borderWidth: 1, borderColor: focused ? c.primary : c.line,
  };
  const input = <TextInput ref={field} accessibilityLabel={block.placeholder} placeholder={block.placeholder}
    placeholderTextColor={c.muted} value={entry.text}
    multiline={android} numberOfLines={1}
    onChangeText={android ? text => {
      draft.current = text.replace(/[\r\n]+/g, ' ');
      entry.setText(draft.current);
    } : entry.setText}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} autoCorrect={false}
    autoCapitalize="none" returnKeyType="done" submitBehavior="submit"
    onSubmitEditing={e => {
      if (!android || draft.current === e.nativeEvent.text) send(e.nativeEvent.text);
    }} clearButtonMode="while-editing"
    style={desktop ? { minHeight: 18, padding: 0, fontSize: size, color: c.text } : { ...frame, fontSize: size }} />;
  // The field stays mounted while a publication replaces the list below it.
  return <View style={{ width: '100%', maxWidth: 660, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 10, gap: 5 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {desktop ? <View style={[frame, { justifyContent: 'center' }]}
        onTouchEnd={() => { if (!focused) field.current?.focus(); }}>
        {input}
      </View> : input}
      {!!entry.text.trim() && <Pressable accessibilityRole="button" disabled={disabled} accessibilityLabel="Add item"
        focusable={!disabled} onPress={() => send()}
        style={({ pressed }) => ({ borderRadius: height / 2, minWidth: height, minHeight: height,
          alignItems: 'center', justifyContent: 'center', backgroundColor: disabled ? c.surface : c.primary, opacity: pressed ? 0.7 : 1 })}>
        <View pointerEvents="none" style={{ width: 14, height: 14 }}>
          <View style={[plus, { position: 'absolute', top: 6, width: 14, height: 2 }]} />
          <View style={[plus, { position: 'absolute', left: 6, width: 2, height: 14 }]} />
        </View>
      </Pressable>}
    </View>
    {entry.error ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      <Text style={{ color: c.error, flexGrow: 1, flexShrink: 1 }} accessibilityRole="alert">{entry.error}</Text>
      <Pressable accessibilityRole="button" disabled={!online} focusable onPress={entry.retry} style={{ paddingVertical: 8 }}>
        <Text style={{ color: online ? c.primary : c.muted }}>Retry</Text>
      </Pressable>
      <Pressable accessibilityRole="button" focusable onPress={entry.discard} style={{ paddingVertical: 8 }}>
        <Text style={{ color: c.error }}>Discard</Text>
      </Pressable>
    </View> : !online || entry.pending > 0 ? <Text accessibilityLiveRegion="polite" style={{ color: c.muted }}>
      {online ? entry.pending + ' pending' : 'Offline · Search only'}
    </Text> : null}
    {(focused || !!entry.text) && !entry.error && !!entry.suggestions.length &&
      <Suggestions key={entry.text} entry={entry} send={send} height={height} size={size} />}
  </View>;
}

function Suggestions({ entry, send, height, size }: {
  entry: ReturnType<typeof useQuickAdd>; send: (value: string) => void; height: number; size: number;
}) {
  const c = colorsById[useAppearance().active];
  const { height: windowHeight, width } = useWindowDimensions();
  const frame = useRef<React.ComponentRef<typeof View>>(null);
  const [room, setRoom] = useState(windowHeight);
  const [ends, setEnds] = useState<number[]>([]);
  const measure = useCallback(() => {
    frame.current?.measureInWindow((_, top) => {
      const keyboard = desktop ? undefined : Keyboard.metrics()?.screenY;
      setRoom(Math.max(1, Math.min(windowHeight, keyboard ?? windowHeight) - top - 6));
    });
  }, [windowHeight]);
  useLayoutEffect(() => {
    measure();
    if (desktop) return;
    const show = Keyboard.addListener('keyboardDidShow', measure);
    const hide = Keyboard.addListener('keyboardDidHide', measure);
    return () => { show.remove(); hide.remove(); };
  }, [measure, width]);
  // A detail line or larger system type can change each row independently.
  // Stop the preview after a complete row, with the rest scrollable above the IME.
  const visible = ends.slice(0, 4).filter(end => end <= room);
  const maxHeight = visible.at(-1) ?? Math.min(room, ends[0] ?? height * 4);
  return <View ref={frame} collapsable={false} onLayout={measure}>
    <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" style={{ maxHeight }} testID="quick-add-suggestions">
      {entry.suggestions.map((item, index) => <Pressable key={item.value} accessibilityRole="button"
        onLayout={e => {
          const { y, height: row } = e.nativeEvent.layout;
          setEnds(prev => {
            if (prev[index] === y + row) return prev;
            const next = [...prev];
            next[index] = y + row;
            return next;
          });
        }}
        accessibilityLabel={'Add ' + item.label + (item.detail ? ', ' + item.detail : '')}
        disabled={entry.disabled} focusable={!entry.disabled} onPress={() => send(item.value)}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', minHeight: height,
          borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5, gap: 10, backgroundColor: pressed ? c.selection : c.background })}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontSize: size, fontWeight: '500' }}>{item.label}</Text>
          {(item.detail || item.recent) && <Text style={{ color: c.muted, fontSize: size - 2 }}>{item.detail || 'Recent'}</Text>}
        </View>
        <Text style={{ color: c.primary, fontSize: 18 }}>+</Text>
      </Pressable>)}
    </ScrollView>
  </View>;
}
