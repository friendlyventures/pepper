import { shareText } from './shareSelection';
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, DeviceEventEmitter, findNodeHandle, ScrollView, StyleSheet, Text, View, type TextInput } from 'react-native';
import { linkHost } from '../../../mobile/botBlock';
import { BotBlocks } from '../../../mobile/screens/BotBlocks';
import { openLink } from '../../../mobile/links/MessageText';
import { type BotApp, useBotMenu } from '../../shared/useBotApp';
import { ComposeSheet, PanelHeader } from './PanelHeader';
import { Glass, GlassButton } from './Glass';
import { toolbarCircle } from './ChatToolbar';
import { Button, Field, focusMacControl, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

type Layer = { owner: symbol; body: React.ReactNode; close?: () => void };
const Host = createContext<React.Dispatch<React.SetStateAction<Layer | undefined>> | undefined>(undefined);

// Mount over both panes without moving the reader or taking its focus lease.
export function BotDialogHost({ children, dismiss }: {
  children: React.ReactNode; dismiss: React.RefObject<(() => void) | undefined>;
}) {
  const [layer, set] = useState<Layer>();
  useLayoutEffect(() => {
    dismiss.current = layer?.close;
    return () => { dismiss.current = undefined; };
  }, [layer, dismiss]);
  return <Host.Provider value={set}>
    <View style={s.fill} accessibilityElementsHidden={!!layer?.close} pointerEvents={layer?.close ? 'none' : 'auto'}>
      {children}
    </View>
    {layer?.body}
  </Host.Provider>;
}

type Props = { bot: BotApp };

function Notice({ text, docked }: { text: string; docked: boolean }) {
  const c = useColors();
  return <View pointerEvents="none" style={{ position: 'absolute', bottom: docked ? 72 : 18, left: 18, right: 18, alignItems: 'center' }}>
    <Text accessibilityRole="alert" style={{ maxWidth: 400, padding: 12, fontSize: 13, fontWeight: '600',
      borderRadius: 14, overflow: 'hidden', color: c.background, backgroundColor: c.text }}>{text}</Text>
  </View>;
}

function Panel({ bot, title, sheetKey }: Props & { title: string; sheetKey: string }) {
  const { kit, panel } = bot;
  const { pending, sheet, prompt, confirmation, disabled, draft, close } = kit;
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const field = useRef<TextInput>(null);
  const cancel = useRef<View>(null);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (prompt) {
        field.current?.focus();
        // RCTUITextField has a field editor but doesn't implement selectAll:.
        if (prompt.value !== undefined) field.current?.setSelection(0, prompt.value.length);
      } else focusMacControl(cancel.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [!!prompt, !!sheet]);
  useEffect(() => {
    if (kit.error && !pending) field.current?.focus();
  }, [kit.error, pending]);
  const error = !!kit.error && <Text accessibilityRole="alert" style={{ color: c.error, fontSize: 13, padding: 8 }}>{kit.error}</Text>;
  if (sheet) return <ComposeSheet close={close} animate={false} closing={false} onClosed={() => {}}>
    <PanelHeader title={sheet.label} disabled={pending} close={close} closeRef={cancel}/>
    <ScrollView style={s.fill} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 6 }}>
      <BotBlocks onShare={shareText} key={sheetKey} blocks={sheet.blocks} packs={kit.packs} seenCursor={kit.seenCursor} onAction={kit.invoke} disabled={disabled} pending={pending}
        onLink={href => {
          const host = linkHost(href);
          if (host) openLink({ text: href, href, host, destination: href });
        }}/>
    </ScrollView>
    {error}
  </ComposeSheet>;
  const blocked = disabled || (!!prompt && !prompt.allowEmpty && !draft.trim());
  return <View accessibilityViewIsModal testID="compose-sheet" style={[StyleSheet.absoluteFill, s.center,
    { top, padding: 14, backgroundColor: '#0005' }]}>
    <MacPressable accessible={false} focusable={false} disabled={pending} style={StyleSheet.absoluteFill} onPress={close}/>
    <Glass radius={20} style={{ width: '100%', maxWidth: 380, maxHeight: '100%', borderRadius: 20, overflow: 'hidden' }}>
      <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 10 }}>
        <Text style={{ color: c.muted, fontSize: 12 }}>{panel?.botName}</Text>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 17, fontWeight: '600' }}>{title}</Text>
        {prompt && <>
          <Text style={{ color: c.text, fontSize: 13 }}>{prompt.label}</Text>
          <Field ref={field} style={{ paddingTop: 7 }} accessibilityLabel={prompt.label} placeholder={prompt.placeholder ?? ''} value={draft}
            autoFocus editable={!pending && !kit.waiting} maxLength={4096} onChangeText={kit.setDraft} submitBehavior="submit"
            onSubmitEditing={() => { if (!blocked) kit.submit(); }}/>
        </>}
        {confirmation && <Text style={{ fontSize: 14, color: c.text }}>{confirmation.confirm}</Text>}
        {error}
        <View style={[s.row, { justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: 4 }]}>
          <MacPressable focusable={!pending} ref={cancel} accessibilityRole="button" accessibilityLabel={kit.waiting ? 'Close' : 'Cancel'}
            disabled={pending} highlight={c.selection} style={[s.center, { minHeight: 30, paddingHorizontal: 10, borderRadius: 8 }]}
            onPress={close}><Text style={{ color: c.primary, fontWeight: '600' }}>{kit.waiting ? 'Close' : 'Cancel'}</Text></MacPressable>
          <Button primary={!confirmation?.destructive} danger={confirmation?.destructive} disabled={blocked}
            style={{ maxWidth: '100%' }} label={pending || kit.waiting ? 'Working…' : prompt?.submit ?? title} onPress={kit.submit}/>
        </View>
      </ScrollView>
    </Glass>
  </View>;
}

