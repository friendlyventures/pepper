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
  const [searching, setSearching] = useState(false);
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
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
  const open = searching && !entry.error;
  const dismiss = React.useContext(DismissQuickAdd);
  React.useImperativeHandle(dismiss, () => open || focused ? () => {
    setSearching(false);
    field.current?.blur();
  } : undefined, [open, focused]);
  // Keep the input mounted across results, acknowledgements and tab repaints.
  return <View style={{ width: '100%', maxWidth: 660, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 9, gap: 7,
    backgroundColor: c.background, borderColor: c.line, borderTopWidth: 1, maxHeight: '76%',
    paddingBottom: focused ? 8 : Math.max(10, bottom) }}>
    {open && !!entry.suggestions.length && <ScrollView {...noScrollIndicators}
      key={entry.text} keyboardShouldPersistTaps="always" testID="quick-add-suggestions"
      style={{ flexShrink: 1, maxHeight: 228 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {!entry.text.trim() && <Text style={{ color: c.muted, fontSize: size - 1, marginBottom: 7 }}>
        {block.recent.length ? 'Recently used' : 'Suggestions'}
      </Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {width > 0 && entry.suggestions.map(item => <Pressable key={item.value} accessibilityRole="button"
          accessibilityLabel={['Add ' + item.label, item.amount, item.detail].filter(Boolean).join(', ')}
          focusable={!disabled} disabled={disabled} onPress={() => send(item.value)}
          style={({ pressed }) => ({ width: cell, minHeight: 87, padding: 7, alignItems: 'center', gap: 3,
            justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? c.selection : c.surface })}>
          {item.mask || item.image ? <View pointerEvents="none"><Image accessible={false} fadeDuration={0}
            source={{ uri: item.mask ? tileMaskUri(item.mask, c.primary) : 'data:image/jpeg;base64,' + item.image }}
            style={{ width: 34, height: 34, borderRadius: item.mask ? 0 : 7 }} /></View>
            : <Text accessible={false} numberOfLines={1} style={{ fontSize: 25, color: c.primary, fontWeight: '500' }}>{item.icon}</Text>}
          <Text style={{ textAlign: 'center', color: c.text, fontSize: size - 1, fontWeight: '600' }}>{item.label}</Text>
          {!!(item.amount || item.detail) && <Text style={{ textAlign: 'center', fontSize: size - 2, color: c.muted }}>
            {item.amount || item.detail}
          </Text>}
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
  </View>;
}
