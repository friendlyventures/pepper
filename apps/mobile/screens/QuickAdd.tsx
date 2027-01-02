import React, { useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Image, Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { colorsById, useAppearance } from '../appearance';
import type { TileEdit } from '../botBlock';
import type { BotAppKit } from '../botAppKit';
import type { BotBlock, BotConversation, BotView } from '../botUi';
import { useChat } from '../chatContext';
import { collectionTileArt } from '../collectionIndex';
import { noScrollIndicators } from '../scrollIndicators';
import { tileMaskUri } from '../tileMask';
import { useQuickAdd } from '../useQuickAdd';

// macOS routes Escape through the window so a higher sheet can dismiss first.
export const DismissQuickAdd = React.createContext<React.RefObject<(() => void) | undefined> | null>(null);

const desktop = String(Platform.OS) === 'macos';
// Android's single-line ReactEditText hides the IME on hardware Enter, even
// with submitBehavior="submit". Keep the same one-row layout and Done action.
const android = Platform.OS === 'android';
const arrows = ['ArrowUp', 'ArrowDown'].map(key => ({ key, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false }));
type Props = { bot: BotConversation; view: BotView; bottom?: number; kit?: BotAppKit };
type Catalog = Extract<BotBlock, { type: 'quickAdd' }>;
type Suggestion = ReturnType<typeof useQuickAdd>['suggestions'][number];

export function QuickAdd({ bot, view, bottom, kit }: Props) {
  const first = view.blocks[0];
  if (!view.approved || view.surface !== 'tab' || first?.type !== 'quickAdd') return null;
  const key = JSON.stringify([view.id, view.viewId, view.botId, view.groupAppRevision, first.id, first.actionId, first.field]);
  return <Entry key={key} bot={bot} view={view} block={first} bottom={bottom} kit={kit} />;
}

// Retain the rendered mask across keystrokes and worker acknowledgements.
function Artwork({ mask, image, icon, tint, size }: Pick<Suggestion, 'mask' | 'image' | 'icon'> & { tint: string; size: number }) {
  const source = React.useMemo(() => mask ? { uri: tileMaskUri(mask, tint) } :
    image ? { uri: 'data:image/jpeg;base64,' + image } : undefined, [mask, image, tint]);
  if (!source) return <Text accessible={false} numberOfLines={1} style={{ fontSize: size * 0.8, color: tint }}>{icon}</Text>;
  return <View pointerEvents="none"><Image accessible={false} fadeDuration={0} source={source}
    style={{ width: size, height: size, borderRadius: mask ? 0 : 7 }} /></View>;
}

function Entry({ bot, view, block, bottom = 0, kit }: Props & { block: Catalog }) {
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
  const [last, setLast] = useState<{ label: string; amount?: string; revision: number }>();
  const [highlight, setHighlight] = useState<Suggestion>();
  const layout = useRef({ y: 0, height: 0, top: 0, rows: [] as { y: number; height: number }[] });
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [width, setWidth] = useState(0);
  const { fontScale, height: windowHeight } = useWindowDimensions();
  // Leave room for the app header, input and at least one full suggestion.
  const compact = !desktop && (keyboardTop ?? windowHeight) < 310 + 50 * Math.max(1, fontScale);
  const short = !desktop && !compact && (keyboardTop ?? windowHeight) < 520;
  const columns = Math.min(6, Math.max(1, Math.floor((width + 6) / (90 * Math.max(1, fontScale) + 6))));
  const cell = Math.max(1, Math.floor((width + 6) / columns) - 6);
  // Reserve the same text area for every match. Changing title length or
  // adding a subtitle during typing must not move the next row of targets.
  const rowHeight = Math.ceil((short ? 43 : 52) + Math.max(1, fontScale) * (short ? 51 : 57));
  const entry = useQuickAdd(bot, view, block, online);
  const idle = !entry.text.trim();
  const selection = idle ? last?.label : entry.target ?? entry.text.trim();
  const selected = selection && (!last || view.revision > last.revision) ? entry.activeItem(selection) : undefined;
  const results = !idle ? entry.suggestions : last ? entry.related(last.label).filter(item => item.label !== last.label) : entry.ideas;
  const open = searching && !entry.error;
  const expanded = open && (!!last || !!selected || !!results.length);
  const chips = idle || compact;
  const height = desktop ? 34 : 44;
  const size = desktop ? 14 : 16;
  const disabled = entry.disabled;
  const plus = { backgroundColor: disabled ? c.muted : c.onPrimary, borderRadius: 1 };
  // Android keyboards and Mac text views can submit twice per Return.
  // An empty draft with a highlighted suggestion is also a valid pick.
  const draft = useRef<string | undefined>(entry.text);
  const send = (value = entry.text, item?: Suggestion) => {
    if (!entry.send(value)) return;
    kit?.dismissRestore();
    draft.current = undefined;
    const match = item ?? entry.suggestions.find(s => s.value === value.trim());
    const label = match?.modified ? match.label + ': ' + match.detail : match?.label ?? value.trim();
    setLast({ label, amount: match?.amount, revision: view.revision });
    setHighlight(undefined);
    setSearching(true);
    field.current?.focus();
  };
  function finish() {
    setSearching(false);
    setHighlight(undefined);
    setLast(undefined);
    field.current?.blur();
  }
  const frame = {
    minHeight: height, minWidth: 0, flex: 1, paddingHorizontal: 12, borderRadius: 12,
    color: c.text, backgroundColor: c.surface, borderWidth: 1, borderColor: focused ? c.primary : c.line,
  };
  const index = expanded && !disabled && highlight ? results.findIndex(item =>
    item.value === highlight.value && item.label === highlight.label && item.amount === highlight.amount &&
    item.detail === highlight.detail && item.custom === highlight.custom && item.recent === highlight.recent) : -1;
  // The single-line AppKit field editor consumes arrows before React Native.
  // A one-row text view delivers them, while respecting marked IME text.
  const keyboard = desktop ? {
    keyDownEvents: open && !disabled && results.length ? arrows : [],
    onKeyDown: ({ nativeEvent: e }: { nativeEvent: (typeof arrows)[number] }) => {
      if (!open || disabled || !results.length || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !arrows.some(a => a.key === e.key)) return;
      const next = e.key === 'ArrowDown' ? index + 1 : (index < 0 ? results.length : index) - 1;
      draft.current = entry.text;
      setHighlight(results[next]);
      const { rows, top, y, height } = layout.current;
      const row = rows[next];
      if (!row) return;
      const start = top + row.y;
      if (start < y || start + row.height > y + height) {
        scroll.current?.scrollTo({ y: start < y ? start : start + row.height - height, animated: false });
      }
    },
  } : undefined;
  const input = <TextInput {...(desktop && { enableFocusRing: false })} {...keyboard} ref={field} accessibilityLabel={block.placeholder} placeholder={block.placeholder}
    placeholderTextColor={c.muted} value={entry.text}
    multiline={android || desktop} numberOfLines={1}
    onChangeText={text => {
      setSearching(true);
      setHighlight(undefined);
      setLast(undefined);
      draft.current = text.replace(/[\r\n]+/g, ' ');
      entry.setText(draft.current);
    }}
    onFocus={() => { kit?.dismissRestore(); setFocused(true); setSearching(true); }}
    onPressIn={() => setSearching(true)}
    onKeyPress={event => {
      if (event.nativeEvent.key === 'Escape') finish();
    }}
    onBlur={() => { setFocused(false); if (!desktop) { setSearching(false); setLast(undefined); } }} autoCorrect={false}
    autoCapitalize="none" returnKeyType="done" submitBehavior="submit"
    onSubmitEditing={e => {
      if ((desktop || android) && (index >= 0 || e.nativeEvent.text) && draft.current !== e.nativeEvent.text) return;
      // A shared-list repaint can invalidate a keyboard pick. Keep it distinct
      // from free text until the user edits, clears or selects again.
      if (highlight) {
        if (!focused || !open) return;
        if (index >= 0 && e.nativeEvent.text === entry.text) send(results[index].value, results[index]);
        else field.current?.focus(); // AppKit releases the editor on Return.
      } else if (!e.nativeEvent.text.trim()) {
        finish();
        if (!desktop) Keyboard.dismiss();
      } else {
        const pick = e.nativeEvent.text === entry.text && entry.suggestions.find(item => item.preferred);
        if (entry.blocked && e.nativeEvent.text === entry.text) field.current?.focus();
        else if (pick) send(pick.value, pick);
        else send(e.nativeEvent.text);
      }
    }} clearButtonMode="while-editing"
    style={desktop ? { height: 20, padding: 0, fontSize: size, color: c.text } : { ...frame, fontSize: size }} />;
  const edit = !entry.pending && !selected?.disabled && !selected?.confirm && selected?.tile?.edit;
  const busy = disabled || kit?.disabled || !!kit?.quantity;
  const amounts = edit && edit.prompt.field === block.collection?.quantity ? entry.quantityChoices(edit.prompt.value) : [];
  const updating = edit && kit?.quantity?.actionId === edit.actionId ? kit.quantity.value : undefined;
  const restored = !focused && !open && !entry.error ? kit?.restored : undefined;
  const dismiss = React.useContext(DismissQuickAdd);
  const closeRestore = restored && kit?.dismissRestore;
  React.useImperativeHandle(dismiss, () => open || focused ? finish : closeRestore, [open, focused, closeRestore]);
  function currentValue(edit: TileEdit) {
    return kit?.quantity?.actionId === edit.actionId ? kit.quantity.value : edit.prompt.value;
  }
  function quantityButtons(label: string, edit: TileEdit, values: string[], docked: boolean) {
    return kit && <ScrollView horizontal {...noScrollIndicators} style={docked ? { flex: 1 } : undefined}
      keyboardShouldPersistTaps="always" contentContainerStyle={{ gap: 6, paddingBottom: docked ? 0 : 8 }}>
      {values.map(value => {
        const current = currentValue(edit) === value;
        return <Pressable key={JSON.stringify([view.revision, edit.actionId, value])} accessibilityRole="button"
          accessibilityLabel={'Set ' + label + ' to ' + value} accessibilityState={{ selected: current, disabled: busy || current }}
          focusable={!busy && !current} disabled={busy || current} onPress={() => {
            if (kit.quickQuantity(label, edit, value) && !docked) field.current?.focus();
          }}
          style={({ pressed }) => ({ minHeight: height, minWidth: 44, borderRadius: height / 2, paddingHorizontal: short || docked ? 8 : 12,
            justifyContent: 'center', alignItems: 'center', backgroundColor: current ? c.primary : c.surface,
            borderWidth: 1, borderColor: current ? c.primary : c.line, opacity: pressed || (busy && !current) ? 0.6 : 1,
            cursor: busy || current ? 'auto' : 'pointer' })}>
          <Text style={{ color: current ? c.onPrimary : c.text, fontSize: size - 1, fontWeight: '600' }}>{value}</Text>
        </Pressable>;
      })}
    </ScrollView>;
  }
  React.useLayoutEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [entry.text]);
  const [motion] = useState(() => new Animated.Value(0));
  const [reduced, setReduced] = useState(true);
  React.useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => sub.remove();
  }, []);
  React.useEffect(() => {
    if (!expanded || reduced) {
      motion.setValue(expanded ? 1 : 0);
      return;
    }
    const animation = Animated.timing(motion, { toValue: 1, duration: 155, useNativeDriver: !desktop, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [expanded, motion, reduced]);
  // Keep the input mounted across results, acknowledgements and tab repaints.
  const sheet = expanded && !compact;
  return <View accessibilityViewIsModal={expanded} onAccessibilityEscape={finish} style={[
    expanded && { position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, justifyContent: 'flex-end',
      backgroundColor: sheet ? colorsById.mocha.background + '66' : c.background }]}>
    {sheet && <Pressable key="dismiss" style={{ flex: 1 }} accessibilityLabel="Dismiss search" accessibilityRole="button"
      onPress={finish} />}
    <View key="entry" style={{ width: '100%', maxWidth: 660, alignSelf: 'center', paddingHorizontal: 14, paddingTop: sheet && !short ? 12 : 8, gap: 7,
    backgroundColor: c.background, borderTopLeftRadius: sheet ? 18 : 0, borderTopRightRadius: sheet ? 18 : 0,
    borderColor: c.line, borderTopWidth: expanded ? 0 : 1, flex: expanded && !sheet ? 1 : undefined,
    maxHeight: sheet ? short ? '95%' : '92%' : '100%',
    paddingBottom: (desktop ? focused : keyboardTop != null) ? 8 : Math.max(10, bottom) }}>
    {restored && <View key={restored.edit.actionId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ maxWidth: '32%' }} accessibilityLiveRegion="polite">
        <Text numberOfLines={1} style={{ color: c.text, fontWeight: '600', fontSize: size - 1 }}>{restored.label}</Text>
        <Text numberOfLines={1} style={{ color: c.primary, fontWeight: '600', fontSize: size - 2 }}>{currentValue(restored.edit)}</Text>
      </View>
      {quantityButtons(restored.label, restored.edit, restored.values, true)}
      <Pressable accessibilityLabel={'Dismiss quantity for ' + restored.label} accessibilityRole="button" focusable
        onPress={closeRestore} style={{ minWidth: 44, minHeight: height, justifyContent: 'center', alignItems: 'center', cursor: 'pointer' }}>
        <Text style={{ color: c.primary, fontSize: size }}>Done</Text>
      </Pressable>
    </View>}
    {expanded && <Animated.View style={[sheet ? { flexShrink: 1, height: idle ? undefined : 298, maxHeight: 298 } : { flex: 1 }, {
      opacity: motion, transform: [{ translateY: motion.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
    }]}>
      <ScrollView {...noScrollIndicators} ref={scroll} keyboardShouldPersistTaps="always" testID="quick-add-suggestions"
        style={{ flexGrow: sheet ? 0 : 1 }} onLayout={e => {
          layout.current.height = e.nativeEvent.layout.height;
          setWidth(e.nativeEvent.layout.width);
        }} onScroll={desktop ? e => { layout.current.y = e.nativeEvent.contentOffset.y; } : undefined} scrollEventThrottle={16}>
        {!!(last || selected) && <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center',
          backgroundColor: c.selection, minHeight: 52, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, gap: 10, marginBottom: 8 }}>
          {selected?.tile && <Artwork {...collectionTileArt(entry.pack, selected.label, selected.tile)} size={32} tint={c.primary} />}
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.primary, fontSize: size - 2, fontWeight: '500' }}>
              {updating ? 'Updating…' : selected ? 'Added' : entry.pending ? 'Sending…' : 'Last entry'}
            </Text>
            <Text numberOfLines={2} style={{ color: c.text, fontSize: size, fontWeight: '600' }}>
              {selected ? [selected.label, updating ?? selected.tile?.detail].filter(Boolean).join(' · ') :
                [last?.amount, selection].filter(Boolean).join(' ')}
            </Text>
          </View>
          {selected && kit && edit && <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={'Edit ' + selected.label} focusable
            onPress={() => { finish(); kit.edit(selected.label, edit); }}
            style={{ minHeight: height, justifyContent: 'center', minWidth: 44, alignItems: 'center', cursor: 'pointer' }}>
            <Text style={{ color: busy ? c.muted : c.primary, fontWeight: '600', fontSize: size - 1 }}>Edit</Text>
          </Pressable>}
        </View>}
        {selected && edit && amounts.length > 0 && quantityButtons(selected.label, edit, amounts, false)}
        {kit?.error && online && <Text accessibilityRole="alert" style={{ color: c.error, marginBottom: 8 }}>{kit.error}</Text>}
        {idle && !last && !compact && !!results.length && <Text style={{ color: c.text, fontWeight: '600', fontSize: size - 1, marginBottom: 8 }}>
          Suggestions
        </Text>}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
          onLayout={desktop ? e => { layout.current.top = e.nativeEvent.layout.y; } : undefined}>
          {width > 0 && results.map((item, i) => {
            const marker = item.custom ? 'Custom' : item.recent ? 'Recent' : undefined;
            const detail = [item.amount, (!item.amount || item.modified) && item.detail, marker].filter(Boolean).join(' · ');
            return <Pressable key={item.value} accessibilityRole="button"
              accessibilityState={{ selected: i === index }}
              onLayout={desktop ? e => { layout.current.rows[i] = e.nativeEvent.layout; } : undefined}
              accessibilityLabel={['Add ' + item.label, item.amount, item.detail, marker].filter(Boolean).join(', ')}
              focusable={!disabled} disabled={disabled} onPress={() => send(item.value, item)}
              style={({ pressed }) => ({ width: idle ? undefined : compact ? width : cell, maxWidth: '100%',
                height: idle ? undefined : compact ? Math.ceil(64 * Math.max(1, fontScale)) : rowHeight, minHeight: 44, paddingHorizontal: idle ? 12 : 6,
                paddingVertical: idle ? 5 : short ? 4 : 7,
                flexDirection: chips ? 'row' : 'column', alignItems: 'center', gap: chips ? 7 : short ? 2 : 3,
                justifyContent: chips ? 'flex-start' : 'center', borderRadius: idle ? 22 : 12,
                backgroundColor: item.custom ? c.surface : c.selection,
                borderWidth: 1, borderColor: i === index ? c.primary : item.custom ? c.line : 'transparent', opacity: pressed ? 0.7 : 1,
                cursor: disabled ? 'auto' : 'pointer' })}>
              <Artwork {...item} size={idle ? 24 : short ? 28 : 34} tint={c.primary} />
              <View style={idle ? { flexShrink: 1 } : compact ? { flex: 1 } : { gap: 2, maxWidth: '100%' }}>
                <Text numberOfLines={idle ? 1 : 2} style={{ textAlign: chips ? 'left' : 'center', color: c.text, fontSize: size - (short ? 2 : 1), fontWeight: '600' }}>{item.label}</Text>
                {!idle && !!detail && <Text numberOfLines={1} style={{ textAlign: compact ? 'left' : 'center', fontSize: size - 2,
                  color: item.amount ? c.primary : c.muted, fontWeight: item.amount ? '600' : '400' }}>{detail}</Text>}
              </View>
            </Pressable>;
          })}
        </View>
      </ScrollView>
    </Animated.View>}
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {desktop ? <View style={[frame, { justifyContent: 'center' }]}>
        {input}
        {!focused && <Pressable accessible={false} focusable={false} onPressIn={() => field.current?.focus()}
          style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, cursor: 'pointer' }} />}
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
      {(focused || open) && <Pressable focusable accessibilityRole="button" accessibilityLabel={idle ? 'Finish adding' : 'Cancel search'}
        onPress={() => {
          if (!idle) {
            draft.current = '';
            entry.setText('');
          }
          finish();
        }}
        style={{ minHeight: height, minWidth: 44, justifyContent: 'center', alignItems: 'center', cursor: 'pointer' }}>
        <Text style={{ color: c.primary, fontSize: size }}>{idle ? 'Done' : 'Cancel'}</Text>
      </Pressable>}
    </View>
    {entry.error ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      <Text style={{ color: c.error, flexGrow: 1, flexShrink: 1 }} accessibilityRole="alert">{entry.error}</Text>
      <Pressable accessibilityRole="button" disabled={!online} focusable onPress={entry.retry} style={{ paddingVertical: 8 }}>
        <Text style={{ color: online ? c.primary : c.muted }}>Retry</Text>
      </Pressable>
      <Pressable accessibilityRole="button" focusable onPress={() => { setLast(undefined); entry.discard(); }} style={{ paddingVertical: 8 }}>
        <Text style={{ color: c.error }}>Discard</Text>
      </Pressable>
    </View> : !online || (!expanded && entry.pending > 0) ? <Text accessibilityLiveRegion="polite" style={{ color: c.muted }}>
      {online ? entry.pending + ' pending' : 'Offline · Search only'}
    </Text> : null}
    </View>
  </View>;
}
