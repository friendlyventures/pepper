import type { BotView } from '../botUi';
import { useGroupApp } from '../useGroupApp';
import { createContext, type ReactNode, useContext, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { editableBotVersion, groupBotDetails, botInviteRestriction, canAddBot } from '../bots';
import { useChat } from '../chatContext';
import { GroupCreationError, type Person } from '../model';
import { useBotInvite } from '../useBotInvite';
import { SettingsSwitch } from './AppearancePicker';
import { showAlert } from '../showAlert';
import { useBotPosting } from '../useBotPosting';
import { Sheet } from './Screen';
import { themedStyles } from './theme';
import { Avatar, noScrollIndicators } from './ui';

export function BotInfo({ person, group = false, intro = false }: { person: Person; group?: boolean; intro?: boolean }) {
  const { base, s } = useStyles();
  const bot = person.bot;
  if (!bot) return null;
  return <>
    {bot.assigned && <Text style={base.note}>Added by your node admin</Text>}
    {!!bot.description && <Text style={[s.description, intro && s.intro]}>{bot.description}</Text>}
    <Text style={[base.copy, intro && s.intro]}>{group
      ? `${person.name} sees new text that mentions or replies to it and reactions to its own posts in this group. `
      : `${person.name} receives your direct messages and reactions to its posts. `}{bot.operator} runs this bot and may process this data outside Pepper, including with AI services.</Text>
  </>;
}

export function GroupUpdates({ review }: {
  review: Pick<ReturnType<typeof useBotInvite>, 'allowUpdates' | 'setUpdates' | 'updatesHint'>;
}) {
  const { base, s } = useStyles();
  return <View style={s.updates}>
    <View style={s.flex}>
      <Text style={base.title}>Allow updates</Text>
      <Text style={base.note}>{review.updatesHint}</Text>
    </View>
    <SettingsSwitch accessibilityLabel="Allow updates" accessibilityHint={review.updatesHint}
      testID="group-bot-updates" value={review.allowUpdates} onValueChange={review.setUpdates} />
  </View>;
}

// Reuse the existing native presentation. A second modal can get lost during
// transitions on iOS. Only confirm against the latest saved contact and roster.
type Review = { bot: Person; group: Person };

type Naming = { creation?: { label: string; placeholder: string }; nameDraft: string;
  setName: (name: string) => void; nameError?: string; details?: string };

export function ReviewOptions({ review, submit, disabled }: {
  review: Naming; submit: () => void; disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const field = review.creation;
  const { color: c } = useStyles();
  return <>
    {review.details && <View style={{ gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} focusable
        disabled={disabled} onPress={() => setExpanded(!expanded)} style={{ paddingVertical: 5 }}>
        <Text style={{ color: c.primary, fontWeight: '600' }}>{expanded ? 'Hide access details' : 'What can it see?'}</Text>
      </Pressable>
      {expanded && <Text style={{ color: c.muted }}>{review.details}</Text>}
    </View>}
    {field && <View style={{ gap: 5, width: '100%' }}>
      <Text style={{ color: c.text, fontWeight: '600' }}>{field.label}</Text>
      <TextInput accessibilityLabel={field.label} placeholder={field.placeholder} placeholderTextColor={c.muted}
        value={review.nameDraft} editable={!disabled} onChangeText={review.setName} autoCorrect={false}
        returnKeyType="done" onSubmitEditing={() => { if (!review.nameError && !disabled) submit(); }}
        style={{ color: c.text, paddingHorizontal: 10, borderColor: c.line, borderRadius: 10, borderWidth: 1, minHeight: 44 }} />
      {!!review.nameError && <Text accessibilityRole="alert" style={{ color: c.error }}>{review.nameError}</Text>}
    </View>}
  </>;
}

export function BotGroupSheet({ choice, cancel, done, title, close, back, children, pending: saving }: {
  choice?: Review; cancel: () => void; done: () => void;
  title: string; close: () => void; back?: () => void; children: ReactNode; pending?: boolean;
}) {
  const chat = useChat();
  const review = useBotInvite(chat, choice && { bot: choice.bot, target: choice.group });
  const { base, s } = useStyles();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  async function confirm(withApp: boolean) {
    if (busy.current || !review.eligible) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await review.confirm(withApp);
      review.reset();
      done();
    } catch (reason) {
      setError(reason instanceof GroupCreationError ? reason.message : 'Couldn’t add this bot. Try again.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const dismiss = () => { if (!busy.current) { review.reset(); setError(''); cancel(); } };
  return <Sheet title={title} close={close} back={choice ? dismiss : back} pending={pending || saving}>
    {choice ? <ScrollView {...noScrollIndicators} contentContainerStyle={s.review}>
      <View style={s.card}>
        <Avatar person={choice.bot} size={72} />
        <Text style={s.title} accessibilityRole="header">Add {choice.bot.name} to {choice.group.name}?</Text>
        <Text accessibilityRole={review.eligible ? undefined : 'alert'} style={review.eligible ? base.copy : s.error}>
          {review.explanation}
        </Text>
        {!pending && review.eligible && review.canAllowUpdates && <GroupUpdates review={review} />}
        {!pending && review.eligible && !!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
        {review.eligible && <ReviewOptions review={review} disabled={pending} submit={() => confirm(true)} />}
        {(review.eligible || pending) && <Pressable accessibilityRole="button" testID="bot-confirm" onPress={() => confirm(!!review.chatOnlyLabel)} disabled={pending || !!review.nameError}
          style={({ pressed }) => [s.button, s.primary, (pending || pressed) && base.pressed]}>
          <Text style={s.confirm}>{pending ? 'Adding…' : review.confirmLabel}</Text>
        </Pressable>}
        {review.eligible && review.chatOnlyLabel && <Pressable accessibilityRole="button" disabled={pending}
          onPress={() => confirm(false)} style={s.button}><Text style={s.link}>{review.chatOnlyLabel}</Text></Pressable>}
        <Pressable accessibilityRole="button" onPress={dismiss} disabled={pending} style={s.button}>
          <Text style={s.link}>Cancel</Text>
        </Pressable>
      </View>
    </ScrollView> : children}
  </Sheet>;
}

export const GroupTab = createContext<((view: BotView) => void) | undefined>(undefined);

export function GroupAppNotice({ group, id, row }: { group: string; id: string; row: import('../model').Message }) {
  const choose = useContext(GroupTab);
  const app = useGroupApp(useChat(), choose && group, id, choose, row);
  return app ? <GroupAction app={app} /> : null;
}

function GroupAction({ app }: { app: NonNullable<ReturnType<typeof useGroupApp>> }) {
  const { base, s } = useStyles();
  return <View style={s.profile}>
    {!!app.hint && <Text style={base.copy}>{app.hint}</Text>}
    {app.review && <ReviewOptions review={app} disabled={app.busy} submit={app.submit} />}
    {!!app.error && <Text accessibilityRole="alert" style={s.error}>{app.error}</Text>}
    {app.review && <Text style={base.copy}>{app.question}</Text>}
    <Pressable accessibilityRole="button" disabled={app.disabled} onPress={app.submit}
      style={({ pressed }) => [s.button, s.primary, (app.disabled || pressed) && base.pressed]}>
      <Text style={s.confirm}>{app.review ? app.confirmLabel : app.label}</Text>
    </Pressable>
    {!!app.setupLabel && !app.review && <Pressable accessibilityRole="button" disabled={app.busy} onPress={app.setup} style={s.action}>
      <Text style={s.link}>{app.setupLabel}</Text>
    </Pressable>}
    {app.review && <Pressable accessibilityRole="button" disabled={app.busy} onPress={app.cancel} style={s.button}>
      <Text style={s.link}>Cancel</Text>
    </Pressable>}
  </View>;
}

export function BotProfile({ person, groupId, onOpen, onEdit }: { person: Person; groupId?: string; onOpen?: (view: BotView) => void; onEdit?: () => void }) {
  const chat = useChat();
  const { contacts, bots, account } = chat;
  const [details, expand] = useState(false);
  const posting = useBotPosting(chat, groupId, person);
  const app = useGroupApp(chat, groupId, person.id, onOpen);
  const { base, s } = useStyles();
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState<Review>();
  const [pending, setPending] = useState(false);
  const saved = contacts.find(p => p.id === person.id && !!p.bot?.assigned);
  const blocked = person.bot?.blocked;
  const eligible = saved && bots ? contacts.filter(p => p.group && canAddBot(saved, p, account.id)) : [];

  const restriction = saved && bots && botInviteRestriction(saved, contacts, account.id);

  async function changeBlock() {
    if (!bots || pending || !saved) return;
    setPending(true);
    try {
      await bots.block(saved.id, !blocked);
    } catch {
      showAlert('Couldn’t update bot', 'Check your connection and try again.');
    } finally {
      setPending(false);
    }
  }

  if (groupId) return <View style={s.profile}>
    <Text style={base.note}>In {contacts.find(p => p.id === groupId)?.name}</Text>
    {app && !posting?.reviewing && <GroupAction app={app} />}
    {posting?.reviewing ? <>
      <Text style={base.title}>{posting.question}</Text>
      <Text style={base.copy}>{posting.explanation}</Text>
      {!!posting.error && <Text accessibilityRole="alert" style={s.error}>{posting.error}</Text>}
      <Pressable accessibilityRole="button" disabled={posting.busy} onPress={posting.confirm}
        style={({ pressed }) => [s.button, s.primary, (posting.busy || pressed) && base.pressed]}>
        <Text style={s.confirm}>{posting.busy ? 'Saving…' : posting.action}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={posting.busy} onPress={posting.cancel} style={s.button}>
        <Text style={s.link}>Cancel</Text>
      </Pressable>
    </> : !app?.review && <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => expand(!details)}
        style={[s.row, { flexWrap: 'wrap' }]}>
        <Text style={[base.title, { flexGrow: 1 }]}>Group permissions</Text>
        <Text style={base.note}>{posting?.status} {details ? '⌃' : '›'}</Text>
      </Pressable>
      {details && <>
        <Text style={base.copy}>{groupBotDetails(person)}</Text>
        {posting && <>
          <Text style={base.note}>{posting.hint}</Text>
          <Pressable accessibilityRole="button" disabled={posting.busy || app?.busy} onPress={posting.start} style={s.action}>
            <Text style={s.link}>{posting.action}</Text>
          </Pressable>
        </>}
        {app?.removeLabel && <Pressable accessibilityRole="button" disabled={app.busy} onPress={app.remove} style={s.action}>
          <Text style={s.error}>{app.removeLabel}</Text>
        </Pressable>}
      </>}
    </>}
  </View>;
  return <View style={s.profile}>
    <BotInfo person={person} group={!!groupId} />
    {onEdit && <Pressable accessibilityRole="button" testID="edit-bot-profile"
      disabled={pending} onPress={onEdit} style={({ pressed }) => [s.action, (pending || pressed) && base.pressed]}>
      <Text style={s.link}>Edit bot profile</Text>
    </Pressable>}
    {!!restriction && <Text style={base.note}>{restriction}</Text>}
    {!!eligible.length && <Pressable accessibilityRole="button" testID="bot-add-to-group"
      disabled={pending} onPress={() => setPicking(true)} style={({ pressed }) => [s.action, pressed && base.pressed]}>
      <Text style={s.link}>Add to group</Text>
    </Pressable>}
    {saved && bots && (blocked || !editableBotVersion(saved)) && saved.bot?.status !== 'removed' &&
      <Pressable accessibilityRole="button" disabled={pending} onPress={() => blocked ? void changeBlock() :
        showAlert('Block ' + person.name + '?', 'This stops direct messages on all your devices. The bot stays in its groups.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Block', style: 'destructive', onPress: changeBlock },
        ])} style={({ pressed }) => [s.action, (pending || pressed) && base.pressed]}>
        <Text style={[s.link, !blocked && s.error]}>{blocked ? 'Unblock bot' : 'Block bot'}</Text>
      </Pressable>}
    {picking && <BotGroupSheet choice={choice} cancel={() => setChoice(undefined)}
      done={() => { setChoice(undefined); setPicking(false); }} title="Add to group" close={() => setPicking(false)}>
        <FlatList {...noScrollIndicators} data={eligible} keyExtractor={item => item.id}
          ListEmptyComponent={<Text style={[base.copy, s.row]}>No eligible groups.</Text>}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => saved && setChoice({ bot: saved, group: item })}
            style={({ pressed }) => [s.row, pressed && base.pressed]}>
            <Avatar person={item} size={42} />
            <Text style={[base.title, s.flex]}>{item.name}</Text>
          </Pressable>} />
      </BotGroupSheet>}
  </View>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  flex: { flex: 1 },
  updates: { flexDirection: 'row', gap: 12, alignItems: 'center', alignSelf: 'stretch' },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10 },
  review: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 18 },
  card: { width: '100%', maxWidth: 440, backgroundColor: color.panel, borderRadius: 24, padding: 20, gap: 12, alignItems: 'center' },
  title: { ...base.title, fontSize: 21, textAlign: 'center' },
  button: { ...base.center, minHeight: 48, alignSelf: 'stretch', padding: 8 },
  primary: { borderRadius: 16, backgroundColor: color.primary },
  confirm: { ...base.title, textAlign: 'center', color: color.onPrimary },
  profile: { gap: 10, marginHorizontal: 10, marginBottom: 14 },
  description: { ...base.copy, color: color.text },
  intro: { maxWidth: 300, textAlign: 'center' },
  action: { minHeight: 48, justifyContent: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  link: { ...base.title, color: color.primary },
  error: { color: color.error },
}));
