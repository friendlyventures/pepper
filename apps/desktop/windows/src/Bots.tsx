import type { BotView } from '../../../mobile/botUi';
import { useGroupApp } from '../../../mobile/useGroupApp';
import { useId, useRef, useState } from 'react';
import { reviewPair } from '../../shared/botContacts';
import { editableBotVersion, groupBotDetails, botInviteRestriction, botProfileAccess, botReview, botSendError, botStatus, canAddBot, groupBotAccess } from '../../../mobile/bots';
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

function GroupAction({ app }: { app: NonNullable<ReturnType<typeof useGroupApp>> }) {
  return <div className="win-form">
    {app.hint && <p>{app.hint}</p>}
    {app.error && <p role="alert">{app.error}</p>}
    <button className="win-action primary" disabled={app.disabled} onClick={app.submit}>{app.label}</button>
    {app.setupLabel && <button className="win-action" disabled={app.busy} onClick={app.setup}>{app.setupLabel}</button>}
    {app.review && <Dialog data-glass="panel" aria-label={app.confirmLabel} busy={app.busy} dismiss={app.cancel}>
      <div className="win-form win-bot-review">
        <h2>{app.confirmLabel}</h2>
        <p>{app.question}</p>
        <ReviewOptions review={app} disabled={app.busy} submit={app.submit} />
        <div className="win-buttons">
          <button className="win-action" data-initial-focus disabled={app.busy} onClick={app.cancel}>Cancel</button>
          <button className={app.removeLabel ? 'win-action danger' : 'win-action primary'} disabled={app.disabled}
            onClick={app.submit}>{app.confirmLabel}</button>
        </div>
      </div>
    </Dialog>}
  </div>;
}

export function BotNotice({ peer, row, onOpen }: { peer: Person; row: Message; onOpen?: (view: BotView) => void }) {
  const app = useGroupApp(useChat(), onOpen && peer.id, row.botNoticeId, onOpen, row);
  const person = peer.group?.members.find(p => p.bot && p.id === row.botNoticeId);
  return <div className="win-bot-notice"><details>
    <summary>{row.body}</summary>
    {person ? botReview(person, peer) :
      groupBotAccess + ' They can’t read earlier messages or attachments.'}
  </details>{app && <GroupAction app={app} />}</div>;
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

type Naming = { creation?: { label: string; placeholder: string }; nameDraft: string;
  setName: (name: string) => void; nameError?: string; details?: string };

export function ReviewOptions({ review, submit, disabled }: { review: Naming; submit: () => void; disabled?: boolean }) {
  const field = review.creation;
  return <>
    {review.details && <details><summary>What can it see?</summary><p>{review.details}</p></details>}
    {field && <label className="win-form">{field.label}
      <input className="win-field" placeholder={field.placeholder} value={review.nameDraft} disabled={disabled}
        onChange={e => review.setName(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && !review.nameError && !disabled) {
            e.preventDefault();
            submit();
          }
        }} />
      {review.nameError && <span role="alert">{review.nameError}</span>}
    </label>}
  </>;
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
  function confirm(withApp: boolean) {
    const { bots } = chat;
    if (pending.current || working || !eligible || !bots) return;
    pending.current = true;
    setBusy?.(true);
    void perform(async () => {
      try {
        await review.confirm(withApp);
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
    {eligible && <ReviewOptions review={review} disabled={working} submit={() => confirm(true)} />}
    <div className="win-form">
      <button className="win-action primary" type="button" disabled={working || !eligible || !!review.nameError}
        onClick={() => confirm(!!review.chatOnlyLabel)}>{review.confirmLabel}</button>
      {review.chatOnlyLabel && <button className="win-action" type="button" disabled={working || !eligible}
        onClick={() => confirm(false)}>{review.chatOnlyLabel}</button>}
      <button className="win-action" type="button" data-initial-focus disabled={working} onClick={cancel}>Cancel</button>
    </div>
  </div>;
}

export function BotProfile({ person, groupId, onOpen, edit }: { person: Person; groupId?: string; onOpen?: (view: BotView) => void; edit?: () => void }) {
  const chat = useChat();
  const posting = useBotPosting(chat, groupId, person);
  const app = useGroupApp(chat, groupId, person.id, onOpen);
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
  if (groupId) return <section className="win-form win-bot-profile">
    <small>In <bdi>{chat.contacts.find(p => p.id === groupId)?.name}</bdi></small>
    {app && <GroupAction app={app} />}
    <details>
      <summary>Group permissions <span>{posting?.status}</span></summary>
      <div className="win-form">
        <p>{groupBotDetails(person)}</p>
        {posting && <>
          <p>{posting.hint}</p>
          <button className="win-action" disabled={posting.busy || app?.busy} onClick={posting.start}>{posting.action}</button>
        </>}
        {app?.removeLabel && <button className="win-action danger" disabled={app.busy} onClick={app.remove}>{app.removeLabel}</button>}
      </div>
    </details>
    {posting && posting.reviewing && <Dialog data-glass="panel" aria-label={posting.action} busy={posting.busy} dismiss={posting.cancel}>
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
  </section>;
  return <section className="win-form win-bot-profile">
    {bot.description && <p className="win-bot-description">{bot.description}</p>}
    {edit && <button className="win-action" data-edit-bot disabled={working || busy}
      onClick={edit}>Edit bot profile</button>}
    <p>Operated by <bdi>{bot.operator}</bdi></p>
    {saved && <p>Added by your node admin</p>}
    <p>{botProfileAccess}</p>
    {restriction && <p>{restriction}</p>}
    {added && <p role="status">Added to the group.</p>}
    {saved && chat.bots && <>
      {groups.length > 0 && <button className="win-action" disabled={working}
        onClick={() => { setAdded(false); setMode('groups'); }}>Add to group</button>}
      {(blocked || !editableBotVersion(contact)) && <button className={blocked ? 'win-action' : 'win-action danger'} disabled={working}
        onClick={() => { setAdded(false); if (blocked) block(false); else setMode('block'); }}>
        {blocked ? 'Unblock bot' : 'Block bot'}
      </button>}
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
