import React, { useRef, useState } from 'react';
import { Image, Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { colorsById, useAppearance } from '../appearance';
import type { BotBlock, BotConversation, BotView } from '../botUi';
import { useChat } from '../chatContext';
import { noScrollIndicators } from '../scrollIndicators';
import { tileMaskUri } from '../tileMask';
import { useQuickAdd } from '../useQuickAdd';

// macOS routes Escape through the window so a higher sheet can dismiss first.
export const DismissQuickAdd = React.createContext<React.RefObject<(() => void) | undefined> | null>(null);

const desktop = String(Platform.OS) === 'macos';
// Android's single-line ReactEditText hides the IME on hardware Enter, even
// with submitBehavior="submit". Keep the same one-row layout and Done action.
const android = Platform.OS === 'android';
type Props = { bot: BotConversation; view: BotView; bottom?: number };
type Catalog = Extract<BotBlock, { type: 'quickAdd' }>;

export function QuickAdd({ bot, view, bottom }: Props) {
  const first = view.blocks[0];
  if (!view.approved || view.surface !== 'tab' || first?.type !== 'quickAdd') return null;
  return <Entry key={JSON.stringify([view.id, first.id])} bot={bot} view={view} block={first} bottom={bottom} />;
}

function Entry({ bot, view, block, bottom = 0 }: Props & { block: Catalog }) {
  const c = colorsById[useAppearance().active];
  const online = useChat().connection === 'online';
  const field = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  // Android Back can hide the keyboard while ReactEditText still has focus.
  const [keyboardTop, setKeyboardTop] = useState(() => desktop ? undefined : Keyboard.metrics()?.screenY);
  React.useEffect(() => {
    if (desktop) return;
    const show = Keyboard.addListener(android ? 'keyboardDidShow' : 'keyboardWillChangeFrame', e =>
      setKeyboardTop(e.endCoordinates.height ? e.endCoordinates.screenY : undefined));
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardTop(undefined);
      if (android) field.current?.blur();
    });
    return () => { show.remove(); hide.remove(); };
  }, []);
  const [searching, setSearching] = useState(false);
  const [width, setWidth] = useState(0);
  const { fontScale, height: windowHeight } = useWindowDimensions();
  // Leave room for the app header, input and at least one full suggestion.
  const compact = !desktop && (keyboardTop ?? windowHeight) < 310 + 50 * Math.max(1, fontScale);
  const columns = Math.min(6, Math.max(1, Math.floor((width + 6) / (90 * Math.max(1, fontScale) + 6))));
  const cell = Math.max(1, Math.floor((width + 6) / columns) - 6);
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
    setSearching(false);
    field.current?.focus();
  };
  const frame = {
    minHeight: height, minWidth: 0, flex: 1, paddingHorizontal: 12, borderRadius: 12,
    color: c.text, backgroundColor: c.surface, borderWidth: 1, borderColor: focused ? c.primary : c.line,
  };
  const input = <TextInput {...(desktop && { enableFocusRing: false })} ref={field} accessibilityLabel={block.placeholder} placeholder={block.placeholder}
    placeholderTextColor={c.muted} value={entry.text}
    multiline={android} numberOfLines={1}
    onChangeText={text => {
      setSearching(true);
      draft.current = text.replace(/[\r\n]+/g, ' ');
      entry.setText(draft.current);
    }}
    onFocus={() => { setFocused(true); setSearching(true); }}
    onPressIn={() => setSearching(true)}
    onKeyPress={event => {
      if (event.nativeEvent.key === 'Escape') { setSearching(false); field.current?.blur(); }
    }}
    onBlur={() => { setFocused(false); if (!desktop) setSearching(false); }} autoCorrect={false}
    autoCapitalize="none" returnKeyType="done" submitBehavior="submit"
    onSubmitEditing={e => {
      if (!e.nativeEvent.text.trim()) {
        field.current?.blur();
        if (!desktop) Keyboard.dismiss();
      } else if (!android || draft.current === e.nativeEvent.text) send(e.nativeEvent.text);
    }} clearButtonMode="while-editing"
    style={desktop ? { minHeight: 18, padding: 0, fontSize: size, color: c.text } : { ...frame, fontSize: size }} />;
  const idle = !entry.text.trim();
  const results = idle ? entry.ideas : entry.suggestions;
  const open = searching && !entry.error;
  const expanded = open && results.length > 0;
  const chips = idle || compact;
  const dismiss = React.useContext(DismissQuickAdd);
  React.useImperativeHandle(dismiss, () => open || focused ? () => {
    setSearching(false);
    field.current?.blur();
  } : undefined, [open, focused]);
  // Keep the input mounted across results, acknowledgements and tab repaints.
  const sheet = expanded && (keyboardTop ?? windowHeight) > 540;
  return <View accessibilityViewIsModal={expanded} style={[
    expanded && { position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, justifyContent: 'flex-end',
      backgroundColor: sheet ? colorsById.mocha.background + '66' : c.background }]}>
    {sheet && <Pressable key="dismiss" style={{ flex: 1 }} accessibilityLabel="Dismiss search" accessibilityRole="button"
      onPress={() => { setSearching(false); field.current?.blur(); }} />}
    <View key="entry" style={{ width: '100%', maxWidth: 660, alignSelf: 'center', paddingHorizontal: 14, paddingTop: sheet ? 16 : 9, gap: 7,
    backgroundColor: c.background, borderTopLeftRadius: sheet ? 18 : 0, borderTopRightRadius: sheet ? 18 : 0,
    borderColor: c.line, borderTopWidth: expanded ? 0 : 1, flex: expanded && !sheet ? 1 : undefined,
    maxHeight: sheet ? '86%' : '100%',
    paddingBottom: (desktop ? focused : keyboardTop != null) ? 8 : Math.max(10, bottom) }}>
    {expanded && <ScrollView {...noScrollIndicators}
      key={entry.text} keyboardShouldPersistTaps="always" testID="quick-add-suggestions"
      style={sheet ? { flexShrink: 1, maxHeight: 258 } : { flex: 1 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {idle && !compact && <Text style={{ color: c.muted, fontSize: size - 1, marginBottom: 7 }}>
        Suggestions
      </Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {width > 0 && results.map(item => <Pressable key={item.value} accessibilityRole="button"
          accessibilityLabel={['Add ' + item.label, item.amount, item.detail].filter(Boolean).join(', ')}
          focusable={!disabled} disabled={disabled} onPress={() => send(item.value)}
          style={({ pressed }) => ({ width: idle ? undefined : compact ? width : cell, maxWidth: '100%',
            minHeight: idle ? 44 : compact ? 48 : 87, paddingHorizontal: idle ? 12 : 7, paddingVertical: idle ? 5 : 7,
            flexDirection: chips ? 'row' : 'column', alignItems: 'center', gap: chips ? 7 : 3,
            justifyContent: chips ? 'flex-start' : 'center', borderRadius: idle ? 22 : 12, backgroundColor: pressed ? c.selection : c.surface })}>
          {item.mask || item.image ? <View pointerEvents="none"><Image accessible={false} fadeDuration={0}
            source={{ uri: item.mask ? tileMaskUri(item.mask, c.primary) : 'data:image/jpeg;base64,' + item.image }}
            style={{ width: idle ? 24 : 34, height: idle ? 24 : 34, borderRadius: item.mask ? 0 : 7 }} /></View>
            : <Text accessible={false} numberOfLines={1} style={{ fontSize: 25, color: c.primary, fontWeight: '500' }}>{item.icon}</Text>}
          <View style={idle ? { flexShrink: 1 } : compact ? { flex: 1 } : { gap: 3 }}>
            <Text style={{ textAlign: compact ? 'left' : 'center', color: c.text, fontSize: size - 1, fontWeight: '600' }}>{item.label}</Text>
            {!idle && !!(item.amount || item.detail) && <Text style={{ textAlign: compact ? 'left' : 'center', fontSize: size - 2, color: c.muted }}>
              {item.amount || item.detail}
            </Text>}
          </View>
        </Pressable>)}
      </View>
    </ScrollView>}
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {desktop ? <View style={[frame, { justifyContent: 'center' }]}
        onTouchEnd={() => { if (!focused) field.current?.focus(); }}>
        {input}
      </View> : input}
      {(focused || open) && !entry.text.trim() && <Pressable focusable accessibilityRole="button" accessibilityLabel="Finish adding"
        onPress={() => {
          setSearching(false);
          field.current?.blur();
          if (!desktop) Keyboard.dismiss();
        }}
        style={{ minHeight: height, justifyContent: 'center' }}><Text style={{ color: c.primary, fontSize: size }}>Done</Text></Pressable>}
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
    </View>
  </View>;
}
