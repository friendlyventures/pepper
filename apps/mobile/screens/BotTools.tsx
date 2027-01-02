import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  AccessibilityInfo, ActivityIndicator, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { colorsById } from '../appearance';
import { useBotAppKit } from '../botAppKit';
import { linkHost } from '../botBlock';
import type { BotConversation, BotView } from '../botUi';
import { maxColumn } from '../conversationLayout';
import { openLink } from '../links/MessageText';
import { showAlert } from '../showAlert';
import { BotBlocks } from './BotBlocks';
import { Sheet, useScreen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { IconButton, noScrollIndicators } from './ui';

export type MobileBotKit = ReturnType<typeof useMobileBotKit>;
type Tools = { kit: MobileBotKit; view: BotView };

// UIKit menus and alerts don't suspend the route. Pause visible-read
// receipts underneath them while retaining the current visit and form.
export function useMobileBotKit(bot: BotConversation | undefined, view: BotView | undefined,
  options: Parameters<typeof useBotAppKit>[2]) {
  type Overlay = 'tabs' | 'menu' | 'alert';
  const [panel, setPanel] = useState<{ owner?: string; kind: Overlay }>();
  const overlay = panel?.owner === view?.id ? panel?.kind : undefined;
  function setOverlay(kind: Overlay | undefined) {
    if (kind) setPanel({ owner: view?.id, kind });
    else setPanel(previous => previous?.owner === view?.id ? undefined : previous);
  }
  const kit = useBotAppKit(bot, view, { ...options, covered: options.covered || !!overlay });
  // A synced removal can unmount the native control without a dismiss callback.
  if ((panel && !overlay) || (overlay === 'menu' && !kit.menu.length && (!view?.canApprove || view.appOnly)) ||
    (overlay === 'tabs' && !bot?.approvals.length && (bot?.tabs.length ?? 0) < 2)) setPanel(undefined);
  function open(url: string) {
    setOverlay('alert');
    openBotLink(url, () => setOverlay(undefined));
  }
  return { ...kit, overlay, setOverlay, open };
}

export function openBotLink(url: string, onDismiss?: () => void) {
  const host = linkHost(url);
  if (!host) return onDismiss?.();
  openLink({ href: url, host, text: url, destination: host }, onDismiss);
}

// Bot labels never participate in routing. A system command is a separate
// choice with its own Pepper confirmation, even if a bot reuses its label.
export function BotMenu({ kit, view, remove, tab }: Tools & { remove?: () => void; tab?: boolean }) {
  const { base, color, s } = useStyles();
  const { bottom, paddingTop, paddingLeft, paddingRight } = useScreen();
  const { width, height, fontScale } = useWindowDimensions();
  const anchor = useRef<React.ComponentRef<typeof View>>(null);
  const [edge, setEdge] = useState({ x: width, y: paddingTop });
  const { menu } = kit;
  if (!menu.length && !remove) return null;
  const label = remove ? 'Tab options' : 'App menu';
  const available = width - paddingLeft - paddingRight - 24;
  const size = Math.max(1, Math.min(available, 288 * Math.max(1, fontScale)));
  const left = Math.max(paddingLeft + 12, Math.min(edge.x - size, width - paddingRight - size - 12));
  const end = height - Math.max(12, bottom);
  const top = Math.max(12, paddingTop, Math.min(edge.y + 4, end - 228));
  function dismiss() { kit.setOverlay(undefined); }
  function show() {
    Keyboard.dismiss();
    anchor.current?.measureInWindow((x, y, w, h) => {
      if (!anchor.current) return;
      setEdge({ x: x + w, y: y + h });
      kit.setOverlay('menu');
    });
  }
  // The app supplies the order. Separate forms, pages and confirmed
  // actions by their capabilities, without interpreting app text or IDs.
  const group = (item: typeof menu[number]) => 'blocks' in item ? 'page'
    : item.destructive || item.confirm ? 'confirm' : item.prompt ? 'prompt' : 'action';
  return <View ref={anchor} collapsable={false}>
    {tab ? <Pressable accessibilityRole="button" style={base.action} accessibilityLabel={label}
      testID="bot-menu" disabled={kit.menuDisabled} onPress={show}>
      <SymbolView name="ellipsis" size={20} tintColor={color.primary} />
    </Pressable> : <IconButton name="ellipsis" label={label} testID="bot-menu" disabled={kit.menuDisabled} onPress={show} />}
    {kit.overlay === 'menu' && <Modal transparent animationType="none" onRequestClose={dismiss}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: colorsById.mocha.background + '40' }]} onAccessibilityEscape={dismiss}>
        <Pressable accessibilityLabel="Dismiss" accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={dismiss} />
        <View style={[s.choices, { top, left, width: size, maxHeight: Math.max(1, end - top) }]}>
          <View style={s.publisher}>
            <Text style={s.context} numberOfLines={1}>{view.title || view.botName}</Text>
            {!!view.title && view.title !== view.botName && <Text style={s.source} numberOfLines={1}>{view.botName}</Text>}
          </View>
          <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled" bounces={false} style={{ flexShrink: 1 }}>
            {menu.map((item, i) => <Pressable key={JSON.stringify([i, item.label])} accessibilityRole="button"
              style={({ pressed }) => [s.choice, (!i || group(item) !== group(menu[i - 1])) && s.divider,
                pressed && { backgroundColor: color.selection }]}
              onPress={() => { dismiss(); kit.choose(item); }}>
              <Text style={[s.choiceText, 'destructive' in item && item.destructive && s.error]}>{item.label}</Text>
              {'blocks' in item ? <SymbolView name="chevron.right" size={14} tintColor={color.muted} />
                : item.prompt ? <SymbolView name="pencil" size={16} tintColor={color.muted} /> : null}
            </Pressable>)}
            {remove && <Pressable accessibilityRole="button" onPress={() => { dismiss(); remove(); }}
              style={({ pressed }) => [s.choice, s.divider, pressed && { backgroundColor: color.selection }]}>
              <Text style={[s.choiceText, s.error]}>Remove tab</Text>
            </Pressable>}
          </ScrollView>
        </View>
      </View>
    </Modal>}
  </View>;
}

