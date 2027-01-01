import { Link, useFocusEffect, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { useChat } from '../../chatContext';
import { chatMuteMenu } from '../../chatMuteMenu';
import { groupContactState } from '../../groupContact';
import { groupAuthor, groupMemberProfile } from '../../groups';
import { MemberPresence } from '../../MemberPresence';
import { OnlineDot } from '../../OnlineDot';
import { applicationMode } from '../../botPlacement';
import { AppOnlySetting } from '../../screens/BotApplication';
import { BotProfileForm } from '../../screens/BotProfileForm';
import { BotProfile } from '../../screens/Bots';
import { ProfileCalls, useCallChooser } from '../../screens/CallMenu';
import { useSearchJump } from '../../screens/ChatSearch';
import { useChatHeaderMargins } from '../../screens/ConversationHeader';
import { chooseChatMute } from '../../screens/chooseChatMute';
import { GroupMemberAction } from '../../screens/contacts';
import { GroupEditor, useGroupPhoto } from '../../screens/Groups';
import { Screen, Sheet, useScreen } from '../../screens/Screen';
import { type SFSymbol, SymbolView } from '../../screens/symbols';
import { actionSize, themedStyles } from '../../screens/theme';
import { Avatar, BackButton, IconButton, noScrollIndicators } from '../../screens/ui';
import { type SharedKind, sharedKinds, sharedLabel } from '../../sharedMedia';
import { useBotProfileEditor } from '../../useBotProfileEditor';
import { useProfilePresence } from '../../useProfilePresence';
import { useSharedMedia } from '../../useSharedMedia';

const icons: Record<Exclude<SharedKind, 'gifs'>, SFSymbol> = {
  photos: 'photo.on.rectangle', videos: 'video', files: 'doc',
  audio: 'headphones', links: 'link', voice: 'mic',
};

type Fade = { opacity: Animated.AnimatedInterpolation<number> };

function ToolbarSlot({ children, fade }: { children: ReactNode; fade?: Fade }) {
  const { s } = useStyles();
  return Platform.OS === 'android' ? <Animated.View style={[s.slot, fade]}>{children}</Animated.View>
    : <View style={s.slot}>{children}</View>;
}

function ProfileBody({ children, fade, bottom }: { children: ReactNode; fade?: Fade; bottom: number }) {
  const { s } = useStyles();
  const props = { ...noScrollIndicators, contentInsetAdjustmentBehavior: 'never' as const,
    contentContainerStyle: [s.content, { paddingBottom: bottom + 24 }], children };
  return Platform.OS === 'android' ? <Animated.ScrollView {...props} style={fade} /> : <ScrollView {...props} />;
}

// Android detaches the outgoing native-stack screen before its last frame.
// Finish a single Back on this page, then let the original action through.
function AndroidProfilePage({ size, children }: { size: number; children: (fade?: Fade) => ReactNode }) {
  const { fromHeader, headerWidth } = useLocalSearchParams<{ fromHeader?: string; headerWidth?: string }>();
  const { width } = useWindowDimensions();
  const { paddingLeft, paddingRight, paddingTop, belowStatusBar } = useScreen();
  const { marginTop } = useChatHeaderMargins();
  const reduced = useReducedMotion();
  const x = Number(fromHeader);
  const enabled = !reduced && x > 0 && x < width && Number(headerWidth) === width;
  const [distance] = useState(() => new Animated.Value(enabled ? 1 : 0));
  const [phase, setPhase] = useState<'idle' | 'leaving' | 'done'>('idle');
  const closing = useRef(false);
  useLayoutEffect(() => {
    if (!enabled) distance.setValue(0);
    else Animated.timing(distance, {
      toValue: 0, duration: 290, useNativeDriver: true, easing: Easing.inOut(Easing.quad),
    }).start();
    return () => distance.stopAnimation();
  }, [distance, enabled]);
  usePreventRemove(enabled && phase !== 'done', ({ data: { action }, repeat }) => {
    if (closing.current) return;
    closing.current = true;
    function finish() {
      setPhase('done');
      repeat();
    }
    if (action.type !== 'GO_BACK' && action.type !== 'POP') return finish();
    setPhase('leaving');
    Animated.timing(distance, {
      toValue: 1, duration: 200, useNativeDriver: true, easing: Easing.inOut(Easing.quad),
    }).start(finish);
  });
  const motion = useMemo(() => {
    if (!enabled) return;
    const center = (width + paddingLeft - paddingRight) / 2;
    const top = (belowStatusBar ? 0 : paddingTop) + marginTop + size / 2;
    return { transformOrigin: [center, top, 0], transform: [
      { translateX: Animated.multiply(distance, x - center) },
      { translateY: Animated.multiply(distance, (actionSize - size) / 2) },
      { scale: distance.interpolate({ inputRange: [0, 1], outputRange: [1, 32 / size] }) },
    ] };
  }, [belowStatusBar, distance, enabled, marginTop, paddingLeft, paddingRight, paddingTop, size, width, x]);
  const fade = useMemo(() => ({ opacity: distance.interpolate({
    inputRange: [0, 0.45], outputRange: [1, 0], extrapolate: 'clamp',
  }) }), [distance]);
  return <Animated.View pointerEvents={phase === 'idle' ? 'auto' : 'none'} style={[{ flex: 1 }, motion]}>
    {children(enabled ? fade : undefined)}
  </Animated.View>;
}

export default function ChatInfo() {
  const { peer, groupId, fromPins, selected } = useLocalSearchParams<{
    peer: string; groupId?: string; fromPins?: string; selected?: string;
  }>();
  const router = useRouter();
  const chat = useChat();
  const search = useSearchJump();
  const source = groupId ? chat.contacts.find(person => person.id === groupId) : undefined;
  const member = groupMemberProfile(source, peer, chat);
  const connection = member && groupContactState({
    group: source, member: member.person, self: chat.account.id, contacts: chat.contacts, requests: chat.requests,
  });
  const contact = groupId ? member?.person : chat.contacts.find(person => person.id === peer);
  const bot = !groupId ? chat.botUI?.forPeer(peer) : undefined;
  const application = !!(contact?.group || contact?.bot) && !groupId && applicationMode(chat, bot);
  const limited = member && (member.kind !== 'contact' || !!contact?.bot);
  const mute = contact && !limited ? chatMuteMenu(chat, contact) : undefined;
  const observe = application ? undefined : chat.calls?.observe;
  useFocusEffect(useCallback(() => !limited ? observe?.(peer) : undefined, [limited, observe, peer]));
  const editor = useBotProfileEditor(chat, contact);
  const presence = useProfilePresence(contact, chat);
  const reduceMotion = useReducedMotion();
  const { counts, loading } = useSharedMedia(limited || application ? '' : contact?.id ?? '', chat);
  const { base, color, s } = useStyles();
  const { vertical, bottom } = useScreen();
  const margins = useChatHeaderMargins();
  const [sheet, setSheet] = useState<'avatar' | 'edit'>();
  const group = contact?.group;
  function openConversation() {
    // Pop only when the underlying conversation already belongs to this
    // person. This keeps its native scroll position and draft intact.
    if (!groupId && (!fromPins || selected === peer) && router.canGoBack()) router.back();
    else router.replace({ pathname: '/conversation', params: { peer } });
  }
  const chooser = useCallChooser(group && !limited && !application ? contact : undefined, false, openConversation);
  const { height, width } = useWindowDimensions();
  const portraitSize = height >= 640 && width >= 320 ? 112 : 72;
  const groupPhoto = useGroupPhoto(contact, portraitSize);
  const kinds = sharedKinds.filter(kind => counts[kind] > 0);
  const roster = group ? [...group.members, ...(group.pending ?? [])] : [];

  if (contact && editor?.editing) return <BotProfileForm person={contact} editor={editor} />;
  const page = (fade?: Fade) => (
    <Screen extendTop extendBottom>
      <View style={[s.toolbar, margins]}>
        <ToolbarSlot fade={fade}>
          {!vertical && <BackButton label={groupId ? 'Back to group' : fromPins ? 'Back to chats' : 'Back to conversation'} />}
        </ToolbarSlot>
        {contact && <Link.AppleZoomTarget>
          <View collapsable={false}>
            {groupPhoto.portrait ?? (contact.photo ? (
              <Pressable accessibilityRole="button" accessibilityLabel="View profile photo"
                onPress={() => setSheet('avatar')} style={({ pressed }) => pressed && base.pressed}>
                <Avatar person={contact} size={portraitSize} />
              </Pressable>
            ) : <Avatar person={contact} size={portraitSize} />)}
            <OnlineDot online={presence.online} size={portraitSize} colors={color} background={color.background} reduceMotion={reduceMotion} />
          </View>
        </Link.AppleZoomTarget>}
        <ToolbarSlot fade={fade}>
          {contact && !groupId && !application && !contact.deleted && <IconButton name="magnifyingglass" label="Search this chat" testID="profile-search"
            onPress={() => {
              search.setProfilePeer(peer);
              openConversation();
            }} />}
        </ToolbarSlot>
      </View>
      {contact ? <ProfileBody fade={fade} bottom={bottom}>
        <View style={s.identity}>
          <Text selectable accessibilityRole="header" style={[s.name, s.centered]}>{contact.name}</Text>
          {presence.label && <Text style={[base.copy, s.centered, presence.online && s.online]}>{presence.label}</Text>}
          {group && <Text style={[base.copy, s.centered]}>{group.members.length} {group.members.length === 1 ? 'member' : 'members'}</Text>}
        </View>
        {bot && group?.creator === chat.account.id && !contact.deleted && <AppOnlySetting bot={bot} />}
        {!limited && !application && !group && <ProfileCalls person={contact} openChat={openConversation} />}
        {chooser && <Pressable accessibilityRole="button" accessibilityLabel={'Call ' + contact.name}
          testID="profile-call" onPress={chooser.show} style={({ pressed }) => [s.call, pressed && base.pressed]}>
          <SymbolView name="phone" size={21} tintColor={color.primary} />
          <Text style={s.action}>Group call</Text>
        </Pressable>}
        {mute && <Pressable testID="chat-notifications" accessibilityRole="button"
          onPress={event => chooseChatMute(mute, { anchor: event.currentTarget })}
          style={({ pressed }) => [s.row, s.notifications, pressed && s.pressed]}>
          <View style={s.icon}>
            <SymbolView name={mute.muted ? 'bell.slash' : 'bell'} size={21} tintColor={color.primary} />
          </View>
          <View style={s.flex}>
            <Text style={s.label}>Chat notifications</Text>
            <Text style={base.note}>{mute.status}</Text>
            {!application && !contact.bot && <Text style={base.note}>
              {group ? 'Muting includes mentions and replies. Calls still ring.' : 'Calls still ring when muted.'}
            </Text>}
          </View>
          <SymbolView name="chevron.right" size={13} tintColor={color.muted} />
        </Pressable>}
        {!group && !contact.deleted && !contact.bot && !!contact.bio &&
          <Text selectable style={s.bio}>{contact.bio}</Text>}
        {contact.bot && <BotProfile key={contact.id} person={contact} groupId={groupId} onEdit={editor?.start}
          onOpen={groupId ? view => {
            chat.botUI?.forPeer(groupId)?.select(view);
            router.dismissTo({ pathname: '/conversation', params: { peer: groupId, botView: view.id, groupAppVisit: String(Date.now()) } });
          } : undefined} />}
        {groupId && connection && connection !== 'unavailable' &&
          <GroupMemberAction key={groupId + peer + connection} groupId={groupId} person={contact}
            state={connection} requests={chat.requests} />}
        {limited || application ? null : loading ? <ActivityIndicator color={color.primary} accessibilityLabel="Loading shared media" /> :
          kinds.length ? kinds.map(kind => {
            const label = sharedLabel(kind, counts[kind]);
            return (
              <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label} testID={'shared-' + kind}
                style={({ pressed }) => [s.row, pressed && s.pressed]}
                onPress={() => router.navigate({ pathname: '/shared-media', params: { peer, kind } })}>
                <View style={s.icon}>{kind === 'gifs'
                  ? <Text numberOfLines={1} allowFontScaling={false} style={s.gif}>GIF</Text>
                  : <SymbolView name={icons[kind]} size={21} tintColor={color.text} />}</View>
                <Text style={[s.flex, s.label]}>{label}</Text>
                <SymbolView name="chevron.right" size={13} tintColor={color.muted} />
              </Pressable>
            );
          }) : !group && !contact.bot && <Text style={s.empty}>{contact.saved ? 'No saved media yet' : 'No shared media yet'}</Text>}
        {group && <>
          <View style={s.section}>
            <Text accessibilityRole="header" style={[base.title, s.flex]}>Members</Text>
            {chat.groups && !contact.deleted && <Pressable accessibilityRole="button" accessibilityLabel="Manage group" disabled={groupPhoto.pending}
              onPress={() => setSheet('edit')} style={({ pressed }) => [s.manage, pressed && base.pressed]}>
              <Text style={s.action}>Manage</Text>
            </Pressable>}
          </View>
          {roster.map(person => {
            const invited = group.pending?.some(invitee => invitee.id === person.id);
            const name = invited ? person.name : groupAuthor(contact, person.id).name;
            const mine = person.id === chat.account.id;
            const enabled = !invited && !contact.deleted && !person.deleted;
            return (
              <Pressable key={person.id} disabled={!enabled} accessibilityRole={enabled ? 'button' : undefined}
                accessibilityHint={enabled ? 'Opens profile' : undefined} testID={'group-member-' + person.id}
                onPress={() => router.push(mine ? { pathname: '/profile', params: { fromGroup: '1' } }
                  : { pathname: '/chat-info', params: { peer: person.id, groupId: contact.id } })}
                style={({ pressed }) => [s.row, pressed && s.pressed]}>
                <Avatar person={person} size={36} />
                <View style={s.flex}>
                  <Text numberOfLines={1} ellipsizeMode={name === person.name ? 'tail' : 'middle'} style={s.label}>
                    {mine ? 'You' : name}
                  </Text>
                  {!invited && <MemberPresence person={person} colors={color} />}
                </View>
                {person.id === group.creator ? <Text style={base.note}>Owner</Text> :
                  invited && <Text style={base.note}>Invited</Text>}
                {enabled && <SymbolView name="chevron.right" size={13} tintColor={color.muted} />}
              </Pressable>
            );
          })}
        </>}
      </ProfileBody> : <Text style={s.empty}>Chat unavailable</Text>}
      {chooser?.menu}
      {contact && sheet === 'edit' && group && <GroupEditor existing={contact} close={() => setSheet(undefined)} />}
      {contact && sheet === 'avatar' && <Sheet title="Profile photo" close={() => setSheet(undefined)}>
        <View style={s.portrait}>
          <Avatar person={contact} size={160} />
          <Text selectable style={s.name}>{contact.name}</Text>
        </View>
      </Sheet>}
    </Screen>
  );
  return Platform.OS === 'android' ? <AndroidProfilePage size={portraitSize}>{page}</AndroidProfilePage> : page();
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  content: { width: '100%', maxWidth: 540, alignSelf: 'center', paddingHorizontal: 14 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 8 },
  slot: { width: actionSize },
  identity: { alignItems: 'center', paddingHorizontal: 10, marginBottom: 20 },
  call: { ...base.center, minHeight: actionSize, flexDirection: 'row', gap: 8, marginBottom: 20,
    padding: 10, backgroundColor: color.surface, borderRadius: 16 },
  centered: { textAlign: 'center' },
  name: { ...base.heading, fontSize: 23, letterSpacing: -0.5 },
  bio: { ...base.copy, color: color.text, paddingHorizontal: 10, marginBottom: 20 },
  online: { color: color.online },
  portrait: { ...base.center, flex: 1, gap: 16, paddingHorizontal: 24 },
  empty: { ...base.copy, textAlign: 'center', paddingTop: 28 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 50, paddingHorizontal: 10, paddingVertical: 7, gap: 16 },
  icon: { ...base.center, width: 26 },
  notifications: { marginBottom: 12, paddingVertical: 12, backgroundColor: color.surface, borderRadius: 16 },
  gif: { ...base.title, fontSize: 10, fontWeight: '700', borderWidth: 1.5, borderColor: color.text,
    borderRadius: 4, width: 26, textAlign: 'center', lineHeight: 15 },
  label: { color: color.text, fontSize: 17 },
  pressed: { backgroundColor: color.panel, borderRadius: 14 },
  section: { flexDirection: 'row', alignItems: 'center', marginTop: 18, minHeight: 50,
    paddingHorizontal: 10, paddingTop: 8, borderTopColor: color.line, borderTopWidth: StyleSheet.hairlineWidth },
  manage: { justifyContent: 'center', minHeight: 48 },
  action: { ...base.title, color: color.primary, fontSize: 16 },
}));
