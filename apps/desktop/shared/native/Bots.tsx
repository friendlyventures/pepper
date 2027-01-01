import type { BotView } from '../../../mobile/botUi';
import { useGroupApp } from '../../../mobile/useGroupApp';
import React, { useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { reviewPair } from '../botContacts';
import { editableBotVersion, groupBotDetails, botInviteRestriction, botProfileAccess, botReview, botSendError, botStatus, canAddBot, groupBotAccess } from '../../../mobile/bots';
import { GroupCreationError, type ChatsProps, type Message, type Person } from '../../../mobile/model';
import { useBotInvite } from '../../../mobile/useBotInvite';
import { useBotPosting } from '../../../mobile/useBotPosting';

type Colors = { line: string; primary: string; text: string; muted: string; selection: string; error: string };
// Nested reviews are part of the current pane. Let its keyboard shortcut
// and Back button consume the innermost step before leaving that pane.
export const BotBack = React.createContext<React.RefObject<(() => void) | null> | null>(null);

export function useBotBack(cancel?: () => void) {
  const ref = React.useContext(BotBack);
  React.useLayoutEffect(() => {
    if (!ref || !cancel) return;
    ref.current = cancel;
    return () => { if (ref.current === cancel) ref.current = null; };
  }, [ref, cancel]);
}

type Controls = {
  Updates: React.ComponentType<{
    review: Pick<ReturnType<typeof useBotInvite>, 'allowUpdates' | 'setUpdates' | 'updatesHint'>;
  }>;
  Button: React.ComponentType<{
    label: string; onPress: () => void; disabled?: boolean; danger?: boolean; primary?: boolean;
  }>;
  c: Colors;
};

export function BotBadge({ c }: Pick<Controls, 'c'>) {
  return <View style={{ borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2, backgroundColor: c.selection }}>
    <Text style={{ color: c.primary, fontWeight: '600', fontSize: 11 }}>Bot</Text>
  </View>;
}

function GroupAction({ app, c, Button }: Pick<Controls, 'c' | 'Button'> & {
  app: NonNullable<ReturnType<typeof useGroupApp>>;
}) {
  return <View style={{ gap: 8 }}>
    {!!app.hint && <Text style={{ color: c.text }}>{app.hint}</Text>}
    {app.review && <Text style={{ color: c.text }}>{app.question}</Text>}
    {app.review && <ReviewOptions review={app} c={c} disabled={app.busy} submit={app.submit} />}
    {!!app.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{app.error}</Text>}
    <Button primary={!app.review || !app.removeLabel} danger={app.review && !!app.removeLabel}
      label={app.review ? app.confirmLabel : app.label} disabled={app.disabled} onPress={app.submit} />
    {!!app.setupLabel && !app.review && <Button label={app.setupLabel} disabled={app.busy} onPress={app.setup} />}
    {app.review && <Button label="Cancel" disabled={app.busy} onPress={app.cancel} />}
  </View>;
}

export function BotNotice({ peer, row, c, chat, Button, onOpen }: Pick<Controls, 'c' | 'Button'> & {
  peer: Person; row: Message; chat: ChatsProps; onOpen?: (view: BotView) => void;
}) {
  const app = useGroupApp(chat, onOpen && peer.id, row.botNoticeId, onOpen, row);
  const [expanded, setExpanded] = useState(false);
  const person = peer.group?.members.find(p => p.bot && p.id === row.botNoticeId);
  return <View style={{ alignSelf: 'center', maxWidth: 400 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} focusable
    accessibilityHint="Show or hide bot access details" onPress={() => setExpanded(!expanded)}
    style={({ pressed }) => ({ alignSelf: 'center', padding: 10, gap: 5, maxWidth: 400, opacity: pressed ? 0.7 : 1 })}>
    <Text style={{ color: c.muted, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>{row.body}</Text>
    {expanded && <Text style={{ color: c.muted, fontSize: 12, textAlign: 'center' }}>
      {person ? botReview(person, peer) : groupBotAccess + ' They can’t read earlier messages or attachments.'}
    </Text>}
    </Pressable>
    {app && <GroupAction app={app} c={c} Button={Button} />}
  </View>;
}

export function BotIntro({ person, c }: { person: Person; c: Colors }) {
  return <View style={{ gap: 6, alignItems: 'center', paddingHorizontal: 20 }}>
    <Text style={{ color: c.text, fontWeight: '600' }}>{botStatus(person)}</Text>
    <Text style={{ color: c.muted, textAlign: 'center' }}>
      {person.bot?.operator} runs this bot and may process your messages and reactions outside Pepper, including with AI services.
    </Text>
    {!botSendError(person) && <Text style={{ color: c.muted, textAlign: 'center' }}>Try “What can you help me with?”</Text>}
  </View>;
}

type Review = Controls & {
  chat: ChatsProps; id: string; group: string; cancel: () => void; done: () => void;
  setBusy?: (busy: boolean) => void;
};

// If the operator, bot or group changes under an open review, require
// a new choice. A live status change alone doesn’t invalidate consent.
type Naming = { creation?: { label: string; placeholder: string }; nameDraft: string;
  setName: (name: string) => void; nameError?: string; details?: string };

export function ReviewOptions({ review, submit, disabled, c }: {
  review: Naming; submit: () => void; disabled?: boolean; c: Colors;
}) {
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const field = review.creation;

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
      <TextInput enableFocusRing={false} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        accessibilityLabel={field.label} placeholder={field.placeholder} placeholderTextColor={c.muted}
        value={review.nameDraft} editable={!disabled} onChangeText={review.setName} autoCorrect={false}
        returnKeyType="done" onSubmitEditing={() => { if (!review.nameError && !disabled) submit(); }}
        style={{ color: c.text, fontSize: 14, paddingHorizontal: 10, paddingVertical: 7, borderColor: focused ? c.primary : c.line, borderRadius: 10, borderWidth: 1, minHeight: 34 }} />
      {!!review.nameError && <Text accessibilityRole="alert" style={{ color: c.error }}>{review.nameError}</Text>}
    </View>}
  </>;
}

export function BotReview({ chat, id, group, c, Button, Updates, cancel, done, setBusy }: Review) {
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  useBotBack(() => { if (!pending.current) cancel(); });
  const pair = reviewPair(chat, id, group);
  const [choice] = useState(pair);
  const review = useBotInvite(chat, choice);
  const eligible = !!choice && review.eligible;
  async function confirm(withApp: boolean) {
    if (!eligible || pending.current || !chat.bots) return;
    pending.current = true;
    setBusy?.(true);
    setWorking(true);
    setError('');
    try {
      await review.confirm(withApp);
      done();
    } catch (cause) {
      setError(cause instanceof GroupCreationError ? cause.message : 'Couldn’t add the bot. Please try again.');
    } finally {
      setWorking(false);
      setBusy?.(false);
      pending.current = false;
    }
  }
  return <View style={{ gap: 12, paddingVertical: 12 }}>
    <Text accessibilityRole="header" style={{ color: c.text, fontWeight: '600', fontSize: 16 }}>
      {working ? 'Adding bot…' : eligible ? 'Add ' + choice.bot.name + ' to ' + choice.target.name + '?' : 'Bot unavailable'}
    </Text>
    {!working && <Text accessibilityRole={eligible ? undefined : 'alert'} style={{ color: eligible ? c.muted : c.error }}>
      {review.explanation}
    </Text>}
    {eligible && !working && review.canAllowUpdates && <Updates review={review} />}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.error }}>{error}</Text>}
    {eligible && <ReviewOptions review={review} c={c} disabled={working} submit={() => confirm(true)} />}
    <View style={{ gap: 6 }}>
      <Button label={review.confirmLabel} primary disabled={working || !eligible || !!review.nameError} onPress={() => confirm(!!review.chatOnlyLabel)} />
      {review.chatOnlyLabel && <Button label={review.chatOnlyLabel} disabled={working || !eligible} onPress={() => confirm(false)} />}
      {!review.chatOnlyLabel && <Button label="Cancel" disabled={working} onPress={cancel} />}
    </View>
  </View>;
}

