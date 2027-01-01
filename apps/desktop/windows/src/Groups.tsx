import type { useRequestReplies } from '../../shared/useRequestReplies';
import { groupChoices } from '../../shared/botContacts';
import { joinAudience } from '../../../mobile/profileBio';
import { BotBadge, BotReview, GroupUpdates, ReviewOptions } from './Bots';
import { groupBotAccess } from '../../../mobile/bots';
import { useGroupBots } from '../../../mobile/useGroupBots';
import { Dialog } from './Dialog';
import { PanelHeader, Sheet } from './Sheet';
import { useEffect, useRef, useState } from 'react';
import { Camera, Check, ChevronRight, Circle, X } from 'lucide-react';
import { useChat } from '../../../mobile/chatContext';
import { maxMembers, useGroupDetails } from '../../shared/useGroupDetails';
import './groups.css';
import { draftGroupAvatar } from '../../../mobile/groups';
import type { Group, GroupActions, Person } from '../../../mobile/model';
import { validDisplayName } from '../../../mobile/pairing';
import { useProfilePresence } from '../../../mobile/useProfilePresence';
import { Avatar } from './Avatar';
import { PhotoPicker } from './PhotoActions';
import { useAction } from './useAction';

export function Invitations({ actions, select, working, replies }: {
  actions: GroupActions; select: (id: string) => void; working: boolean; replies: ReturnType<typeof useRequestReplies>;
}) {
  const { contacts } = useChat();
  const [joining, setJoining] = useState<string>();
  useEffect(() => {
    if (joining && contacts.some(p => p.id === joining)) select(joining);
  }, [joining, contacts, select]);
  return <>
    {actions.invitations.length > 0 && <h2>Group invitations</h2>}
    {actions.invitations.map(invite => <section key={invite.id} className="win-group-invitation">
      <div className="win-group-row">
        <Avatar person={invite.inviter} size={32}/>
        <div>
          <strong><bdi>{invite.name}</bdi></strong>
          <p>Invited by <bdi>{invite.inviter.name}</bdi></p>
        </div>
      </div>
      <p>{joinAudience}</p>
      <div className="win-group-row">
        <button className="win-action primary" disabled={working} onClick={() => replies.perform(invite.id, async () => {
          await actions.respond(invite.id, true);
          setJoining(invite.id);
          return 'Accepted. The group will appear in Chats when you join.';
        })}>Join</button>
        <button className="win-action" disabled={working} onClick={() => replies.perform(invite.id, async () => {
          await actions.respond(invite.id, false);
          return 'Invitation declined.';
        })}>Decline</button>
      </div>
      {replies.feedback(invite.id)}
    </section>)}
  </>;
}

