import { requireNativeView } from 'expo';
import { Link, useFocusEffect } from 'expo-router';
import { type Ref, useCallback, useState } from 'react';
import { Platform, Pressable, StyleSheet, View, type ViewProps } from 'react-native';
import Animated, {
  FadeIn, LinearTransition, type SharedValue, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useReducedMotion,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useChat } from '../chatContext';
import { headerTravel } from '../headerMotion';
import { useMenuBackLabel } from './MenuPage';
import { ChatBackBadge } from '../ChatBackBadge';
import { useGlobalSearch } from './ChatSearch';
import { contactOnline, type Person } from '../model';
import { OnlineDot } from '../OnlineDot';
import { useConversationTitle } from '../useConnectionTitle';
import { ProfileShortcut } from './ProfileShortcut';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';
import { Avatar, BackButton, ButtonFace, ControlSurface, IconButton, useLiquidGlass } from './ui';

const railTop = 24;
const slideName = LinearTransition.duration(150);
const revealStatus = FadeIn.duration(150);
const Capsule = Platform.OS === 'ios'
  ? Animated.createAnimatedComponent(requireNativeView<ViewProps & { progress?: number }>('PepperLayout', 'CapsuleEffect'))
  : null;
export const conversationHeaderInset = railTop + actionSize + 8;

export function conversationHeaderTop(vertical: boolean) {
  // The expanded circular glass extends just over 8 pt past its resting bounds.
  return vertical ? railTop : Platform.OS === 'ios' ? 10 : 8;
}

// Both the transcript overlay and the profile toolbar sit within Screen's
// safe area, including the part of the Duo status bar reserved for controls.
export function useChatHeaderMargins() {
  const { chatBar, vertical } = useScreen();
  return {
    marginTop: conversationHeaderTop(vertical) + (chatBar?.marginTop ?? 0),
    marginLeft: 14 + (chatBar?.marginLeft ?? 0),
    marginRight: 14 + (chatBar?.marginRight ?? 0),
  };
}

type Props = {
  ref: Ref<React.ComponentRef<typeof View>>;
  peer: string;
  contact?: Person;
  beforeProfile: () => void;
  search?: () => void;
  actions?: React.ReactNode;
  compact?: boolean;
  split: boolean;
  vertical: boolean;
  progress: SharedValue<number>;
};

