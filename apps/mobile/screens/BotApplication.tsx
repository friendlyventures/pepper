import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { useBotAppKit } from '../botAppKit';
import { privateUpdates } from '../botPlacement';
import { appOnlyOptions, type BotConversation, type BotView } from '../botUi';
import { useChat } from '../chatContext';
import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { BotCards, BotPage, useBotExposure } from './BotConversation';
import { BotMenu } from './BotTools';
import { CallCover } from './CallMenu';
import { useDetailRail } from './ChatList';
import { useSearchJump } from './ChatSearch';
import { ConversationHeader, useChatHeaderMargins } from './ConversationHeader';
import { Sheet, useScreen } from './Screen';
import { actionSize, themedStyles } from './theme';
import { IconButton, noScrollIndicators } from './ui';

export function AppOnlySetting({ bot }: { bot: BotConversation }) {
  const { base, color, s } = useStyles();
  const current = bot.appOnly;
  const options = appOnlyOptions(bot);
  if (!options.length) return null;
  const label = current ? 'Restore chat' : 'App only';
  const disabled = !!bot.pending || bot.loading;
  function review(view: BotView) {
    const change = view.approved ? 'Everyone will open “' + view.title + '” instead of the chat.' :
      'This approves “' + view.title + '” from ' + view.botName + ' for everyone in the group and opens it instead of the chat.';
    const message = current ? 'Everyone can use the chat again. Chat history stays intact.' :
      change + ' Chat history stays intact. Older nodes may still allow messages.';
    showAlert(current ? 'Restore chat?' : 'Switch to app only?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: label, onPress: () => {
        void bot.setAppOnly(view, !current).catch(error => showAlert('Couldn’t update this group',
          error instanceof Error ? error.message : 'Please try again.'));
      } },
    ]);
  }
  return <View style={s.settings}>{options.map(view => (
    <Pressable key={view.id} accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
      accessibilityLabel={[view.title, view.botName, label].join(', ')}
      onPress={() => review(view)} style={({ pressed }) => [s.setting, (pressed || disabled) && base.pressed]}>
      <View style={s.label}>
        <Text style={base.title} numberOfLines={3}>{view.title}</Text>
        <Text style={base.note} numberOfLines={3}>{view.botName}</Text>
      </View>
      <Text style={[base.title, { color: color.primary, flexShrink: 1 }]}>{label}</Text>
    </Pressable>
  ))}</View>;
}

function Updates({ bot, scope, views, active }: {
  bot: BotConversation; scope: string; views: BotView[]; active: boolean;
}) {
  const { base, s } = useStyles();
  const viewport = useRef<React.ComponentRef<typeof View>>(null);
  const header = useRef(null);
  const exposure = useBotExposure(bot, active, viewport, header, 0);
  return <View style={base.screen} ref={viewport} collapsable={false}>
    <ScrollView {...noScrollIndicators} automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled" onScroll={exposure.check} scrollEventThrottle={80}
      contentContainerStyle={s.inbox}>
      {!!bot.error && <Text accessibilityRole="alert" style={base.note}>{bot.error}</Text>}
      <BotCards bot={bot} views={views} register={exposure.register} scope={scope} disabled={!active || bot.loading} />
    </ScrollView>
  </View>;
}