export function GroupPicker({ actions, cancel, done, existing, nested }: {
  actions: GroupActions; cancel: () => void; done: (id: string) => void; existing?: Group; nested?: boolean;
}) {
  const { working, perform, feedback } = useAction();
  const [botId, setBotId] = useState<string>();
  const [botBusy, setBotBusy] = useState(false);
  const chat = useChat();
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [photo, setPhoto] = useState<string>();
  const [picked, setPicked] = useState<string[]>([]);
  const picks = useGroupBots(chat, !existing);
  const { review } = picks;
  const form = useRef<HTMLFormElement>(null);
  // Create stays in the header while the error and recovery action scroll with the form.
  const issue = !existing && !review && !!(feedback || picks.error);
  useEffect(() => {
    if (issue) form.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  }, [issue]);
  const { choices: eligible, members, count: peopleCount } = groupChoices(chat, existing, picked);
  const count = peopleCount + picks.ids.length;
  const avatar = !existing && <Avatar person={draftGroupAvatar(chat.account, eligible, [...members, ...picks.ids], photo, title)} size={48}/>;
  // A native Escape can close a dialog even when its cancel event is not
  // cancelable. Give each step its own modal and keep the search above it.
  const name = title.trim();
  const invalid = !!name && !validDisplayName(name);
  const valid = !working && !review && !picks.error && count <= maxMembers && !invalid &&
    (members.length > 0 || (!existing && !!name));
  const withBots = !existing && eligible.some(p => p.bot);
  const search = withBots ? 'Search contacts, bots and apps' : 'Search contacts';
  const section = picks.section(eligible, query);
  const { people, bots } = section;
  function isSelected(person: Person) {
    return person.bot ? !!picks.selected(person.id) : members.includes(person.id);
  }
  function locked(person: Person) {
    return working || (!!existing && !!person.bot && members.length > 0) || (!isSelected(person) && count >= maxMembers);
  }
  function toggle(person: Person) {
    if (locked(person)) return;
    const { id } = person;
    if (person.bot) return existing ? setBotId(id) : picks.toggle(person);
    if (members.includes(id)) setPicked(members.filter(member => member !== id));
    else if (count < maxMembers) setPicked([...members, id]);
  }
  function row(p: Person) {
    const selected = isSelected(p);
    const addBot = existing && p.bot;
    const label = withBots && p.bot && (picks.label(p.id) ?? p.bot.operator);
    return <button className="win-member" type="button" key={p.id} role={addBot ? undefined : 'checkbox'}
      aria-checked={addBot ? undefined : selected} aria-haspopup={p.bot && !selected ? 'dialog' : undefined}
      disabled={locked(p)} title={p.id} onClick={() => toggle(p)}>
      <Avatar person={p} size={32}/>
      <span className="win-member-name">
        <bdi className="win-truncate">{p.name}</bdi>
        {label && <small className="win-truncate"><bdi>{label}</bdi></small>}
      </span>
      {eligible.some(other => other.id !== p.id && other.name.toLowerCase() === p.name.toLowerCase()) &&
        <small>{p.id.slice(0, 6)}</small>}
      {addBot ? <BotBadge/> : selected ? <span className="win-group-check"><Check size={13} strokeWidth={3}/></span> :
        <Circle size={18} className="win-group-circle"/>}
    </button>;
  }
  const heading = existing ? 'Add members' : 'New group';
  return <Sheet title={heading} busy={working || botBusy} dismiss={botId ? () => setBotId(undefined) : review?.cancel ?? cancel}>
    <PanelHeader title={heading} back={nested} dismiss={cancel} busy={working} action={
      <button form="win-group-editor" className="win-action primary" disabled={!valid}>{existing ? 'Invite' : 'Create'}</button>
    } />
    <div className="win-center win-settings">
      <form ref={form} id="win-group-editor" className="win-form win-group-picker" onSubmit={e => {
        e.preventDefault();
        if (valid) void perform(async () => {
          if (existing) {
            await actions.add(existing.id, members);
            done(existing.id);
          } else {
            const created = await picks.create(actions, members, name || undefined, photo);
            done(created.id);
          }
          return '';
        });
      }}>
        {!existing && <div className="win-new-group">
          <div className="win-draft-avatar">
            {actions.canCreateGroupPhoto ? <PhotoPicker disabled={working} label={photo ? 'Change group photo' : 'Add group photo'}
              perform={perform} failure="Couldn’t open the photo. Try a JPEG, PNG or WebP under 40 MB."
              pick={async image => { setPhoto(image); return ''; }}>
              {avatar}<span><Camera size={12}/></span>
            </PhotoPicker> : avatar}
            {photo && <button type="button" disabled={working} title="Remove group photo" aria-label="Remove group photo"
              className="win-remove-avatar" onClick={() => setPhoto(undefined)}><X size={13}/></button>}
          </div>
          <input className="win-field" value={title} data-initial-focus autoFocus aria-invalid={invalid} disabled={working}
            placeholder={members.length ? 'Group name (optional)' : 'Group name'} aria-label="Group name"
            onChange={e => setTitle(e.target.value)}/>
        </div>}
        {invalid && <p role="alert">Choose a shorter name without special formatting.</p>}
        {!existing && !members.length && (picks.ids.length
          ? !name && <p>Name your group or add a contact.</p>
          : <p>Choose contacts or name a group just for you.</p>)}
        {existing && chat.messages.some(m => m.recipient === existing.id) &&
          <p>People can see chat history. {groupBotAccess}</p>}
        {feedback}
        {picks.error && <>
          <p role="alert">{picks.error}</p>
          <button type="button" className="win-action" disabled={working} onClick={picks.removeStale}>Remove unavailable bots and apps</button>
        </>}
        <div className="win-members-heading"><h2>Members</h2><span>{count} of {maxMembers}</span></div>
        {eligible.length > 0 && <input className="win-field" type="search" disabled={working} placeholder={search} autoFocus={!!existing} data-initial-focus={!!existing}
          aria-label={search} value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat && people.length + bots.length === 1) {
              if (people.length) toggle(people[0]);
              else if (section.expanded) toggle(bots[0]);
            }
          }} />}
        <div className="win-members">
          {section.visible && <>
            <button type="button" className="win-group-bots" aria-expanded={section.expanded}
              disabled={working} onClick={section.toggle}>
              {section.label}
              {section.count ? <small>{section.count} selected</small> :
                <span aria-hidden>{bots.slice(0, 3).map(person => <Avatar key={person.id} person={person} size={22}/>)}</span>}
              <ChevronRight size={16}/>
            </button>
            {section.expanded && bots.map(row)}
          </>}
          {withBots && people.length > 0 && <h3>Contacts</h3>}
          {people.map(row)}
          {!people.length && !bots.length && <p>{eligible.length ? 'No matches' : 'No more contacts to invite.'}</p>}
        </div>
      </form>
    </div>
    {botId && existing && <Dialog key="review" className="win-add-members" aria-label="Add bot to group"
      busy={botBusy} dismiss={() => setBotId(undefined)}>
      <BotReview id={botId} group={existing.id} setBusy={setBotBusy}
        cancel={() => setBotId(undefined)} done={() => done(existing.id)} />
    </Dialog>}
    {review && <Dialog data-glass="panel" aria-label={review.title} dismiss={review.cancel}>
      <div className="win-form win-bot-review win-group-bot-review">
        <div className="win-group-row">
          <Avatar person={review.person} size={36}/>
          <h2 tabIndex={-1} data-initial-focus>{review.title}</h2>
        </div>
        <p role={review.stale ? 'alert' : undefined}>{review.explanation}</p>
        {review.canAllowUpdates && !review.stale && <GroupUpdates review={review} />}
        {!review.stale && <ReviewOptions review={review} submit={() => review.confirm(true)} />}
        <div className="win-form">
          <button type="button" className="win-action primary" disabled={review.stale || !!review.nameError}
            onClick={() => review.confirm(!!review.chatOnlyLabel)}>{review.confirmLabel}</button>
          {review.chatOnlyLabel && <button type="button" className="win-action" disabled={review.stale}
            onClick={() => review.confirm(false)}>{review.chatOnlyLabel}</button>}
          <button type="button" className="win-action" onClick={review.cancel}>Cancel</button>
        </div>
      </div>
    </Dialog>}
  </Sheet>;
}