function BotDialog({ kit, view }: Tools) {
  const { base, s, color } = useStyles();
  const { paddingLeft, paddingRight, paddingTop, bottom } = useScreen();
  const { prompt, confirmation, close, pending } = kit;
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const disabled = kit.disabled || (prompt && !prompt.allowEmpty && !kit.draft.trim());
  function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    kit.submit();
  }
  return <Modal transparent animationType="fade" onRequestClose={close} onShow={() => input.current?.focus()}>
    <KeyboardAvoidingView style={[s.backdrop, { paddingLeft, paddingRight }]} behavior="padding">
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={StyleSheet.absoluteFill} disabled={pending} onPress={close} />
      <View style={[s.dialog, { marginTop: paddingTop, marginBottom: bottom }]} accessibilityViewIsModal onAccessibilityEscape={close}>
        <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled" contentContainerStyle={s.form}>
          <Text style={base.note}>Bot · {view.botName}</Text>
          <Text accessibilityRole="header" style={s.title}>{prompt?.title ?? confirmation?.label}</Text>
          {prompt ? <>
            <Text style={s.field}>{prompt.label}</Text>
            <TextInput ref={input} testID="bot-prompt" accessibilityLabel={prompt.label} value={kit.draft} selectTextOnFocus={prompt.value !== undefined}
              editable={!pending && !kit.waiting} onChangeText={kit.setDraft} placeholder={prompt.placeholder} placeholderTextColor={color.muted}
              style={s.input} autoCorrect={false} autoCapitalize="none" autoComplete="off" importantForAutofill="no"
              returnKeyType="done" onSubmitEditing={submit} />
          </> : <Text style={base.copy}>{confirmation?.confirm}</Text>}
          {!!kit.error && <Text accessibilityRole="alert" style={s.error}>{kit.error}</Text>}
          <View style={s.commands}>
            <Pressable accessibilityRole="button" disabled={pending} style={s.command} onPress={close}>
              <Text style={s.cancel}>{kit.waiting ? 'Close' : 'Cancel'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled, busy: pending }}
              onPress={submit} style={[s.command, s.primary, confirmation?.destructive && s.danger, disabled && base.pressed]}>
              {pending ? <ActivityIndicator color={color.onPrimary} /> :
                <Text style={s.submit}>{prompt?.submit ?? confirmation?.label}</Text>}
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

