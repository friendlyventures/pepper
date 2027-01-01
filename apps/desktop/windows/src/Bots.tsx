import { useId, useRef, useState } from 'react';
import { reviewPair } from '../../shared/botContacts';
import { botInviteRestriction, botProfileAccess, botReview, botSendError, botStatus, canAddBot, groupBotAccess } from '../../../mobile/bots';
import { useChat } from '../../../mobile/chatContext';
import { useBotInvite } from '../../../mobile/useBotInvite';
import { useBotPosting } from '../../../mobile/useBotPosting';
import type { Message, Person } from '../../../mobile/model';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';
import { useAction } from './useAction';
import './bots.css';

export function BotBadge() {
  return <span className="win-bot-badge">Bot</span>;
}

export function BotNotice({ peer, row }: { peer: Person; row: Message }) {
  const person = peer.group?.members.find(p => p.bot && p.id === row.botNoticeId);
  return <details className="win-bot-notice">
    <summary>{row.body}</summary>
    {person ? botReview(person, peer) :
      groupBotAccess + ' They can’t read earlier messages or attachments.'}
  </details>;
}

export function BotIntro({ person }: { person: Person }) {
  return <div className="win-bot-notice win-bot-intro">
    <strong>{botStatus(person)}</strong>
    <div><bdi>{person.bot?.operator}</bdi> runs this bot and may process your messages and reactions outside Pepper, including with AI services.</div>
    {!botSendError(person) && <div>Try “What can you help me with?”</div>}
  </div>;
}

export function GroupUpdates({ review }: {
  review: Pick<ReturnType<typeof useBotInvite>, 'allowUpdates' | 'setUpdates' | 'updatesHint'>;
}) {
  const updatesHint = useId();
  return <label className="win-setting-row">
    <span className="win-setting-detail">Allow updates<small id={updatesHint}>{review.updatesHint}</small></span>
    <input type="checkbox" role="switch" aria-label="Allow updates" aria-describedby={updatesHint}
      checked={review.allowUpdates} onChange={e => review.setUpdates(e.target.checked)}/>
  </label>;
}

export function BotReview({ id, group, cancel, done, setBusy }: {
  id: string; group: string; cancel: () => void; done: () => void; setBusy?: (busy: boolean) => void;
}) {
  const chat = useChat();
  const pending = useRef(false);
  const { working, perform, feedback } = useAction();
  // An operator or authorization change invalidates consent, even while the review is open.
  const pair = reviewPair(chat, id, group);
  const [choice] = useState(pair);
  const review = useBotInvite(chat, choice);
  const eligible = !!choice && review.eligible;
  function confirm() {
    const { bots } = chat;
    if (pending.current || working || !eligible || !bots) return;
    pending.current = true;
    setBusy?.(true);
    void perform(async () => {
      try {
        await review.confirm();
        done();
        return '';
      } finally {
        pending.current = false;
        setBusy?.(false);
      }
    }, 'Couldn’t add the bot. Please try again.');
  }
  return <div className="win-form win-bot-review">
    <h2>{working ? 'Adding bot…' : eligible ?
      <>Add <bdi>{choice.bot.name}</bdi> to <bdi>{choice.target.name}</bdi>?</> : 'Bot unavailable'}</h2>
    {!working && <p role={eligible ? undefined : 'alert'}>{review.explanation}</p>}
    {eligible && !working && review.canAllowUpdates && <GroupUpdates review={review} />}
    {feedback}
    <div className="win-buttons">
      <button className="win-action" type="button" data-initial-focus disabled={working} onClick={cancel}>Cancel</button>
      <button className="win-action primary" type="button" disabled={working || !eligible} onClick={confirm}>
        {review.confirmLabel}
      </button>
    </div>
  </div>;
}

