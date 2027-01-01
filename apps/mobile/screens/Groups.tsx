import { Sheet } from './Screen';
import { useRouter } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { showAlert } from '../showAlert';

import { groupBotPhotos, botStatus, canAddBot, canSelectGroupBot, groupBotAccess } from '../bots';
import { useChat } from '../chatContext';
import { draftGroupAvatar, groupAuthor } from '../groups';
import { MemberPresence } from '../MemberPresence';
import { GroupCreationError, type GroupActions, type GroupInvite, type Person } from '../model';
import { NodeError } from '../nodeApi';
import { joinAudience } from '../profileBio';
import { useGroupBots } from '../useGroupBots';
import { useAvatarPicker } from './AvatarCrop';
import { BotGroupSheet, GroupUpdates, ReviewOptions } from './Bots';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar, noScrollIndicators } from './ui';

function useAction() {
  const [pending, setPending] = useState(false);
  async function run(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    try {
      await action();
    } catch (error) {
      const reason = error instanceof NodeError
        ? [403, 409, 410].includes(error.status) ? 'The group changed. Check the member list and try again.'
          : 'Check your connection and try again.'
        : error instanceof Error ? error.message : 'Try again.';
      showAlert(error instanceof GroupCreationError ? 'Couldn’t create group' : 'Couldn’t update group', reason);
    } finally {
      setPending(false);
    }
  }
  return { pending, run };
}

