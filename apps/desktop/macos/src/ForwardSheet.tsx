import React, { useContext, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Clipboard, Easing, FlatList, StyleSheet, Text, type TextInput, View } from 'react-native';

import { recipientColumns, useForwardPicker } from '../../shared/useForwardPicker';
import { ForwardPreviewIcon } from '../../shared/ForwardPreviewIcon';
import { type Message, type Person } from '../../../mobile/model';
import { Glass } from './Glass';
import { Avatar, Button, Field, Glyph, MacPressable, OverlayScroller, s, TitleBarHeight, useColors } from './ui';

const rowHeight = 94;
const arrows = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].map(key => ({
  key, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false,
}));
const verticalArrows = arrows.slice(0, 2);

function Recipient({ person, checked, done, busy, reduced, highlighted, columns, toggle }: {
  person: Person; checked: boolean; done: boolean; busy: boolean; reduced: boolean;
  highlighted: boolean; columns: number; toggle: (person: Person) => void;
}) {
  const c = useColors();
  const selected = checked || done;
  const disabled = busy || done;
  const [scale] = useState(() => new Animated.Value(selected ? 0.87 : 1));
  const previous = useRef(selected);
  useLayoutEffect(() => {
    const animate = previous.current !== selected && !reduced;
    previous.current = selected;
    const target = selected ? 0.87 : 1;
    if (!animate) return scale.setValue(target);
    const animation = Animated.timing(scale, {
      toValue: target, duration: selected ? 200 : 400, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [scale, selected, reduced]);

  return <MacPressable disabled={disabled} focusable={!disabled} onPress={() => toggle(person)}
    accessibilityRole="checkbox" accessibilityLabel={done ? 'Forwarded to ' + person.name : person.name}
    accessibilityState={{ checked: selected, disabled }} highlight={c.surface}
    style={{ width: `${100 / columns}%`, height: rowHeight, alignItems: 'center', padding: 4, gap: 4,
      borderRadius: 12, cursor: disabled ? 'auto' : 'pointer', opacity: done ? 0.55 : 1,
      backgroundColor: highlighted ? c.selection : undefined }}>
    <View pointerEvents="none">
      <Animated.View style={{ transform: [{ scale }] }}><Avatar person={person} size={52} /></Animated.View>
      {selected && <View style={[StyleSheet.absoluteFill, { borderWidth: 2, borderRadius: 26, borderColor: c.primary }]} />}
      {(selected || person.group) && <View style={[s.center, { position: 'absolute', bottom: -1, right: -2,
        width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: c.panel,
        backgroundColor: selected ? c.primary : c.surface }]}>
        <Glyph name={selected ? 'checkmark' : 'person.2.fill'} color={selected ? c.onPrimary : c.text} size={12} />
      </View>}
    </View>
    <Text numberOfLines={2} style={[s.note, { textAlign: 'center', color: selected ? c.primary : c.text,
      fontWeight: '500', lineHeight: 15 }]}>{person.name}</Text>
  </MacPressable>;
}

const previewSymbols = { photo: 'photo', play: 'play.rectangle', attachment: 'paperclip', forward: 'arrowshape.turn.up.right.fill' };

export function ForwardSheet({ messages, close, reduced, dismiss }: {
  messages: readonly Message[]; close: (confirmation?: string, sent?: boolean) => void;
  reduced: boolean; dismiss: React.Ref<() => void>;
}) {
  const { rows, recipients, first, title, attribution, preview, motion, previewLabel, canSubmit, copy, link, sent, busy, error,
    highlight, highlightTarget, keyboardMatch, moveTarget, query, changeQuery: searchFor, comment, setComment,
    expanded, setExpanded, selected, toggleRecipient,
    submit, clearSelection, choices, dismiss: cancel } = useForwardPicker(messages, notice => close(notice, !!notice));
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const search = useRef<TextInput>(null);
  const list = useRef<FlatList<Person>>(null);
  const [columns, setColumns] = useState(4);
  const [opacity] = useState(() => new Animated.Value(reduced ? 1 : 0));
  useLayoutEffect(() => {
    if (reduced) return opacity.setValue(1);
    const animation = Animated.timing(opacity, {
      toValue: 1, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [opacity, reduced]);
  useImperativeHandle(dismiss, () => () => {
    if (expanded) setExpanded(false);
    else cancel();
  });

  function changeQuery(value: string) {
    searchFor(value);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }
  function toggle(person: Person, clearSearch = !!query) {
    toggleRecipient(person);
    if (clearSearch) {
      changeQuery('');
      search.current?.focus();
    }
  }
  function navigate(key: string) {
    const next = moveTarget(key, columns);
    if (next === undefined) return;
    // A multi-column FlatList virtualizes rows, not individual recipients.
    list.current?.scrollToIndex({ index: Math.floor(next / columns), animated: false, viewPosition: 0.5 });
  }

  return <Animated.View accessibilityViewIsModal style={[StyleSheet.absoluteFill, s.center,
    { opacity, top, padding: 10, backgroundColor: '#00000055' }]}>
    <MacPressable focusable={false} accessibilityLabel="Cancel forwarding" disabled={busy}
      style={StyleSheet.absoluteFill} onPress={cancel} />
    <Glass radius={22} style={{ width: '100%', maxWidth: 424, height: '100%', maxHeight: 474,
      padding: 12, gap: 7 }}>
      <View style={s.row}>
        <Text numberOfLines={1} style={[s.fill, { fontSize: 16, fontWeight: '600', color: c.text, paddingLeft: 6 }]}>
          {recipients.length ? recipients.map(p => p.name).join(', ') : title}
        </Text>
        {!!recipients.length && <Button label="Clear selection" disabled={busy}
          onPress={() => { clearSelection(); highlightTarget(); }} style={{ width: 26, paddingHorizontal: 0 }}>
          <Glyph name="xmark.circle.fill" color={c.muted} size={15} />
        </Button>}
        <Button label="Cancel" disabled={busy} onPress={cancel} />
      </View>
      <Field ref={search} placeholder="Search chats" autoFocus editable={!busy} value={query} onChangeText={changeQuery}
        onBlur={() => highlightTarget()}
        keyDownEvents={query ? verticalArrows : arrows} onKeyDown={({ nativeEvent: e }) => {
          if (!e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey) navigate(e.key);
        }}
        submitBehavior="submit" onSubmitEditing={({ nativeEvent }) => {
          const term = nativeEvent.text ?? query;
          const match = keyboardMatch(term);
          if (match) toggle(match, !!term);
          else search.current?.focus();
        }} />
      <View style={s.fill} onLayout={({ nativeEvent }) => setColumns(recipientColumns(nativeEvent.layout.width))}>
        <FlatList key={columns} numColumns={columns} ref={list} data={rows} style={s.fill} keyExtractor={p => p.id}
          showsVerticalScrollIndicator={false} ListFooterComponent={<OverlayScroller />}
          keyboardShouldPersistTaps="handled" getItemLayout={(_, i) => ({ index: i, offset: i * rowHeight, length: rowHeight })}
          ListEmptyComponent={<Text style={{ color: c.muted, textAlign: 'center', paddingTop: 10 }}>No matching chats</Text>}
          renderItem={({ item }) => <Recipient person={item} checked={selected.includes(item.id)} done={sent.includes(item.id)}
            busy={busy} reduced={reduced} highlighted={highlight === item.id} columns={columns} toggle={toggle} />} />
      </View>
      {!!error && !expanded && <Text accessibilityRole="alert" style={[s.note, { color: c.error }]}>{error}</Text>}
      <View style={{ backgroundColor: c.selection, borderRadius: 12, padding: 4 }}>
        {expanded && choices.map(({ label, choose }, index) =>
          <MacPressable key={label} accessibilityRole="button" accessibilityLabel={label} focusable highlight={c.surface}
            onPress={choose}
            style={[s.row, { height: 30, paddingHorizontal: 8, borderRadius: 8, cursor: 'pointer' }]}>
            <Glyph name={index === 0 ? 'person.crop.circle' : 'captions.bubble'} color={c.primary} />
            <Text style={{ color: c.text, fontSize: 13 }}>{label}</Text>
          </MacPressable>)}
        <MacPressable accessibilityRole="button" accessibilityLabel={previewLabel}
          accessibilityState={{ expanded, disabled: busy }} disabled={busy} focusable={!busy} highlight={c.surface}
          onPress={() => setExpanded(current => !current)}
          style={[s.row, { paddingHorizontal: 8, height: 38, borderRadius: 8, cursor: busy ? 'auto' : 'pointer' }]}>
          <ForwardPreviewIcon first={first} glyph={name => <Glyph name={previewSymbols[name]}
            color={name === 'photo' ? c.muted : c.primary} size={name === 'photo' ? 21 : 18} />} />
          <View pointerEvents="none" style={[s.fill, { gap: 2 }]}>
            <Text numberOfLines={1} style={[s.note, { color: c.primary, fontWeight: '600' }]}>{attribution}</Text>
            <Text numberOfLines={1} style={{ fontSize: 13, color: c.text }}>{preview}</Text>
          </View>
          {motion && <View pointerEvents="none" style={[s.row, { gap: 4 }]}>
            <Glyph name="livephoto" size={17} color={c.primary} />
            <Text style={[s.note, { color: c.primary, fontWeight: '600' }]}>{motion.label}</Text>
          </View>}
          <Glyph name={expanded ? 'chevron.down' : 'ellipsis.circle'} size={17} color={c.primary} />
        </MacPressable>
      </View>
      {recipients.length ? <View style={s.row}>
        <Field placeholder="Add a comment…" style={s.fill} value={comment} editable={!busy}
          onChangeText={setComment} onFocus={() => setExpanded(false)} />
        <Button label={busy ? 'Sending…' : 'Send (' + recipients.length + ')'}
          primary disabled={!canSubmit} onPress={submit} style={{ borderRadius: 15, minWidth: 80 }} />
      </View> : !!copy && <Button label={link ? 'Copy Link' : 'Copy Text'} onPress={() => {
        Clipboard.setString(copy);
        close(link ? 'Link copied' : 'Text copied');
      }} />}
    </Glass>
  </Animated.View>;
}