function MemberPresence({ person }: { person: Person }) {
  const { online, label } = useProfilePresence(person, useChat(), 'member');
  return label && <small className={online ? 'win-profile-online' : undefined}>{label}</small>;
}

export function GroupMembers({ actions, peer, close, openMember }: {
  actions: GroupActions; peer: Group; close: () => void; openMember: (id: string, row: HTMLButtonElement) => void;
}) {
  const { account } = useChat();
  const { working, perform, feedback } = useAction();
  const { members, pending, member, title, setTitle, setConfirm, canSave, invalid, save, canAdd, canLeave, leaving } =
    useGroupDetails(peer, account, actions, working, perform);
  const [adding, setAdding] = useState(false);
  function row(person: Person, invited: boolean) {
    const { key, name, label, enabled, creator, canRemove, removing, remove } = member(person, invited);
    return <div key={key} className="win-group-entry">
      <div className="win-member-row">
        <button type="button" className="win-member" disabled={!enabled} title={person.id} data-member={person.id}
          aria-label={enabled ? 'View profile of ' + name + (person.bot ? ', Bot' : '') : undefined}
          onClick={event => openMember(person.id, event.currentTarget)}>
          <Avatar person={person} size={32}/>
          <span className="win-member-name">
            <bdi className="win-truncate">{name}</bdi>
            {invited ? <small>Invited</small> : <MemberPresence person={person}/>}
          </span>
          {creator && <small>Creator</small>}
          {enabled && <ChevronRight size={14}/>}
        </button>
        {canRemove && !removing && <button className="win-action" disabled={working}
          aria-label={label + ' ' + name} onClick={() => setConfirm(key)}>{label}…</button>}
      </div>
      {canRemove && removing && <div className="win-group-row win-group-confirm">
        <button className="win-action" autoFocus disabled={working} onClick={() => setConfirm(undefined)}>Keep</button>
        <button className="win-action danger" disabled={working} onClick={remove}>{label}</button>
      </div>}
    </div>;
  }
  return <>
    <section className="win-form win-profile-members">
      <form className="win-group-row" onSubmit={event => { event.preventDefault(); save(); }}>
        <input className="win-field" value={title} onChange={e => setTitle(e.target.value)} disabled={working}
          aria-label="Group name" aria-invalid={invalid} placeholder="Group name"/>
        <button className="win-action" disabled={!canSave}>Save</button>
      </form>
      {invalid && <p role="alert">Choose a shorter name without special formatting.</p>}
      {feedback}
      <div className="win-members-heading">
        <h2>Members · {members.length}</h2>
        {canAdd && <button className="win-action" aria-label="Add members" disabled={working} onClick={() => setAdding(true)}>Add members</button>}
      </div>
      {members.map(person => row(person, false))}
      {pending.map(person => row(person, true))}
      {canLeave && (leaving ? <>
        <p>Leave this group? You’ll need a new invitation to return.</p>
        <div className="win-group-row">
          <button className="win-action" autoFocus disabled={working} onClick={() => setConfirm(undefined)}>Cancel</button>
          <button className="win-action danger" disabled={working} onClick={() => perform(async () => {
            await actions.leave(peer.id);
            close();
            return '';
          })}>Leave group</button>
        </div>
      </> : <button className="win-action danger" disabled={working} onClick={() => setConfirm('leave')}>Leave group…</button>)}
    </section>
    {adding && canAdd && <GroupPicker existing={peer} actions={actions} cancel={() => setAdding(false)}
      done={() => setAdding(false)}/>}
  </>;
}
