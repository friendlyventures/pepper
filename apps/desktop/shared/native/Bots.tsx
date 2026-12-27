import React, { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { reviewPair, sameReview } from '../botContacts';
import { botProfileAccess, botReview, botSendError, botStatus, canAddBot, groupBotAccess } from '../../../mobile/bots';
import type { ChatsProps, Message, Person } from '../../../mobile/model';
import { useBotPosting } from '../../../mobile/useBotPosting';

type Colors = { primary: string; text: string; muted: string; selection: string; error: string };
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

export function BotNotice({ peer, row, c }: { peer: Person; row: Message; c: Colors }) {
  const [expanded, setExpanded] = useState(false);
  const person = peer.group?.members.find(p => p.bot && p.id === row.botNoticeId);
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded }} focusable
    accessibilityHint="Show or hide bot access details" onPress={() => setExpanded(!expanded)}
    style={({ pressed }) => ({ alignSelf: 'center', padding: 10, gap: 5, maxWidth: 400, opacity: pressed ? 0.7 : 1 })}>
    <Text style={{ color: c.muted, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>{row.body}</Text>
    {expanded && <Text style={{ color: c.muted, fontSize: 12, textAlign: 'center' }}>
      {person ? botReview(person, peer) : groupBotAccess + ' They can’t read earlier messages or attachments.'}
    </Text>}
  </Pressable>;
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
export function BotReview({ chat, id, group, c, Button, cancel, done, setBusy }: Review) {
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  useBotBack(() => { if (!pending.current) cancel(); });
  const pair = reviewPair(chat, id, group);
  const [choice] = useState(pair);
  const eligible = !!choice && sameReview(choice, pair);
  async function confirm() {
    if (!eligible || pending.current || !chat.bots) return;
    pending.current = true;
    setBusy?.(true);
    setWorking(true);
    setError('');
    try {
      await chat.bots.addToGroup(id, group);
      done();
    } catch (cause) {
      setError(cause instanceof Error && cause.message || 'Couldn’t add the bot. Please try again.');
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
    {!working && <Text style={{ color: c.muted }}>
      {eligible ? botReview(choice.bot, choice.target) : 'The bot or group changed. Please go back and choose again.'}
    </Text>}
    {eligible && !working && <Text style={{ color: c.muted }}>Everyone in the group will see that {choice.bot.name} joined.</Text>}
    {!!error && <Text accessibilityRole="alert" style={{ color: c.error }}>{error}</Text>}
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
      <Button label="Cancel" disabled={working} onPress={cancel} />
      <Button label={error ? 'Try again' : 'Add to group'} primary disabled={working || !eligible} onPress={confirm} />
    </View>
  </View>;
}

export function BotProfile({ person, groupId, chat, c, Button, edit }: Controls & {
  person: Person; groupId?: string; chat: ChatsProps; edit?: () => void;
}) {
  const [mode, setMode] = useState<'groups' | 'block'>();
  const [target, setTarget] = useState<string>();
  const [feedback, setFeedback] = useState('');
  const [working, setWorking] = useState(false);
  const posting = useBotPosting(chat, groupId, person);
  useBotBack(posting?.reviewing ? posting.cancel : mode && !target ? () => { if (!working) setMode(undefined); } : undefined);
  const contact = chat.contacts.find(p => p.id === person.id && p.bot);
  const bot = contact?.bot ?? person.bot;
  if (!bot) return null;
  const saved = !!contact?.bot?.assigned && !contact.deleted && bot.status !== 'removed';
  const eligible = saved && contact ? chat.contacts.filter(p => p.group && canAddBot(contact, p, chat.account.id)) : [];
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
  return <View style={{ gap: 10, paddingVertical: 12 }}>
    {!!bot.description && <Text style={{ color: c.text }}>{bot.description}</Text>}
    {edit && !mode && !posting?.reviewing && <Button label="Edit bot profile" disabled={working || posting?.busy} onPress={edit} />}
    <Text style={{ color: c.muted }}>Operated by {bot.operator}</Text>
    {saved && <Text style={{ color: c.muted }}>Added by your node admin</Text>}
    <Text style={{ color: c.muted }}>
      {botProfileAccess}
    </Text>
    {!!feedback && <Text accessibilityLiveRegion="polite" style={{ color: c.text }}>{feedback}</Text>}
    {posting && !mode && !posting.reviewing && <>
      <Text style={{ color: c.text, fontWeight: '600' }}>{posting.status}</Text>
      <Button label={posting.action + '…'} disabled={posting.busy || working} onPress={posting.start} />
    </>}
    {posting?.reviewing ? <>
      <Text style={{ color: c.text, fontWeight: '600' }}>{posting.question}</Text>
      <Text style={{ color: c.muted }}>{posting.explanation}</Text>
      {!!posting.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{posting.error}</Text>}
      <Button label={posting.busy ? 'Saving…' : posting.action} primary disabled={posting.busy} onPress={posting.confirm} />
      <Button label="Cancel" disabled={posting.busy} onPress={posting.cancel} />
    </> : target ? <BotReview chat={chat} c={c} Button={Button} id={person.id} group={target}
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
      {!!eligible.length && <Button label="Add to group…" onPress={() => { setFeedback(''); setMode('groups'); }} />}
      <Button label={blocked ? 'Unblock bot' : 'Block bot…'} disabled={working} danger={!blocked}
        onPress={() => { setFeedback(''); if (blocked) void block(); else setMode('block'); }} />
    </>)}
  </View>;
}