function Toast({ kit, view }: Tools) {
  const { s } = useStyles();
  const { bottom } = useScreen();
  const message = view.botName + ' · ' + kit.feedback?.text;
  const dismiss = useEffectEvent(() => kit.dismissFeedback());
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
    const timer = setTimeout(() => dismiss(), 4000);
    return () => clearTimeout(timer);
  }, [message]);
  return <Animated.View pointerEvents="none" style={[s.toast, { bottom: bottom + (view.blocks[0]?.type === 'quickAdd' ? 72 : 16) }]}
    entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)}>
    <Text style={s.notice}>{message}</Text>
  </Animated.View>;
}

export function BotPanels({ kit, view }: Tools) {
  const { base, s } = useStyles();
  const { sheet, feedback, prompt, confirmation } = kit;
  const present = useEffectEvent(() => {
    if (kit.feedback?.kind !== 'alert') return;
    kit.setOverlay('alert');
    const done = () => kit.setOverlay(undefined);
    showAlert('Bot · ' + view.botName, kit.feedback.text, [{ text: 'OK', onPress: done }], { onDismiss: done });
    kit.dismissFeedback();
  });
  useEffect(() => {
    if (feedback?.kind !== 'alert') return;
    // UIKit must finish dismissing a submitted prompt before presenting
    // its alert. A departing tab cancels the presentation entirely.
    const timer = setTimeout(() => present(), Platform.OS === 'ios' ? 400 : 0);
    return () => clearTimeout(timer);
  }, [feedback?.kind, feedback?.requestId]);
  const toast = feedback?.kind === 'toast' && <Toast key={feedback.requestId} kit={kit} view={view} />;
  if (sheet) return <Sheet title={sheet.label} close={kit.close} pending={kit.pending}>
    <ScrollView {...noScrollIndicators} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      contentContainerStyle={s.page} keyboardDismissMode="on-drag">
      <Text style={base.note}>Bot · {view.botName}</Text>
      {!!kit.error && <Text accessibilityRole="alert" style={s.error}>{kit.error}</Text>}
      <BotBlocks key={sheet.label} blocks={sheet.blocks} packs={kit.packs} seenCursor={kit.seenCursor} onAction={kit.invoke} onLink={openBotLink}
        pending={kit.pending} disabled={kit.disabled} />
    </ScrollView>
    {toast}
  </Sheet>;
  if (prompt || confirmation) return <BotDialog kit={kit} view={view} />;
  return <>{toast}</>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  page: { padding: 16, paddingBottom: 48, gap: 14, maxWidth: maxColumn, width: '100%', alignSelf: 'center' },
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colorsById.mocha.background + '80' },
  choices: { position: 'absolute', backgroundColor: color.background, borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, overflow: 'hidden' },
  publisher: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 13, gap: 8 },
  context: { flex: 1, color: color.text, fontSize: 16, fontWeight: '600' },
  source: { maxWidth: '40%', color: color.muted, fontSize: 14 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: Platform.OS === 'android' ? 48 : 44,
    paddingHorizontal: 16, paddingVertical: 9 },
  choiceText: { flex: 1, color: color.text, fontSize: 16 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  dialog: { width: '92%', maxWidth: 380, flexShrink: 1, backgroundColor: color.surface, borderRadius: 26, overflow: 'hidden' },
  form: { padding: 20, gap: 10 },
  title: { ...base.title, fontSize: 21, letterSpacing: -0.4 },
  field: { ...base.copy, color: color.text, marginTop: 4 },
  input: { ...base.title, fontWeight: '400', backgroundColor: color.background, paddingHorizontal: 13, minHeight: 48, borderRadius: 14 },
  commands: { marginTop: 6, gap: 8, flexDirection: 'row', flexWrap: 'wrap' },
  command: { ...base.center, minHeight: 46, flexGrow: 1, maxWidth: '100%', padding: 10, borderRadius: 24 },
  primary: { backgroundColor: color.primary },
  danger: { backgroundColor: color.error },
  cancel: { ...base.title, color: color.primary },
  submit: { ...base.title, color: color.onPrimary, textAlign: 'center' },
  error: { ...base.copy, color: color.error },
  toast: { position: 'absolute', alignSelf: 'center', maxWidth: '94%', paddingVertical: 12, paddingHorizontal: 18,
    borderRadius: 22, backgroundColor: color.text },
  notice: { ...base.copy, color: color.background, fontWeight: '600' },
}));