export function AppMenu({ bot, toolbar }: Props & { toolbar?: boolean }) {
  const c = useColors();
  const host = useContext(Host);
  const owner = useRef(Symbol()).current;
  const anchor = useRef<View>(null);
  const { kit, panel } = bot;
  const { labels, choose, title, sheetKey, toast } = useBotMenu(bot);
  const alerted = useRef<string>(undefined);
  const opened = useRef(false);
  const { setMenuOpen } = bot;
  useLayoutEffect(() => {
    const tracking = DeviceEventEmitter.addListener('PepperMenuTracking', setMenuOpen);
    return () => {
      tracking.remove();
      setMenuOpen(false);
    };
  }, [setMenuOpen]);
  useLayoutEffect(() => () => {
    host?.(layer => layer?.owner === owner ? undefined : layer);
  }, [host, owner]);
  useLayoutEffect(() => {
    if (opened.current && !title) focusMacControl(anchor.current);
    opened.current = !!title && kit.prompt?.value === undefined;
    if (title || toast) {
      host?.({ owner, close: title ? kit.close : undefined, body: <>
        {title && <Panel bot={bot} title={title} sheetKey={sheetKey}/>}
        {toast && <Notice text={toast.text} docked={panel?.blocks[0]?.type === 'quickAdd'}/>}
      </> });
    } else host?.(layer => layer?.owner === owner ? undefined : layer);
  });
  useEffect(() => {
    const message = kit.feedback;
    if (message?.kind === 'alert' && message.requestId !== alerted.current) {
      alerted.current = message.requestId;
      Alert.alert(panel?.botName ?? 'Bot', message.text);
      kit.dismissFeedback();
    }
  }, [kit, panel]);
  if (!labels.length || !panel?.approved) return null;
  return <GlassButton ref={anchor} toolbarButton label="App menu" disabled={kit.menuDisabled}
    radius={toolbar ? toolbarCircle.borderRadius : 15}
    style={toolbar ? toolbarCircle : { width: 30, height: 30 }} onPress={() => ActionSheetIOS.showActionSheetWithOptions({
      anchor: findNodeHandle(anchor.current) ?? undefined, options: labels,
    }, choose)}>
    <Glyph name="ellipsis" size={17} color={toolbar ? c.primary : c.muted}/>
  </GlassButton>;
}

export function AppError({ bot }: Props) {
  const c = useColors();
  const { kit, app } = bot;
  const error = (bot.panel?.approved && kit.error) || app?.error;
  if (!error || kit.sheet || kit.prompt || kit.confirmation) return null;
  return <Text accessibilityRole="alert" style={{ color: c.error, padding: 8 }}>{error}</Text>;
}