// Keep the transcript, including its read, share and keyboard effects, out of
// this tree. During initial sync only the fixed navigation row is available.
export function BotApplication({ contact, split, vertical, bot }: {
  contact: Person; split: boolean; vertical: boolean; bot?: BotConversation;
}) {
  const { base, color, s } = useStyles();
  const chat = useChat();
  const { bottom } = useScreen();
  const { left, right } = useDetailRail(split);
  const margin = useChatHeaderMargins();
  const progress = useSharedValue(0);
  const peer = contact.id;
  const scope = chat.account.id + '/' + peer;
  const page = bot?.appOnly;
  const [positions] = useState(() => new Map<string, number>());
  const [focused, setFocused] = useState(false);
  const [windowActive, setWindowActive] = useState(true);
  const covered = useContext(CallCover);
  // On Android a native Modal takes focus from the activity. Apply blur
  // suppression to the page behind it, never to the exposed Updates sheet.
  const active = focused && !covered;
  const pageActive = active && windowActive;
  const { height } = useReanimatedKeyboardAnimation();
  const inset = useAnimatedStyle(() => ({ paddingBottom: Math.max(-height.value, bottom) }));
  const { notificationVisit, botView } = useLocalSearchParams<{ notificationVisit?: string; botView?: string }>();
  const [inbox, setInbox] = useState<{ visit?: string; open: boolean }>({ open: false });
  const { target, consume, profilePeer, setProfilePeer } = useSearchJump();
  useEffect(() => {
    if (!page) return;
    if (target?.peer === peer) consume(target);
    if (profilePeer === peer) setProfilePeer(undefined);
  }, [page, target, consume, peer, profilePeer, setProfilePeer]);
  useFocusEffect(useCallback(() => {
    setWindowActive(true);
    const resume = () => setFocused(AppState.currentState === 'active');
    const pause = () => setFocused(false);
    resume();
    const change = AppState.addEventListener('change', resume);
    const focus = Platform.OS === 'android' && AppState.addEventListener('focus', () => setWindowActive(true));
    const blur = Platform.OS === 'android' && AppState.addEventListener('blur', () => setWindowActive(false));
    return () => {
      change.remove();
      if (focus) focus.remove();
      if (blur) blur.remove();
      pause();
    };
  }, []));
  const updates = privateUpdates(bot?.messages, notificationVisit ? botView : undefined);
  const unread = updates.filter(item => item.unread).length;
  const requested = !!notificationVisit && !!botView && updates[0]?.id === botView;
  // Explicitly dismiss a removed receipt. A later update should not reopen
  // the sheet unless it has its own notification visit.
  if (!updates.length && inbox.open) setInbox({ visit: notificationVisit, open: false });
  const open = !!updates.length && (notificationVisit === inbox.visit ? inbox.open : requested);
  const focus = chat.botUI?.focus;
  const pageId = page?.id;
  useEffect(() => active && pageId ? focus?.(peer) : undefined, [active, pageId, focus, peer]);
  const kit = useBotAppKit(bot, page, { scope, active: active && !open, online: chat.connection === 'online' });
  // Tighten only the gaps on phones where extra tools crowd the app name.
  const { width } = useWindowDimensions();
  const controls = 1 + Number(!!updates.length) + Number(!!kit.menu.length);
  const compact = !split && !vertical && controls > 1 && width - (controls + 1) * (actionSize + 8) < 180;
  return <Animated.View testID="bot-application" style={[base.screen, inset, {
    marginLeft: left, marginRight: right, paddingTop: margin.marginTop + actionSize + 6,
  }]}>
    <ConversationHeader ref={null} contact={contact} peer={peer} beforeProfile={Keyboard.dismiss} split={split}
      vertical={vertical} progress={progress} compact={compact} actions={page && bot && <>
        {!!updates.length && <View>
          <IconButton testID="bot-updates" name="tray" label={unread ? 'Updates, ' + unread + ' unread' : 'Updates'}
            onPress={() => { Keyboard.dismiss(); setInbox({ open: true, visit: notificationVisit }); }} />
          {!!unread && <View pointerEvents="none" style={s.dot} />}
        </View>}
        <IconButton name={page.alerts ? 'bell' : 'bell.slash'} label={page.alerts ? 'Mute notifications' : 'Enable notifications'}
          onPress={() => bot.alerts(page, !page.alerts)} />
        <BotMenu key={JSON.stringify([scope, page.botId, page.id])} kit={kit} view={page} />
      </>} />
    {page && bot ? <>
      <BotPage key={page.id} bot={bot} view={page} group={!!contact.group} scope={scope} positions={positions} kit={kit}
        active={pageActive && !open && !bot.loading} disabled={!pageActive || open || bot.loading} />
      {open && <Sheet title="Updates" pending={!!bot.pending} close={() => setInbox({ visit: notificationVisit, open: false })}>
        <Updates key={notificationVisit} bot={bot} scope={scope} views={updates} active={active} />
      </Sheet>}
    </> : <ActivityIndicator style={base.screen} color={color.primary} accessibilityLabel="Loading" />}
  </Animated.View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  settings: { gap: 12, marginBottom: 12 },
  setting: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', padding: 16, gap: 10, backgroundColor: color.surface, borderRadius: 16 },
  // Use the natural text width to wrap the action below long identities.
  label: { flexGrow: 1, maxWidth: '100%' },
  inbox: { padding: 10, width: '100%', alignSelf: 'center', maxWidth: 508 },
  dot: { position: 'absolute', top: 2, right: 1, width: 11, height: 11, borderRadius: 6, backgroundColor: color.primary,
    borderColor: color.background, borderWidth: 2 },
}));