export function useGroupPhoto(person: Person | undefined, size: number, disabled = false,
  stage?: (photo?: string) => void) {
  const chat = useChat();
  const { groups, setBusy } = chat;
  const [choosing, setChoosing] = useState(false);
  const { base, color, s } = useStyles();
  const { pending, run } = useAction();
  const { pick, editor } = useAvatarPicker();
  if (!person || person.deleted || !groups || (!stage && person.group?.photoVersion === undefined)) {
    return { pending, portrait: null };
  }
  const photos = stage ? [] : groupBotPhotos(chat, person);
  const hasPhoto = stage ? !!person.photo : !!person.group?.photoVersion || !!person.group?.photoBot;

  const change = (remove: boolean) => run(async () => {
    setBusy(true);
    try {
      const photo = remove ? null : await pick();
      if (photo === undefined) return;
      if (stage) stage(photo ?? undefined);
      else await groups.setPhoto(person.id, photo);
    } finally {
      setBusy(false);
    }
  });
  function edit() {
    Keyboard.dismiss();
    if (photos.length) return setChoosing(true);
    if (stage && !hasPhoto) return void change(false);
    showAlert('Group photo', 'Everyone in the group can see and change this photo.', [
      { text: hasPhoto ? 'Change photo' : 'Choose photo', onPress: () => void change(false) },
      ...(hasPhoto ? [{ text: 'Remove photo', style: 'destructive' as const, onPress: () => void change(true) }] : []),
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  // On compact portraits the badge needs its own space so the fourth
  // member remains visible and the entire camera stays inside the hit area.
  const compact = size <= 48;
  const portrait = (
    <Pressable onPress={edit} disabled={pending || disabled} accessibilityRole="button"
      accessibilityLabel={hasPhoto ? 'Edit group photo' : 'Add group photo'}
      accessibilityState={{ busy: pending, disabled: pending || disabled }}
      style={({ pressed }) => [compact && s.compactPortrait, (pressed || disabled) && base.pressed]}>
      <Avatar person={person} size={size} />
      <View style={[s.camera, compact && s.compactCamera]}>
        {pending ? <ActivityIndicator size="small" color={color.onPrimary} />
          : <SymbolView name="camera.fill" size={compact ? 12 : 14} tintColor={color.onPrimary} />}
      </View>
    </Pressable>
  );
  const linked = photos.find(option => option.selected);
  return { pending, portrait: <>{portrait}{editor}
    {linked && <Text style={base.note}>Using {linked.member.name}’s photo</Text>}
    {choosing && <Sheet title="Group photo" pending={pending} close={() => setChoosing(false)}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={s.card}>
        <Text style={base.note}>Everyone in the group sees this photo. Linked photos follow changes automatically. Choosing another photo ends the link.</Text>
        {photos.map(option => <Pressable key={option.member.id} accessibilityRole="button"
          accessibilityState={{ selected: option.selected }} disabled={pending || option.selected}
          style={s.row} onPress={() => run(async () => {
            await option.choose();
            setChoosing(false);
          })}>
          <Avatar person={option.member} size={36} />
          <Text style={[s.flex, option.selected ? base.note : s.link]}>
            {option.selected ? 'Using ' + option.member.name + '’s photo' : option.label}
          </Text>
        </Pressable>)}
        <Pressable accessibilityRole="button" disabled={pending} style={s.row} onPress={() => {
          setChoosing(false);
          void change(false);
        }}><Text style={s.link}>Choose a photo</Text></Pressable>
        {hasPhoto && <Pressable accessibilityRole="button" disabled={pending} style={s.row} onPress={() => {
          setChoosing(false);
          void change(true);
        }}><Text style={s.danger}>Remove photo</Text></Pressable>}
      </ScrollView>
    </Sheet>}
  </> };

}

export function GroupInvitation({ invite, actions }: { invite: GroupInvite; actions: GroupActions }) {
  const { base, s } = useStyles();
  const { pending, run } = useAction();
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Avatar person={invite.inviter} size={42} />
        <View style={s.flex}>
          <Text style={base.title}>{invite.name}</Text>
          <Text style={base.note}>Invited by {invite.inviter.name}</Text>
        </View>
      </View>
      <Text style={base.note}>{joinAudience}</Text>
      <View style={s.row}>
        <Pressable accessibilityRole="button" disabled={pending}
          style={({ pressed }) => [s.secondary, s.flex, (pending || pressed) && base.pressed]}
          onPress={() => run(() => actions.respond(invite.id, false))}>
          <Text style={s.link}>Decline</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={pending}
          style={({ pressed }) => [s.primary, s.flex, (pending || pressed) && base.pressed]}
          onPress={() => run(() => actions.respond(invite.id, true))}>
          <Text style={s.confirm}>Join</Text>
        </Pressable>
      </View>
    </View>
  );
}

type EditorProps = { close: () => void; back?: () => void; page?: { title: string; pending: boolean } } & (
  | { creating: boolean; open: (peer: Person) => void; children: ReactNode; existing?: never }
  | { existing: Person; creating?: never; open?: never; children?: never }
);

function CreationReview({ review }: { review: NonNullable<ReturnType<typeof useGroupBots>['review']> }) {
  const { base, s } = useStyles();
  return <ScrollView {...noScrollIndicators} contentContainerStyle={s.content}>
    <View style={s.review}>
      <Avatar person={review.person} size={64} />
      <Text accessibilityRole="header" style={[base.title, s.center]}>{review.title}</Text>
      <Text accessibilityRole={review.stale ? 'alert' : undefined} style={review.stale ? s.danger : base.copy}>
        {review.explanation}
      </Text>
      {review.canAllowUpdates && !review.stale && <GroupUpdates review={review} />}
      {!review.stale && <ReviewOptions review={review} submit={() => review.confirm(true)} />}
      {!review.stale && <Pressable accessibilityRole="button" disabled={!!review.nameError} testID="group-bot-confirm" onPress={() => review.confirm(!!review.chatOnlyLabel)}
        style={({ pressed }) => [s.primary, s.full, pressed && base.pressed]}>
        <Text style={[s.confirm, s.center]}>{review.confirmLabel}</Text>
      </Pressable>}
      {!review.stale && review.chatOnlyLabel && <Pressable accessibilityRole="button" onPress={() => review.confirm(false)}
        style={({ pressed }) => [s.secondary, s.full, pressed && base.pressed]}>
        <Text style={s.link}>{review.chatOnlyLabel}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" onPress={review.cancel}
        style={({ pressed }) => [s.secondary, s.full, pressed && base.pressed]}>
        <Text style={s.link}>Cancel</Text>
      </Pressable>
    </View>
  </ScrollView>;
}

// Keep one native sheet mounted while moving from New message into the picker.
// Presenting a second modal while the first is dismissing drops it on iOS.
export function GroupEditor({ children, creating, existing, close, open, back, page }: EditorProps) {
  const { base, color, s } = useStyles();
  const chat = useChat();
  const { groups, bots, account, contacts, setBusy } = chat;
  const picks = useGroupBots(chat, !!creating);
  const [choice, setChoice] = useState<{ bot: Person; group: Person }>();
  const { pending: saving, run } = useAction();
  const [draft, setDraft] = useState<string>();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [selected, select] = useState<string[]>([]);
  const [query, search] = useState('');
  const [title, setTitle] = useState<string>();
  const group = existing?.group;
  const editing = creating || !!group;
  useEffect(() => {
    if (!editing) return;
    setBusy(true);
    return () => setBusy(false);
  }, [editing, setBusy]);
  const owner = group?.creator === account.id;
  const roster = [...(group?.members ?? []), ...(group?.pending ?? [])];
  const available = !editing ? [] : contacts.filter(p => p.bot
    ? bots && (creating ? canSelectGroupBot(p) : adding && existing && canAddBot(p, existing, account.id))
    : !p.deleted && !p.saved && !p.group && p.id !== account.id && !roster.some(m => m.id === p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const section = picks.section(available, query);
  const sections = creating && available.some(person => person.bot);
  const { width, fontScale } = useWindowDimensions();
  const compact = sections && width / fontScale < 300;
  const searchLabel = sections ? 'Search contacts, bots and apps' : 'Search contacts';
  const capacity = 10 - (group ? roster.length : 1);
  const picking = creating || adding;
  const botsOnly = adding && available.length > 0 && available.every(person => !!person.bot);
  const chosen = selected.filter(id => available.some(p => !p.bot && p.id === id));
  const members = creating ? [...chosen, ...picks.ids] : chosen;
  const preview = creating ? draftGroupAvatar(account, available, members, draft, title) : existing;
  const photo = useGroupPhoto(preview, 48, saving, creating && groups?.canCreateGroupPhoto ? setDraft : undefined);
  const pending = saving || photo.pending;
  const value = title ?? group?.title ?? '';
  const name = value.trim();
  const tooLong = new TextEncoder().encode(name).length > 100;
  const canSubmit = !pending && !picks.error && !picks.review && (adding ? chosen.length > 0 :
    !tooLong && (creating ? !!name || chosen.length > 0 : !!name && name !== group?.title)) && members.length <= capacity;

  function finishAdding() {
    setAdding(false);
    select([]);
    search('');
  }

  function submit() {
    if (!groups || !canSubmit) return;
    Keyboard.dismiss();
    void run(async () => {
      if (creating) {
        open(await picks.create(groups, chosen, name || undefined, draft));
      } else if (existing && adding) {
        await groups.add(existing.id, chosen);
        finishAdding();
      } else if (existing) {
        await groups.rename(existing.id, name);
        close();
      }
    });
  }

  function remove(person: Person, invited: boolean) {
    if (!existing || !groups) return;
    const action = invited ? 'Cancel invitation' : 'Remove';
    showAlert(invited ? 'Cancel invitation for ' + person.name + '?' : 'Remove ' + person.name + '?',
      invited ? undefined : 'They can keep messages they already received.', [
        { text: 'Keep', style: 'cancel' },
        { text: action, style: 'destructive', onPress: () => run(() => groups.remove(existing.id, person.id)) },
      ]);
  }

  function leave() {
    if (!existing || !groups) return;
    showAlert('Leave ' + existing.name + '?', 'You’ll need an invitation to rejoin.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => run(async () => {
        await groups.leave(existing.id);
        close();
        router.dismissTo('/');
      }) },
    ]);
  }

  const rows = !picking ? roster : section.visible && section.expanded
    ? [...section.bots, ...section.people] : section.people;
  const showSave = picking || title !== undefined && name !== (group?.title ?? '');
  return (
    <BotGroupSheet title={!editing ? page?.title ?? 'New message' : creating ? 'New group' : adding ? 'Add members' : 'Group details'}
      close={close} back={picks.review?.cancel ?? (adding ? finishAdding : back)} pending={pending || page?.pending} choice={choice} cancel={() => setChoice(undefined)}
      done={() => { setChoice(undefined); finishAdding(); }}>
      {!editing ? children : !groups ? <Text style={s.note}>Group controls unavailable.</Text> :
      picks.review ? <CreationReview review={picks.review} /> :
      <FlatList {...noScrollIndicators} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag" data={rows} contentContainerStyle={s.content} keyExtractor={item => item.id}
        ListHeaderComponent={<View style={s.header}>
          {!adding && <View style={s.row}>
            {preview && (photo.portrait ?? <Avatar person={preview} size={48} />)}
            <TextInput accessibilityLabel="Group name" testID="group-name" style={[s.field, s.flex]}
              value={value} onChangeText={setTitle} editable={!pending}
              placeholder={existing?.name ?? (chosen.length ? 'Group name (optional)' : 'Group name')}
              placeholderTextColor={color.muted} returnKeyType="done" />
          </View>}
          {!adding && tooLong && <Text style={s.danger}>Choose a shorter name.</Text>}
          {creating && !name && !chosen.length && !!picks.ids.length && !picks.error &&
            <Text style={base.note}>Name your group or add a contact.</Text>}
          {!!picks.error && <View>
            <Text style={s.danger} accessibilityRole="alert">{picks.error}</Text>
            <Pressable accessibilityRole="button" disabled={pending} style={s.action} onPress={picks.removeStale}>
              <Text style={s.link}>Remove unavailable bots and apps</Text>
            </Pressable>
          </View>}
          {adding && <Text style={base.copy}>{botsOnly
            ? groupBotAccess
            : available.some(p => p.bot)
            ? 'People can see the full history. Add bots separately. ' + groupBotAccess
            : 'New members can see the full chat history.'}</Text>}
          {showSave && !botsOnly && <View style={s.row}>
            {adding && <Pressable accessibilityRole="button" disabled={pending} style={s.secondary} onPress={finishAdding}>
              <Text style={s.link}>Cancel</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" disabled={!canSubmit} testID="group-submit" onPress={submit}
              style={({ pressed }) => [s.primary, !canSubmit && s.disabled, pressed && base.pressed]}>
              <Text style={s.confirm}>{saving ? 'Saving…' : creating ? 'Create group' : adding ? 'Invite' : 'Save name'}</Text>
            </Pressable>
          </View>}
          <View style={s.row}>
            <Text style={[base.title, s.flex]}>{picking && !sections ? 'Contacts' : 'Members'}</Text>
            {botsOnly ? <Pressable accessibilityRole="button" style={s.action} onPress={finishAdding}>
              <Text style={s.link}>Cancel</Text>
            </Pressable> : picking ? <Text style={base.note}>{members.length} of {capacity} selected</Text> :
              owner && capacity > 0 && <Pressable accessibilityRole="button" disabled={pending} style={s.action} onPress={() => setAdding(true)}>
                <SymbolView name="person.badge.plus" size={19} tintColor={color.primary} />
                <Text style={s.link}>Add members</Text>
              </Pressable>}
          </View>
          {picking && available.length > 0 && <TextInput accessibilityLabel={searchLabel} style={s.field}
            value={query} onChangeText={search} placeholder={compact ? 'Search' : searchLabel} placeholderTextColor={color.muted}
            autoCorrect={false} autoCapitalize="none" returnKeyType="search" />}
          {section.visible && <Pressable accessibilityRole="button" testID="group-bots"
            accessibilityState={{ expanded: section.expanded, disabled: pending }}
            style={({ pressed }) => [s.row, s.disclosure, pressed && base.pressed]} disabled={pending}
            onPress={() => { Keyboard.dismiss(); section.toggle(); }}>
            <Text style={[base.title, s.flex]}>{section.label}</Text>
            {section.count ? <Text style={base.note} accessibilityLabel={section.count + ' selected'}>
              {compact ? section.count : section.count + ' selected'}
            </Text> :
              !section.expanded && <View style={s.peeks} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {section.bots.slice(0, 3).map(person => <View key={person.id} style={s.peek}>
                  <Avatar person={person} size={24} />
                </View>)}
              </View>}
            <SymbolView name={section.expanded ? 'chevron.down' : 'chevron.right'} size={14} tintColor={color.muted} />
          </Pressable>}
        </View>}
        ListEmptyComponent={section.visible ? undefined : <Text style={s.note}>{query ? 'No matches' : creating
          ? 'Name the group to start with just you.' : 'No other contacts to invite.'}</Text>}
        renderItem={({ item, index }) => {
          const checked = members.includes(item.id);
          const disabled = pending || (!checked && members.length >= capacity);
          const invited = !!group?.pending?.some(p => p.id === item.id);
          const me = item.id === account.id;
          const member = existing && !picking && !invited ? groupAuthor(existing, item.id) : item;
          const identity = <>
            <Avatar person={item} size={40} />
            <View style={s.flex}>
              <Text style={base.title} numberOfLines={1} ellipsizeMode={member.name === item.name ? 'tail' : 'middle'}>
                {me ? 'You' : member.name}
              </Text>
              {invited && <Text style={base.note}>Invited</Text>}
              {item.bot ? <Text style={base.note}>{creating ? picks.label(item.id) ?? item.bot.operator :
                picking ? 'Bot · ' + item.bot.operator : botStatus(item)}</Text>
                : !picking && !invited && <MemberPresence person={item} colors={color} />}
              {(picking || invited) && rows.some(p => p.id !== item.id && p.name === item.name) && <Text style={base.note}>{item.id.slice(0, 10)}…</Text>}
            </View>
          </>;
          if (adding && item.bot) return (
            <Pressable accessibilityRole="button" disabled={disabled || !!chosen.length}
              style={({ pressed }) => [s.person, (disabled || !!chosen.length) && s.disabled, pressed && base.pressed]}
              onPress={() => { Keyboard.dismiss(); if (existing) setChoice({ bot: item, group: existing }); }}>
              {identity}
              <Text style={s.link}>Add</Text>
            </Pressable>
          );
          if (picking) return <>
            {sections && !item.bot && (!index || rows[index - 1].bot) &&
              <Text accessibilityRole="header" style={s.section}>Contacts</Text>}
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} disabled={disabled}
              style={({ pressed }) => [s.person, disabled && s.disabled, pressed && base.pressed]}
              onPress={() => {
                if (item.bot) {
                  Keyboard.dismiss();
                  picks.toggle(item);
                } else select(checked ? chosen.filter(id => id !== item.id) : [...chosen, item.id]);
              }}>
              {identity}
              <View style={[s.check, checked && s.checked]}>
                {checked && <SymbolView name="checkmark" weight="bold" size={16} tintColor={color.onPrimary} />}
              </View>
            </Pressable>
          </>;
          return <View style={s.person}>
            {identity}
            {item.id === group?.creator && <Text style={base.note}>Creator</Text>}
            {owner && !me && <Pressable accessibilityRole="button" disabled={pending} style={s.action}
              onPress={() => remove(member, invited)} accessibilityLabel={(invited ? 'Cancel invitation for ' : 'Remove ') + member.name}>
              <Text style={s.danger}>{invited ? 'Cancel' : 'Remove'}</Text>
            </Pressable>}
          </View>;
        }}
        ListFooterComponent={!owner && existing && !adding ? (
          <Pressable accessibilityRole="button" disabled={pending} onPress={leave} style={s.secondary}>
            <Text style={s.danger}>Leave group</Text>
          </Pressable>
        ) : undefined}
      />}
    </BotGroupSheet>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  camera: { ...base.center, position: 'absolute', bottom: -2, right: -2, width: 26, height: 26,
    borderRadius: 13, borderWidth: 2, borderColor: color.background, backgroundColor: color.primary },
  compactPortrait: { paddingRight: 7, paddingVertical: 7 },
  compactCamera: { bottom: 0, right: 0, width: 21, height: 21 },
  content: { padding: 18, paddingBottom: 36 },
  review: { backgroundColor: color.surface, padding: 18, borderRadius: 18, alignItems: 'center', gap: 14 },
  center: { textAlign: 'center' },
  full: { alignSelf: 'stretch' },
  disclosure: { minHeight: 48, paddingHorizontal: 14, backgroundColor: color.surface, borderRadius: 16 },
  peeks: { flexDirection: 'row', marginLeft: 6 },
  peek: { marginLeft: -6, borderRadius: 14, borderColor: color.surface, borderWidth: 2 },
  section: { ...base.note, fontWeight: '600', marginTop: 8, marginBottom: 4 },
  card: { backgroundColor: color.surface, padding: 16, borderRadius: 18, marginHorizontal: 20, marginVertical: 5, gap: 9 },
  header: { gap: 12, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, minHeight: 60 },
  action: { flexDirection: 'row', alignItems: 'center', minHeight: 46, gap: 6 },
  field: { backgroundColor: color.surface, borderRadius: 16, color: color.text,
    fontSize: 16, paddingHorizontal: 14, paddingVertical: 10, minHeight: 46 },
  check: { ...base.center, borderRadius: 12, height: 24, width: 24, borderColor: color.muted, borderWidth: 1 },
  checked: { backgroundColor: color.primary, borderColor: color.primary },
  primary: { ...base.center, flexGrow: 1, minHeight: 46, borderRadius: 16, backgroundColor: color.primary },
  secondary: { ...base.center, flexGrow: 1, minHeight: 46 },
  disabled: { opacity: 0.48 },
  link: { ...base.title, color: color.primary, fontSize: 16 },
  confirm: { ...base.title, color: color.onPrimary },
  danger: { ...base.copy, color: color.error, fontWeight: '600' },
  note: { ...base.copy, padding: 12, textAlign: 'center' },
}));
