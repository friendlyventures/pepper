import { requireNativeView } from 'expo';
import { useFocusEffect } from 'expo-router';
import { type Ref, useCallback, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ViewProps } from 'react-native';
import Animated, {
  type SharedValue, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useReducedMotion,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { callable } from '../calling';
import { useChat } from '../chatContext';
import { CallChooser } from './CallMenu';
import { headerTravel } from '../headerMotion';
import { ChatBackBadge } from '../ChatBackBadge';
import { useGlobalSearch } from './ChatSearch';
import { contactOnline, type Person } from '../model';
import { OnlineDot } from '../OnlineDot';
import { ProfileShortcut } from './ProfileShortcut';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';
import { Avatar, BackButton, ControlSurface, IconButton } from './ui';

const railTop = 24;
const Capsule = Platform.OS === 'ios'
  ? Animated.createAnimatedComponent(requireNativeView<ViewProps & { progress?: number }>('PepperLayout', 'CapsuleEffect'))
  : null;
export const conversationHeaderInset = railTop + actionSize + 8;

export function conversationHeaderTop(vertical: boolean) {
  return vertical ? railTop : 8;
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
  search: () => void;
  split: boolean;
  vertical: boolean;
  progress: SharedValue<number>;
};

export function ConversationHeader({ ref, peer, contact, beforeProfile, search, split, vertical, progress }: Props) {
  const { base, color, s } = useStyles();
  const [hidden, setHidden] = useState(false);
  const reduceMotion = useReducedMotion();
  const name = contact?.name ?? 'Unknown contact';
  const chat = useChat();
  const global = useGlobalSearch();
  const present = contactOnline(contact, chat);
  const margins = useChatHeaderMargins();
  const inlineBack = !split && !vertical;
  const observe = chat.calls?.observe;
  useFocusEffect(useCallback(() => observe?.(peer), [observe, peer]));
  const canCall = contact?.id === peer && callable(chat, contact);
  const [choosing, setChoosing] = useState<string>();
  useFocusEffect(useCallback(() => () => setChoosing(undefined), []));
  if (choosing && (!canCall || choosing !== peer)) setChoosing(undefined);

  // All controls track the same finger position, including reversals.
  const effect = useAnimatedProps(() => ({ progress: progress.value }));
  const fade = useAnimatedStyle(() => ({ opacity: 1 - progress.value }));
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

  function action(icon: 'phone' | 'magnifyingglass', testID: string, label: string, onPress: () => void) {
    if (!Capsule) return <IconButton name={icon} testID={testID} label={label} onPress={onPress} />;
    // The handset mounts as eligibility changes. Mounting a SwiftUI capsule
    // mid-chat can paint its content a safe-area inset below the hit target.
    if (icon === 'phone') return <Animated.View style={fade}>
      <IconButton name={icon} testID={testID} label={label} onPress={onPress} />
    </Animated.View>;
    // Keep the hit target outside the native effect, just like the profile pill.
    return <Pressable testID={testID}
      accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => pressed && base.pressed}>
      <Capsule pointerEvents="none" animatedProps={effect}>
        <View style={base.action} collapsable={false}>
          <ControlSurface radius={actionSize / 2} fallback={color.surface} />
          <SymbolView name={icon} weight="semibold" size={22} tintColor={color.primary} />
        </View>
      </Capsule>
    </Pressable>;
  }

  const label = (
    <View style={s.contents} collapsable={false}>
      <ControlSurface radius={actionSize / 2} fallback={color.surface} />
      {contact && <View>
        <Avatar person={contact} size={32} />
        <OnlineDot online={present} size={32} colors={color} background={color.surface} reduceMotion={reduceMotion} />
      </View>}
      <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={s.name}>{name}</Text>
      {contact && <SymbolView name="chevron.right" weight="bold" tintColor={color.muted} size={12} />}
    </View>
  );

  return (
    // Report the lowest control that can overlap incoming messages. The
    // inline back button stays fixed even when the contact scrolls away.
    <View ref={inlineBack ? ref : undefined} pointerEvents="box-none" style={[s.overlay, margins]}>
      {inlineBack && <ChatBackBadge counts={chat.unreadByPeer} peer={peer} colors={color} toSearch={global.open}>
        {backLabel => <BackButton label={backLabel} />}
      </ChatBackBadge>}
      <Animated.View ref={inlineBack || hidden ? undefined : ref}
        pointerEvents={hidden ? 'none' : 'box-none'} accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'} style={[s.capsule, lift]}>
        <ProfileShortcut key={peer} contact={contact} online={present} beforeProfile={beforeProfile} search={search}>
          {Capsule ? <Capsule pointerEvents="none" animatedProps={effect}>{label}</Capsule> : label}
        </ProfileShortcut>
      </Animated.View>
      {contact && !contact.deleted && <Animated.View style={[s.actions, lift]} pointerEvents={hidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
        {canCall && action('phone', 'call-conversation', 'Call ' + name, () => setChoosing(peer))}
        {action('magnifyingglass', 'search-conversation', 'Search messages', search)}
      </Animated.View>}
      {choosing === peer && canCall && <CallChooser person={contact} split={split} close={() => setChoosing(undefined)} />}
    </View>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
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
  name: { ...base.title, flexShrink: 1 },
}));