export function ConversationHeader({ ref, peer, contact, beforeProfile, search, actions, compact, split, vertical, progress }: Props) {
  const { base, color, s } = useStyles();
  const [hidden, setHidden] = useState(false);
  const glass = useLiquidGlass();
  const iconColor = glass ? color.text : color.primary;
  const reduceMotion = useReducedMotion();
  const name = contact?.name ?? 'Unknown contact';
  const chat = useChat();
  const global = useGlobalSearch();
  const status = useConversationTitle(chat);
  const present = !status && contactOnline(contact, chat);
  const margins = useChatHeaderMargins();
  const inlineBack = !split && !vertical;
  const menuBack = useMenuBackLabel();
  const observe = search ? chat.calls?.observe : undefined;
  useFocusEffect(useCallback(() => observe?.(peer), [observe, peer]));

  // All controls track the same finger position, including reversals.
  const effect = useAnimatedProps(() => ({ progress: progress.value }));
  const lift = useAnimatedStyle(() => ({
    transform: [{ translateY: reduceMotion ? 0 : -headerTravel * progress.value }],
    ...(Platform.OS !== 'ios' && {
      opacity: 1 - progress.value,
      filter: !reduceMotion && progress.value > 0 && progress.value < 1 ? [{ blur: 4 * progress.value }] : [],
    }),
  }));
  useAnimatedReaction(
    () => progress.value === 1,
    (next, previous) => { if (next !== previous) scheduleOnRN(setHidden, next); },
  );

  function action(icon: 'magnifyingglass', testID: string, label: string, onPress: () => void) {
    if (!Capsule) return <IconButton name={icon} testID={testID} label={label} onPress={onPress} />;
    // Keep the hit target outside the native effect, just like the profile pill.
    return <Pressable testID={testID}
      accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => !glass && pressed && base.pressed}>
      <Capsule pointerEvents="box-none" animatedProps={effect}>
        <ButtonFace style={base.action} radius={actionSize / 2} fallback={color.surface}>
          <SymbolView name={icon} weight="semibold" size={22} tintColor={iconColor} />
        </ButtonFace>
      </Capsule>
    </Pressable>;
  }

  // Zoom just the portrait. Link.Preview owns the long-press lift of the
  // whole capsule so a second glass expansion cannot crop its snapshot.
  const portrait = contact && <View collapsable={false}>
    <Avatar person={contact} size={32} />
    <OnlineDot online={present} size={32} colors={color} background={color.surface} reduceMotion={reduceMotion} />
  </View>;
  const zoom = Platform.OS === 'ios' && parseFloat(Platform.Version) >= 18 && !reduceMotion && !contact?.deleted;
  const label = (
    <View style={[s.contents, compact && s.compact]} collapsable={false}>
      <ControlSurface radius={actionSize / 2} fallback={color.surface} />
      {zoom && portrait ? <Link.AppleZoom>{portrait}</Link.AppleZoom> : portrait}
      <View style={s.identity}>
        <Animated.Text numberOfLines={1} maxFontSizeMultiplier={status ? 1.2 : 1.4} style={base.title}
          layout={reduceMotion ? undefined : slideName}>{name}</Animated.Text>
        {status && <Animated.Text entering={reduceMotion ? undefined : revealStatus} numberOfLines={1}
          adjustsFontSizeToFit maxFontSizeMultiplier={1.2} style={s.status}>{status}</Animated.Text>}
      </View>
      {contact && <SymbolView name="chevron.right" weight="bold" tintColor={color.muted} size={12} />}
    </View>
  );

  return (
    // Report the lowest control that can overlap incoming messages. The
    // inline back button stays fixed even when the contact scrolls away.
    <View ref={inlineBack ? ref : undefined} pointerEvents="box-none" style={[s.overlay, margins, compact && s.tight]}>
      {inlineBack && (menuBack ? <BackButton label={menuBack} iconColor={iconColor} /> :
        <ChatBackBadge counts={chat.unreadByPeer} peer={peer} colors={color} toSearch={global.open}>
          {backLabel => <BackButton label={backLabel} iconColor={iconColor} />}
        </ChatBackBadge>)}
      <Animated.View ref={inlineBack || hidden ? undefined : ref}
        pointerEvents={hidden ? 'none' : 'box-none'} accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'} style={[s.capsule, lift]}>
        <ProfileShortcut key={peer} contact={contact} online={present} status={status} beforeProfile={beforeProfile} search={search}>
          {Capsule ? <Capsule pointerEvents="none" animatedProps={effect}>{label}</Capsule> : label}
        </ProfileShortcut>
      </Animated.View>
      {contact && !contact.deleted && <Animated.View style={[s.actions, compact && s.tight, lift]} pointerEvents={hidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
        {search ? action('magnifyingglass', 'search-conversation', 'Search messages', search) : actions}
      </Animated.View>}
    </View>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  overlay: {
    position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3,
    flexDirection: 'row', alignItems: 'center', gap: 8,
  },
  actions: { flexDirection: 'row', marginStart: 'auto', gap: 8 },
  capsule: {
    flexShrink: 1, borderRadius: actionSize / 2,
    ...(Platform.OS === 'android' && { overflow: 'hidden', backgroundColor: color.surface, elevation: 3 }),
  },
  contents: {
    height: actionSize, paddingStart: (actionSize - 32) / 2, paddingEnd: 12,
    flexDirection: 'row', alignItems: 'center', gap: 8,
  },
  identity: { flexShrink: 1 },
  compact: { paddingEnd: 8, gap: 4 },
  tight: { gap: 4 },
  status: { color: color.muted, fontSize: 12, fontWeight: '500', lineHeight: 14 },
}));