export function BotProfile({ person, groupId, onOpen, chat, c, Button, Updates, edit }: Controls & {
  person: Person; groupId?: string; onOpen?: (view: BotView) => void; chat: ChatsProps; edit?: () => void;
}) {
  const [mode, setMode] = useState<'groups' | 'block'>();
  const [target, setTarget] = useState<string>();
  const [feedback, setFeedback] = useState('');
  const [working, setWorking] = useState(false);
  const [details, expand] = useState(false);
  const posting = useBotPosting(chat, groupId, person);
  const app = useGroupApp(chat, groupId, person.id, onOpen);
  useBotBack(app?.review || app?.busy ? app.cancel : posting?.reviewing || posting?.busy ? posting.cancel : mode && !target ? () => { if (!working) setMode(undefined); } : undefined);
  const contact = chat.contacts.find(p => p.id === person.id && p.bot);
  const bot = contact?.bot ?? person.bot;
  if (!bot) return null;
  const saved = !!contact?.bot?.assigned && !contact.deleted && bot.status !== 'removed';
  const eligible = saved && contact ? chat.contacts.filter(p => p.group && canAddBot(contact, p, chat.account.id)) : [];
  const restriction = saved && contact && botInviteRestriction(contact, chat.contacts, chat.account.id);
  const blocked = !!bot.blocked;
  async function block() {
    if (working || !chat.bots || !saved) return;
    setWorking(true);
    setFeedback('');
    try {
      await chat.bots.block(person.id, !blocked);
      setMode(undefined);
    } catch {
      setFeedback('Couldn’t change your block setting. Please try again.');
    } finally {
      setWorking(false);
    }
  }
  if (groupId) return <View style={{ gap: 10, paddingVertical: 12 }}>
    <Text style={{ color: c.muted, fontWeight: '600', fontSize: 13 }}>In {chat.contacts.find(p => p.id === groupId)?.name}</Text>
    {app && !posting?.reviewing && <GroupAction app={app} c={c} Button={Button} />}
    {posting?.reviewing ? <>
      <Text style={{ color: c.text, fontWeight: '600' }}>{posting.question}</Text>
      <Text style={{ color: c.muted }}>{posting.explanation}</Text>
      {!!posting.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{posting.error}</Text>}
      <Button label={posting.busy ? 'Saving' : posting.action} primary disabled={posting.busy} onPress={posting.confirm} />
      <Button label="Cancel" disabled={posting.busy} onPress={posting.cancel} />
    </> : !app?.review && <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} focusable
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', paddingVertical: 12,
          borderTopWidth: 1, borderColor: c.line }} onPress={() => expand(!details)}>
        <Text style={{ color: c.text, fontWeight: '600', flexGrow: 1 }}>Group permissions</Text>
        <Text style={{ color: c.muted }}>{posting?.status} {details ? '⌃' : '›'}</Text>
      </Pressable>
      {details && <>
        <Text style={{ color: c.muted }}>{groupBotDetails(person)}</Text>
        {posting && <>
          <Text style={{ color: c.muted }}>{posting.hint}</Text>
          <Button label={posting.action} disabled={posting.busy || app?.busy} onPress={posting.start} />
        </>}
        {app?.removeLabel && <Button danger label={app.removeLabel} disabled={app.busy} onPress={app.remove} />}
      </>}
    </>}
  </View>;
  return <View style={{ gap: 10, paddingVertical: 12 }}>
    {!!bot.description && <Text style={{ color: c.text }}>{bot.description}</Text>}
    {edit && !mode && <Button label="Edit bot profile" disabled={working} onPress={edit} />}
    <Text style={{ color: c.muted }}>Operated by {bot.operator}</Text>
    {saved && <Text style={{ color: c.muted }}>Added by your node admin</Text>}
    <Text style={{ color: c.muted }}>
      {botProfileAccess}
    </Text>
    {!!restriction && <Text style={{ color: c.muted }}>{restriction}</Text>}
    {!!feedback && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{feedback}</Text>}
    {target ? <BotReview chat={chat} Updates={Updates} c={c} Button={Button} id={person.id} group={target}
      cancel={() => setTarget(undefined)} done={() => {
        setTarget(undefined);
        setMode(undefined);
        setFeedback('Added to the group.');
      }} /> : saved && chat.bots && (mode === 'groups' ? <>
      <Text style={{ color: c.text, fontWeight: '600' }}>Choose a group you own</Text>
      {!eligible.length && <Text style={{ color: c.muted }}>No eligible groups.</Text>}
      {eligible.map(p => <Button key={p.id} label={p.name} onPress={() => setTarget(p.id)} />)}
      <Button label="Cancel" onPress={() => setMode(undefined)} />
    </> : mode === 'block' && !blocked ? <>
      <Text style={{ color: c.text }}>Stop direct messages? This won’t remove the bot from groups or recall earlier messages.</Text>
      <Button label="Block bot" danger disabled={working} onPress={block} />
      <Button label="Cancel" disabled={working} onPress={() => setMode(undefined)} />
    </> : <>
      {!!eligible.length && <Button label="Add to group" onPress={() => { setFeedback(''); setMode('groups'); }} />}
      {(blocked || !editableBotVersion(contact)) && <Button label={blocked ? 'Unblock bot' : 'Block bot'} disabled={working} danger={!blocked}
        onPress={() => { setFeedback(''); if (blocked) void block(); else setMode('block'); }} />}
    </>)}
  </View>;
}
