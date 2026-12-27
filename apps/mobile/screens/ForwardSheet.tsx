import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Clipboard, FlatList, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import Animated, { Easing, FadeInDown, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { colorsById } from '../appearance';
import { useChat } from '../chatContext';
import { createShareDelivery, forwardChoices, forwardPreview, forwardTargets, initialForwardOptions } from '../forwarding';
import { forwardMotion } from '../forwardMotion';
import { isLink, messageLinks } from '../links/messageLinks';
import { galleryKey } from '../mediaGallery';
import { PhotoPresentation } from '../MessagePhoto';
import type { Message, Person } from '../model';
import { useDeferredSendHaptic } from './haptics';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';
import { Avatar, ControlSurface, noScrollIndicators } from './ui';

const ios = Platform.OS === 'ios';
const edge = ios ? 10 : 0;
const reveal = FadeInDown.duration(165).withInitialValues({ opacity: 0, transform: [{ translateY: 9 }] });

function Recipient({ person, columns, rowHeight, selected, done, disabled, toggle }: {
  person: Person; columns: number; rowHeight: number; selected: boolean; done: boolean; disabled: boolean; toggle: (id: string) => void;
}) {
  const { base, color, s } = useStyles();
  const reduceMotion = useReducedMotion();
  const checked = selected || done;
  const scale = useAnimatedStyle(() => {
    const target = checked ? 0.87 : 1;
    return { transform: [{ scale: reduceMotion ? target : withTiming(target, { duration: checked ? 200 : 400 }) }] };
  });
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={done ? `${person.name}, forwarded` : person.name}
    accessibilityState={{ checked, disabled: done || disabled }} disabled={done || disabled}
    onPress={() => toggle(person.id)} android_ripple={{ color: color.selection }}
    style={({ pressed }) => [s.tile, { width: `${100 / columns}%`, height: rowHeight }, (pressed || done) && base.pressed]}>
    <View>
      <Animated.View style={scale}><Avatar person={person} size={56} /></Animated.View>
      {checked && <>
        <View style={s.ring} />
        <View style={s.check}><SymbolView name="checkmark" size={12} weight="bold" tintColor={color.onPrimary} /></View>
      </>}
    </View>
    <Text style={[s.name, checked && s.selected]} numberOfLines={2}>{done ? 'Sent' : person.name}</Text>
  </Pressable>;
}

export function ForwardSheet({ messages, close: finish }: {
  messages: readonly Message[];
  close: (confirmation?: string, forwarded?: boolean) => void;
}) {
  const chat = useChat();
  const { base, color, s } = useStyles();
  const { paddingLeft, paddingRight, paddingTop, bottom } = useScreen();
  const { width, fontScale } = useWindowDimensions();
  const panelWidth = Math.min(520, width - paddingLeft - paddingRight - edge * 2);
  const columns = Math.max(2, Math.floor((panelWidth - 16) / Math.max(72, fontScale * 66)));
  // Reserve two lines even in rows of short names so the fourth row stays offscreen.
  const rowHeight = 56 + 2 * 7 + 5 + 2 * Math.ceil(15 * fontScale);
  const reduceMotion = useReducedMotion();
  const [deliver] = useState(createShareDelivery);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const grid = useRef<FlatList<Person>>(null);
  useLayoutEffect(() => {
    if (search) grid.current?.scrollToOffset({ offset: 0, animated: false });
  }, [search, query]);
  const [comment, setComment] = useState('');
  const [options, setOptions] = useState(() => initialForwardOptions(messages, chat.hideSenderByDefault));
  const [expanded, setExpanded] = useState(false);
  const [selection, select] = useState<string[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  // A native modal slide would sweep the entire dimmer across the chat.
  // Keep it fixed and translate only the sheet by its own height plus inset.
  const inset = ios ? Math.max(bottom, edge) : 0;
  const progress = useSharedValue(0);
  const dimmer = useAnimatedStyle(() => ({ opacity: progress.value }));
  const sheet = useAnimatedStyle(() => {
    const offset = 1 - progress.value;
    // Android can draw before the modal resolves percentage transforms.
    return { opacity: Math.min(1, progress.value * 5),
      transform: [{ translateY: `${offset * 100}%` }, { translateY: offset * inset }] };
  });
  const [closing, setClosing] = useState(false);
  function show() {
    if (submitting.current) return;
    progress.set(reduceMotion ? 1 : withTiming(1, { duration: 320, easing: Easing.out(Easing.cubic) }));
  }
  function close(confirmation?: string, forwarded?: boolean) {
    submitting.current = true;
    Keyboard.dismiss();
    if (reduceMotion) return finish(confirmation, forwarded);
    setClosing(true);
    progress.set(withTiming(0, { duration: 240, easing: Easing.inOut(Easing.quad) }, done => {
      if (done) scheduleOnRN(finish, confirmation, forwarded);
    }));
  }
  const prepareHaptic = useDeferredSendHaptic();
  const { contacts, account, messages: recent } = chat;
  const targets = useMemo(() => forwardTargets({ contacts, account, messages: recent }, ''), [contacts, account, recent]);
  const term = query.trim().toLocaleLowerCase();
  const visible = term ? targets.filter(p => p.name.toLocaleLowerCase().includes(term)) : targets;
  const chosen = targets.filter(p => selection.includes(p.id));
  const destination = chosen.length === 1 ? chosen[0].name : `${chosen.length} chats`;
  const first = messages[0];
  const motion = useMemo(() => forwardMotion(messages), [messages]);
  const photo = useContext(PhotoPresentation)?.photos.get(galleryKey(first));
  const { title, attribution: byline, preview: snippet } = useMemo(() => forwardPreview({ account, contacts }, messages, options),
    [account, contacts, messages, options]);

  const copyText = messages.length === 1 && !first.image && !first.attachment && first.body.trim() ? first.body : '';
  const link = useMemo(() => {
    const parts = messageLinks(copyText.trim());
    return parts.length === 1 && isLink(parts[0]);
  }, [copyText]);

  function copy() {
    if (submitting.current) return;
    try {
      Clipboard.setString(link ? copyText.trim() : copyText);
    } catch {
      setError('Couldn’t copy. Try again.');
      return;
    }
    close(!ios && Number(Platform.Version) >= 33 ? undefined : link ? 'Link copied' : 'Text copied');
  }

  function endSearch() {
    Keyboard.dismiss();
    setSearch(false);
    setQuery('');
  }

  function dismiss() {
    if (submitting.current) return;
    if (search) return endSearch();
    if (expanded) return setExpanded(false);
    close();
  }

  function toggle(id: string) {
    if (submitting.current || sent.includes(id)) return;
    endSearch();
    setExpanded(false);
    setError('');
    select(ids => ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id]);
  }

  async function submit() {
    if (!chosen.length || submitting.current) return;
    const tap = prepareHaptic();
    submitting.current = true;
    Keyboard.dismiss();
    setExpanded(false);
    setSending(true);
    setError('');
    const delivered = [...sent];
    const failed: string[] = [];
    let problem = '';
    // A single recipient may expand into several album operations. Avoid
    // flooding the node and never replay a successful destination on retry.
    for (const peer of chosen) {
      try {
        await deliver(chat, messages, peer.id, options, comment);
        delivered.push(peer.id);
      } catch (reason) {
        failed.push(peer.id);
        problem ||= reason instanceof Error ? reason.message : 'Couldn’t forward. Try again.';
      }
    }
    if (!failed.length) {
      tap();
      close(delivered.length === 1 ? `Forwarded to ${chosen[0].name}` : `Forwarded to ${delivered.length} chats`, true);
      return;
    }
    setSent(delivered);
    select(failed);
    setError(problem);
    submitting.current = false;
    setSending(false);
  }

  return <Modal transparent presentationStyle="overFullScreen" statusBarTranslucent navigationBarTranslucent
    animationType="none" onShow={show} onRequestClose={dismiss}>
    <Animated.View style={[s.scrim, dimmer]}>
      <Pressable accessible={false} disabled={sending || closing} style={s.fill} onPress={dismiss} />
    </Animated.View>
    <KeyboardAvoidingView pointerEvents="box-none" behavior="padding" style={s.fill}>
      <View pointerEvents="box-none" style={[s.frame, { paddingTop: paddingTop + 6,
        paddingLeft: paddingLeft + edge, paddingRight: paddingRight + edge, paddingBottom: inset }]}>
        <Animated.View accessibilityViewIsModal onAccessibilityEscape={dismiss} pointerEvents={closing ? 'none' : 'auto'}
          style={[s.panel, { paddingBottom: ios ? 12 : Math.max(bottom, 14) }, sheet]}>
          {ios && <ControlSurface radius={30} tint={color.background + 'B3'} fallback={color.background} />}
          <View style={s.header}>
            {search ? <>
              <View style={s.search}>
                <SymbolView name="magnifyingglass" size={18} tintColor={color.muted} />
                <TextInput autoFocus accessibilityLabel="Search chats" placeholder="Search" placeholderTextColor={color.muted}
                  autoCorrect={false} autoCapitalize="none" returnKeyType="search" clearButtonMode="while-editing"
                  style={s.input} value={query} onChangeText={setQuery} />
              </View>
              <Pressable accessibilityRole="button" onPress={endSearch} style={({ pressed }) => [s.cancel, pressed && base.pressed]}>
                <Text style={s.actionText}>Cancel</Text>
              </Pressable>
            </> : <>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" disabled={sending}
                onPress={() => { if (!submitting.current) close(); }} style={({ pressed }) => [s.icon, pressed && base.pressed]}>
                <SymbolView name="xmark" size={19} weight="semibold" tintColor={color.text} />
              </Pressable>
              <Text accessibilityRole="header" style={s.title} numberOfLines={1}>
                {chosen.length ? `Forward to ${destination}` : title}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Search chats" disabled={sending}
                onPress={() => { setExpanded(false); setSearch(true); }}
                style={({ pressed }) => [s.icon, pressed && base.pressed]}>
                <SymbolView name="magnifyingglass" size={21} weight="medium" tintColor={color.text} />
              </Pressable>
            </>}
          </View>
          <FlatList {...noScrollIndicators} ref={grid} key={columns} numColumns={columns} data={visible} keyExtractor={item => item.id}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={[s.list, { maxHeight: 3 * rowHeight }]}
            ListEmptyComponent={<Text style={[base.copy, s.empty]}>No matching chats</Text>}
            renderItem={({ item }) => <Recipient person={item} columns={columns} rowHeight={rowHeight} selected={selection.includes(item.id)}
              done={sent.includes(item.id)} disabled={sending} toggle={toggle} />} />
          {!search && !!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          {!search && !chosen.length && !!copyText && <Pressable accessibilityRole="button" onPress={copy}
            style={({ pressed }) => [s.copy, pressed && base.pressed]}>
            <SymbolView name={link ? 'link' : 'doc.on.doc'} size={18} tintColor={color.primary} />
            <Text style={s.actionText}>{link ? 'Copy Link' : 'Copy Text'}</Text>
          </Pressable>}
          {!search && chosen.length > 0 && <Animated.View entering={reduceMotion ? undefined : reveal} style={s.footer}>
            {expanded && <Animated.View entering={reduceMotion ? undefined : reveal} style={s.options}>
              <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled">
                {forwardChoices(messages, options).map(({ label, next }) => (
                  <Pressable key={label} accessibilityRole="button" disabled={sending}
                    onPress={() => { setOptions(next); setExpanded(false); setError(''); }}
                    style={({ pressed }) => [s.option, pressed && base.pressed]}>
                    <Text style={s.actionText}>{label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </Animated.View>}
            <Pressable accessibilityRole="button"
              accessibilityLabel={['Forwarding options', motion?.description, byline, snippet].filter(Boolean).join('. ')}
              accessibilityState={{ expanded, disabled: sending }} disabled={sending}
              onPress={() => { Keyboard.dismiss(); setExpanded(open => !open); }}
              style={({ pressed }) => [s.preview, pressed && base.pressed]}>
              {first.image && !first.image.kind && photo && <Image source={{ uri: photo }} style={s.thumbnail} />}
              <View style={s.fill}>
                <Text style={s.byline} numberOfLines={1}>{byline}</Text>
                <Text style={s.body} numberOfLines={1}>{snippet}</Text>
              </View>
              {motion && <View style={s.motion}>
                <SymbolView name="livephoto" size={17} tintColor={color.primary} />
                <Text style={s.byline}>{motion.label}</Text>
              </View>}
              <SymbolView name={expanded ? 'chevron.down' : 'ellipsis'} size={19} tintColor={color.primary} />
            </Pressable>
            <View style={s.bar}>
              <TextInput {...noScrollIndicators} multiline accessibilityLabel="Add a comment" placeholder="Add a comment…"
                placeholderTextColor={color.muted} style={[s.input, s.comment]} editable={!sending}
                value={comment} onChangeText={setComment} onFocus={() => setExpanded(false)} />
              <Pressable accessibilityRole="button" accessibilityLabel={`Send to ${destination}`}
                accessibilityState={{ busy: sending, disabled: sending }} disabled={sending} onPress={submit}
                style={({ pressed }) => [s.send, pressed && base.pressed]}>
                {sending ? <ActivityIndicator color={color.onPrimary} /> : <>
                  <SymbolView name={ios ? 'arrow.up' : 'arrowshape.turn.up.right.fill'} size={21} weight="bold" tintColor={color.onPrimary} />
                  {chosen.length > 1 && <Text style={s.count}>{chosen.length}</Text>}
                </>}
              </Pressable>
            </View>
          </Animated.View>}
        </Animated.View>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  fill: { flex: 1 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colorsById.mocha.panel + '66' },
  frame: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  panel: { width: '100%', maxWidth: 520, maxHeight: '100%', paddingTop: 8,
    ...(ios ? { borderRadius: 30 } : { borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: color.background }) },
  header: { ...base.bar, minHeight: actionSize, paddingHorizontal: 10, marginBottom: 8 },
  title: { ...base.title, flex: 1, textAlign: 'center' },
  icon: { ...base.action, backgroundColor: ios ? color.surface + '99' : undefined },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12,
    borderRadius: actionSize / 2, backgroundColor: color.surface },
  input: { flex: 1, color: color.text, fontSize: 16, minHeight: actionSize, padding: 0 },
  cancel: { minHeight: actionSize, justifyContent: 'center', paddingRight: 4 },
  list: { marginHorizontal: 8, flexGrow: 0, flexShrink: 1 },
  empty: { textAlign: 'center', padding: 24 },
  tile: { alignItems: 'center', paddingHorizontal: 2, paddingVertical: 7, gap: 5, borderRadius: 16, overflow: 'hidden' },
  name: { color: color.text, fontSize: 12, lineHeight: 15, textAlign: 'center' },
  selected: { color: color.primary },
  ring: { ...StyleSheet.absoluteFill, borderRadius: 28, borderWidth: 2, borderColor: color.primary },
  check: { ...base.center, position: 'absolute', bottom: -1, right: -2, borderRadius: 11, width: 22, height: 22,
    backgroundColor: color.primary, borderColor: color.background, borderWidth: 2 },
  copy: { ...base.center, flexDirection: 'row', gap: 8, marginHorizontal: 12, marginTop: 6, minHeight: actionSize,
    backgroundColor: ios ? color.surface + 'A6' : color.selection, borderRadius: actionSize / 2 },
  footer: { paddingHorizontal: 12, paddingTop: 6, gap: 8 },
  options: { backgroundColor: color.surface, borderRadius: 18, maxHeight: 120 },
  option: { justifyContent: 'center', minHeight: actionSize, paddingHorizontal: 16 },
  actionText: { ...base.copy, color: color.primary, fontWeight: '600' },
  error: { ...base.note, color: color.error, paddingHorizontal: 16, paddingVertical: 4 },
  preview: { minHeight: 50, paddingHorizontal: 14, paddingVertical: 6, flexDirection: 'row', gap: 9,
    alignItems: 'center', borderRadius: 18, backgroundColor: ios ? color.surface + 'A6' : color.surface },
  thumbnail: { width: 36, height: 36, borderRadius: 8, marginLeft: -6 },
  motion: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  byline: { ...base.note, color: color.primary, fontWeight: '600' },
  body: { ...base.copy, color: color.text },
  bar: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  comment: { borderRadius: actionSize / 2, paddingHorizontal: 15, paddingVertical: 11,
    backgroundColor: color.surface, maxHeight: 100, textAlignVertical: 'center' },
  send: { ...base.center, flexDirection: 'row', gap: 4, backgroundColor: color.primary, minWidth: actionSize,
    height: actionSize, paddingHorizontal: 11, borderRadius: ios ? actionSize / 2 : 16 },
  count: { ...base.title, color: color.onPrimary },
}));
