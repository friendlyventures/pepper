import { useFocusEffect, useIsPreview } from 'expo-router';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Keyboard, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { appOnlyOptions, type BotConversation, type BotView } from '../botUi';
import { useChat } from '../chatContext';
import { chatMuteMenu } from '../chatMuteMenu';
import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { BotPage } from './BotConversation';
import { BotMenu, useMobileBotKit } from './BotTools';
import { CallCover } from './CallMenu';
import { useDetailRail } from './ChatList';
import { useSearchJump } from './ChatSearch';
import { ConversationHeader, useChatHeaderMargins } from './ConversationHeader';
import { chooseChatMute } from './chooseChatMute';
import { actionSize, themedStyles } from './theme';
import { IconButton } from './ui';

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

// Keep the transcript, including its read, share and keyboard effects, out of
// this tree. During initial sync only the fixed navigation row is available.
export function BotApplication({ contact, split, vertical, bot }: {
  contact: Person; split: boolean; vertical: boolean; bot?: BotConversation;
}) {
  const { base, color } = useStyles();
  const chat = useChat();
  const { left, right } = useDetailRail(split);
  const margin = useChatHeaderMargins();
  const progress = useSharedValue(0);
  const peer = contact.id;
  const scope = chat.account.id + '/' + peer;
  const page = bot?.appOnly;
  const mute = chatMuteMenu(chat, contact);
  const bell = useRef<React.ComponentRef<typeof View>>(null);
  const [positions] = useState(() => new Map<string, number>());
  const [focused, setFocused] = useState(false);
  const [windowActive, setWindowActive] = useState(true);
  const covered = useContext(CallCover);
  const preview = useIsPreview();
  // On Android a native Modal takes focus from the activity. Apply blur
  // suppression to tab reads while preserving the active app session.
  const active = focused && !covered && !preview;
  const pageActive = active && windowActive;
  const { height } = useReanimatedKeyboardAnimation();
  const inset = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value) }));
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
  const focus = chat.botUI?.focus;
  const pageId = page?.id;
  useEffect(() => active && pageId ? focus?.(peer) : undefined, [active, pageId, focus, peer]);
  const kit = useMobileBotKit(bot, page, { scope, active, online: chat.connection === 'online', covered: !windowActive });
  // Tighten only the gaps on phones where extra tools crowd the app name.
  const { width } = useWindowDimensions();
  const compact = !split && !vertical && !!kit.menu.length && width - 3 * (actionSize + 8) < 180;
  return <Animated.View testID="bot-application" style={[base.screen, inset, {
    marginLeft: left, marginRight: right, paddingTop: margin.marginTop + actionSize + 6,
  }]}>
    <ConversationHeader ref={null} contact={contact} peer={peer} beforeProfile={Keyboard.dismiss} split={split}
      vertical={vertical} progress={progress} compact={compact} actions={page && bot && <>
        <View ref={bell} collapsable={false}>
          <IconButton name={page.alerts && !mute?.muted ? 'bell' : 'bell.slash'}
            label={mute ? 'Chat notifications, ' + (mute.muted ? mute.status : page.alerts ? 'On' : 'Tab muted') :
              page.alerts ? 'Mute notifications' : 'Enable notifications'}
            disabled={!!bot.pending}
            onPress={() => {
              if (!mute) return bot.alerts(page, !page.alerts);
              kit.setOverlay('alert');
              chooseChatMute(mute, {
                anchor: bell.current, onDismiss: () => kit.setOverlay(undefined),
                tab: { label: page.alerts ? 'Mute tab notifications' : 'Enable tab notifications',
                  run: () => { if (bell.current) bot.alerts(page, !page.alerts); } },
              });
            }} />
        </View>
        <BotMenu key={JSON.stringify([scope, page.botId, page.id])} kit={kit} view={page} />
      </>} />
    {page && bot ?
      <BotPage keyboardManaged key={page.id} bot={bot} view={page} group={!!contact.group} scope={scope} positions={positions} kit={kit}
        active={pageActive && !bot.loading} disabled={!pageActive || bot.loading} />
      : <ActivityIndicator style={base.screen} color={color.primary} accessibilityLabel="Loading" />}
  </Animated.View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  settings: { gap: 12, marginBottom: 12 },
  setting: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', padding: 16, gap: 10, backgroundColor: color.surface, borderRadius: 16 },
  // Use the natural text width to wrap the action below long identities.
  label: { flexGrow: 1, maxWidth: '100%' },
}));
