import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { callable } from '../../calling';
import { useChat } from '../../chatContext';
import { groupContactState } from '../../groupContact';
import { groupAuthor, groupMemberProfile } from '../../groups';
import { MemberPresence } from '../../MemberPresence';
import { OnlineDot } from '../../OnlineDot';
import { BotProfileForm } from '../../screens/BotProfileForm';
import { BotProfile } from '../../screens/Bots';
import { callKinds } from '../../screens/CallVideo';
import { useSearchJump } from '../../screens/ChatSearch';
import { useChatHeaderMargins } from '../../screens/ConversationHeader';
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
  const limited = member && member.kind !== 'contact';
  const observe = chat.calls?.observe;
  useFocusEffect(useCallback(() => !limited ? observe?.(peer) : undefined, [limited, observe, peer]));
  const editor = useBotProfileEditor(chat, contact);
  const presence = useProfilePresence(contact, chat);
  const reduceMotion = useReducedMotion();
  const { counts, loading } = useSharedMedia(limited ? '' : contact?.id ?? '', chat);
  const { base, color, s } = useStyles();
  const { vertical, bottom } = useScreen();
  const margins = useChatHeaderMargins();
  const [sheet, setSheet] = useState<'avatar' | 'edit'>();
  const group = contact?.group;
  const groupPhoto = useGroupPhoto(contact, 72);
  const kinds = sharedKinds.filter(kind => counts[kind] > 0);
  const roster = group ? [...group.members, ...(group.pending ?? [])] : [];

  if (contact && editor?.editing) return <BotProfileForm person={contact} editor={editor} />;
  return (
    <Screen extendTop extendBottom>
      <View style={[s.toolbar, margins]}>
        <View style={s.slot}>
          {!vertical && <BackButton label={groupId ? 'Back to group' : fromPins ? 'Back to chats' : 'Back to conversation'} />}
        </View>
        {contact && <View>
          {groupPhoto.portrait ?? (contact.photo ? (
            <Pressable accessibilityRole="button" accessibilityLabel="View profile photo"
              onPress={() => setSheet('avatar')} style={({ pressed }) => pressed && base.pressed}>
              <Avatar person={contact} size={72} />
            </Pressable>
          ) : <Avatar person={contact} size={72} />)}
          <OnlineDot online={presence.online} size={72} colors={color} background={color.background} reduceMotion={reduceMotion} />
        </View>}
        <View style={s.slot}>
          {contact && !groupId && !contact.deleted && <IconButton name="magnifyingglass" label="Search this chat" testID="profile-search"
            onPress={() => {
              // Reuse the mounted conversation, including its unsent draft.
              search.setProfilePeer(peer);
              if ((!fromPins || selected === peer) && router.canGoBack()) router.back();
              else router.replace({ pathname: '/conversation', params: { peer } });
            }} />}
        </View>
      </View>
      {contact ? <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
        <View style={s.identity}>
          <Text selectable accessibilityRole="header" style={[s.name, s.centered]}>{contact.name}</Text>
          {presence.label && <Text style={[base.copy, s.centered, presence.online && s.online]}>{presence.label}</Text>}
          {group && <Text style={[base.copy, s.centered]}>{group.members.length} {group.members.length === 1 ? 'member' : 'members'}</Text>}
        </View>
        {!group && !limited && callable(chat, contact) && <View style={s.calls}>
          {chat.calls?.connectionNotice &&
            <Text style={[base.note, s.centered, { width: '100%' }]}>{chat.calls.connectionNotice}</Text>}
          {callKinds.map(kind => {
            if (!callable(chat, contact, kind)) return null;
            const label = kind === 'voice' ? 'Voice call' : 'Video call';
            return <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label}
              testID={'profile-' + kind + '-call'} onPress={() => {
                if (callable(chat, contact) && callable(chat, contact, kind)) chat.calls?.start(contact.id, kind);
              }}
              style={({ pressed }) => [s.call, pressed && base.pressed]}>
              <SymbolView name={kind === 'voice' ? 'phone' : 'video'} size={21} tintColor={color.primary} />
              <Text style={[s.action, s.centered]}>{label}</Text>
            </Pressable>;
          })}
        </View>}
        {!group && !contact.deleted && !contact.bot && !!contact.bio &&
          <Text selectable style={s.bio}>{contact.bio}</Text>}
        {contact.bot && <BotProfile key={contact.id} person={contact} groupId={groupId} onEdit={editor?.start} />}
        {groupId && connection && connection !== 'unavailable' &&
          <GroupMemberAction key={groupId + peer + connection} groupId={groupId} person={contact}
            state={connection} requests={chat.requests} />}
        {limited ? null : loading ? <ActivityIndicator color={color.primary} accessibilityLabel="Loading shared media" /> :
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
      </ScrollView> : <Text style={s.empty}>Chat unavailable</Text>}
      {contact && sheet === 'edit' && group && <GroupEditor existing={contact} close={() => setSheet(undefined)} />}
      {contact && sheet === 'avatar' && <Sheet close={() => setSheet(undefined)}>
        <View style={s.portrait}>
          <Avatar person={contact} size={160} />
          <Text selectable style={s.name}>{contact.name}</Text>
        </View>
      </Sheet>}
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  content: { width: '100%', maxWidth: 540, alignSelf: 'center', paddingHorizontal: 14 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 8 },
  slot: { width: actionSize },
  identity: { alignItems: 'center', paddingHorizontal: 10, marginBottom: 20 },
  calls: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', marginBottom: 20 },
  call: { ...base.center, minHeight: actionSize, flexGrow: 1, flexBasis: '45%', minWidth: 110,
    padding: 10, gap: 5, backgroundColor: color.surface, borderRadius: 16 },
  centered: { textAlign: 'center' },
  name: { ...base.heading, fontSize: 23, letterSpacing: -0.5 },
  bio: { ...base.copy, color: color.text, paddingHorizontal: 10, marginBottom: 20 },
  online: { color: color.online },
  portrait: { ...base.center, flex: 1, gap: 16, paddingHorizontal: 24 },
  empty: { ...base.copy, textAlign: 'center', paddingTop: 28 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 50, paddingHorizontal: 10, paddingVertical: 7, gap: 16 },
  icon: { ...base.center, width: 26 },
  gif: { ...base.title, fontSize: 10, fontWeight: '700', borderWidth: 1.5, borderColor: color.text,
    borderRadius: 4, width: 26, textAlign: 'center', lineHeight: 15 },
  label: { color: color.text, fontSize: 17 },
  pressed: { backgroundColor: color.panel, borderRadius: 14 },
  section: { flexDirection: 'row', alignItems: 'center', marginTop: 18, minHeight: 50,
    paddingHorizontal: 10, paddingTop: 8, borderTopColor: color.line, borderTopWidth: StyleSheet.hairlineWidth },
  manage: { justifyContent: 'center', minHeight: 48 },
  action: { ...base.title, color: color.primary, fontSize: 16 },
}));
