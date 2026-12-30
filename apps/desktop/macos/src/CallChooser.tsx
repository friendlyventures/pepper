import React, { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View, type ViewProps } from 'react-native';
import { shareCaption, useCallPrompt, type CallPrompt } from '../../shared/useCalls';
import { CallVideo } from './CallVideo';
import { Avatar, focusMacControl, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

export const PresentCall = createContext<(prompt: CallPrompt) => void>(() => {});
export const symbols = { voice: 'phone.fill', video: 'video.fill', screen: 'rectangle.on.rectangle', search: 'magnifyingglass' };

// Present above the whole inbox, even when launched from a virtualized
// transcript cell or the narrow history column of a split window.
export function CallChooser({ request, close }: { request: CallPrompt; close: () => void }) {
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const { peer, roster } = request;
  const { title, options, error, select } = useCallPrompt(request, !!CallVideo, close);
  const buttons = useRef<(View | null)[]>([]);
  useLayoutEffect(() => {
    const prior = TextInput.State.currentlyFocusedInput();
    // A second Return must never start a call by default.
    focusMacControl(buttons.current[0]);
    return () => prior?.focus();
  }, []);
  function keyboard(index: number): Pick<ViewProps, 'keyDownEvents' | 'onKeyDown'> & { ref: React.Ref<View> } {
    return {
      ref: node => { buttons.current[index] = node; },
      keyDownEvents: [{ key: 'Tab' }, { key: 'Tab', shiftKey: true }, { key: 'ArrowUp' }, { key: 'ArrowDown' }],
      onKeyDown: e => {
        const { key, shiftKey } = e.nativeEvent;
        if (key !== 'Tab' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
        e.preventDefault();
        const count = options.length + 1;
        const direction = key === 'ArrowUp' || shiftKey ? -1 : 1;
        focusMacControl(buttons.current[(index + direction + count) % count]);
      },
    };
  }
  return <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, s.center,
    { backgroundColor: '#0005', paddingHorizontal: 12, paddingTop: top + 12, paddingBottom: 12 }]}>
    <MacPressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={close}/>
    <View style={{ width: '100%', maxWidth: 338, maxHeight: '100%', backgroundColor: c.panel,
      borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: c.line, padding: 14, gap: 12 }}>
      <View style={[s.row, { paddingLeft: 4 }]}>
        <Text accessibilityRole="header" style={[s.name, s.fill, { color: c.text, fontSize: 16 }]}>{title}</Text>
        <MacPressable {...keyboard(0)} focusable accessibilityRole="button" accessibilityLabel="Cancel"
          highlight={c.selection} onPress={close}
          style={[s.center, { width: 28, height: 28, borderRadius: 14, backgroundColor: c.surface, cursor: 'pointer' }]}>
          <Glyph name="xmark" size={12} color={c.muted}/>
        </MacPressable>
      </View>
      <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled">
        <View style={[s.row, { gap: 12, paddingHorizontal: 4, paddingBottom: 14 }]}>
          <Avatar person={peer} size={44}/>
          <Text style={[s.name, s.fill, { color: c.text, fontSize: 15 }]} numberOfLines={2}>{peer.name}</Text>
        </View>
        {roster.map(({ person, name }) => <View key={person.id} style={[s.row, { marginBottom: 8, marginLeft: 6 }]}>
          <Avatar person={person} size={28}/><Text style={[s.fill, { color: c.text }]} numberOfLines={1}>{name}</Text>
        </View>)}
        <View style={{ backgroundColor: c.surface, borderRadius: 14, overflow: 'hidden' }}>
          {options.map(({ kind, title }, i) =>
            <MacPressable {...keyboard(i + 1)} key={kind} focusable accessibilityRole="button" accessibilityLabel={title}
              accessibilityHint={kind === 'screen' ? shareCaption : undefined} highlight={c.selection}
              onPress={() => select(kind)} style={({ pressed }) => [s.row, { gap: 12, paddingHorizontal: 14,
                cursor: 'pointer', opacity: pressed ? 0.65 : 1 }]}>
              <Glyph name={symbols[kind]} size={18} color={c.primary}/>
              <View style={[s.fill, { minHeight: 46, paddingVertical: 10, justifyContent: 'center', gap: 3,
                borderTopColor: c.line, borderTopWidth: i ? StyleSheet.hairlineWidth : 0 }]}>
                <Text style={[s.name, { color: c.text }]}>{title}</Text>
                {kind === 'screen' && <Text style={[s.note, { color: c.muted }]}>{shareCaption}</Text>}
              </View>
            </MacPressable>)}
        </View>
        {error && <Text accessibilityRole="alert" style={{ color: c.error, marginTop: 10, fontSize: 13 }}>{error}</Text>}
      </ScrollView>
    </View>
  </View>;
}