export function BotProfile({ person, groupId, edit }: { person: Person; groupId?: string; edit?: () => void }) {
  const chat = useChat();
  const posting = useBotPosting(chat, groupId, person);
  const [mode, setMode] = useState<'groups' | 'block'>();
  const [target, setTarget] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const { working, perform, feedback } = useAction();
  const contact = chat.contacts.find(p => p.id === person.id && p.bot);
  const bot = contact?.bot ?? person.bot;
  if (!bot) return null;
  const saved = !!contact?.bot?.assigned && !contact.deleted && bot.status !== 'removed';
  const groups = saved && contact ? chat.contacts.filter(p => p.group && canAddBot(contact, p, chat.account.id)) : [];
  const restriction = saved && contact && botInviteRestriction(contact, chat.contacts, chat.account.id);
  const blocked = !!bot.blocked;
  function close() {
    setTarget(undefined);
    setMode(undefined);
  }
  function block(value: boolean) {
    const { bots } = chat;
    if (!bots || !saved || working || blocked === value) return;
    void perform(async () => {
      await bots.block(person.id, value);
      close();
      return '';
    }, 'Couldn’t change your block setting. Please try again.');
  }
  return <section className="win-form win-bot-profile">
    {bot.description && <p className="win-bot-description">{bot.description}</p>}
    {edit && <button className="win-action" data-edit-bot disabled={working || busy || posting?.busy}
      onClick={edit}>Edit bot profile</button>}
    <p>Operated by <bdi>{bot.operator}</bdi></p>
    {saved && <p>Added by your node admin</p>}
    <p>{botProfileAccess}</p>
    {restriction && <p>{restriction}</p>}
    {added && <p role="status">Added to the group.</p>}
    {posting && <>
      <strong>{posting.status}</strong>
      <button className="win-action" disabled={posting.busy || working} onClick={posting.start}>{posting.action}…</button>
      {/* Use the same native dialog as blocking for keyboard focus, Escape and backdrop dismissal. */}
      {posting.reviewing && <Dialog data-glass="panel" aria-label={posting.action} busy={posting.busy} dismiss={posting.cancel}>
        <div className="win-form win-bot-review">
          <h2>{posting.question}</h2>
          <p>{posting.explanation}</p>
          {posting.error && <p role="alert">{posting.error}</p>}
          <div className="win-buttons">
            <button className="win-action" data-initial-focus disabled={posting.busy} onClick={posting.cancel}>Cancel</button>
            <button className="win-action" disabled={posting.busy} onClick={posting.confirm}>{posting.busy ? 'Saving…' : posting.action}</button>
          </div>
        </div>
      </Dialog>}
    </>}
    {saved && chat.bots && <>
      {groups.length > 0 && <button className="win-action" disabled={working}
        onClick={() => { setAdded(false); setMode('groups'); }}>Add to group…</button>}
      <button className={blocked ? 'win-action' : 'win-action danger'} disabled={working}
        onClick={() => { setAdded(false); if (blocked) block(false); else setMode('block'); }}>
        {blocked ? 'Unblock bot' : 'Block bot…'}
      </button>
    </>}
    {!mode && feedback}
    {mode === 'groups' && <Dialog key={target ?? 'choose'} data-glass="panel" aria-label="Add bot to group" busy={busy} dismiss={() => target ? setTarget(undefined) : close()}>
      {target ? <BotReview id={person.id} group={target} setBusy={setBusy} cancel={() => setTarget(undefined)}
        done={() => { close(); setAdded(true); }} /> : <div className="win-form win-bot-groups">
        <h2>Choose a group you own</h2>
        {!groups.length && <p>No eligible groups.</p>}
        {groups.map(group => <button className="win-member" key={group.id} onClick={() => setTarget(group.id)}>
          <Avatar person={group} size={32}/><bdi className="win-truncate">{group.name}</bdi>
        </button>)}
        <button className="win-action" onClick={close}>Cancel</button>
      </div>}
    </Dialog>}
    {mode === 'block' && <Dialog data-glass="panel" aria-label="Block bot" busy={working} dismiss={close}>
      <div className="win-form win-bot-review">
        <h2>Stop direct messages?</h2>
        <p>This won’t remove the bot from groups or recall earlier messages.</p>
        {feedback}
        <div className="win-buttons">
          <button className="win-action" data-initial-focus disabled={working} onClick={close}>Cancel</button>
          <button className="win-action danger" disabled={working || !saved || blocked} onClick={() => block(true)}>Block bot</button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
