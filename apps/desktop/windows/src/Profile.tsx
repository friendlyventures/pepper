import { useRequestReplies } from '../../shared/useRequestReplies';
import { useProfileBio } from '../../shared/useProfileBio';
import { profileAudience } from '../../../mobile/profileBio';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type ReactNode } from 'react';
import { Camera, Check, Copy, Pencil, Search, Send, UserRoundPlus, UsersRound, Inbox, X } from 'lucide-react';
import { useChat } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import type { Person } from '../../../mobile/model';
import { ContactLinkActions, ContactReview } from '../../shared/InvitationActions';
import { useContactPicker } from '../../shared/useContactPicker';
import { shareText } from './shareSelection';
import { validDisplayName } from '../../../mobile/pairing';
import { Avatar } from './Avatar';
import { GroupPicker, Invitations } from './Groups';
import { PhotoPicker } from './PhotoActions';
import { useAction } from './useAction';
import { PanelHeader, Sheet } from './Sheet';
import './preferences.css';

function Identity({ person }: { person: Person }) {
  return <div className="win-request">
    <div className="win-person">
      <Avatar person={person} size={36} />
      <strong className="win-truncate"><bdi>{person.name}</bdi></strong>
    </div>
    <code>{person.id}</code>
  </div>;
}

function ContactButton({ label, primary, disabled, onPress }: {
  label: string; primary: boolean; disabled: boolean; onPress: () => void;
}) {
  return <button className={primary ? 'win-action primary' : 'win-action'}
    disabled={disabled} onClick={onPress}>{label}</button>;
}

export type ProfileHandle = { cancelEdit: () => boolean };

function DisplayNameEditor({ close, ref }: { close: () => void; ref: Ref<ProfileHandle> }) {
  const { account, updateName } = useChat();
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  const [draft, setDraft] = useState(account.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const name = draft.trim();
  const valid = validDisplayName(name);
  const hint = name && !valid ? 'Choose a shorter name without special formatting.' : error;

  useLayoutEffect(() => { field.current?.select(); }, []);
  useImperativeHandle(ref, () => ({
    cancelEdit() {
      if (!pending.current) close();
      return true;
    },
  }));

  async function save() {
    // Enter can arrive immediately after the last edit. Validate what’s in the field.
    const value = field.current?.value.trim();
    if (pending.current || !updateName || !value || !validDisplayName(value) || value === account.name.trim()) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await updateName(value);
      close();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Couldn’t save your name. Check your connection and try again.');
      pending.current = false;
      setSaving(false);
      field.current?.focus();
    }
  }

  return <div className="win-display-name" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!pending.current) close();
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      void save();
    }
  }}>
    <button className="win-icon" title="Cancel (Esc)" aria-label="Cancel editing" disabled={saving}
      onClick={close}><X size={17} /></button>
    <textarea ref={field} rows={1} autoFocus dir="auto" placeholder="Display name" aria-label="Display name" aria-invalid={!valid}
      aria-description={profileAudience} aria-describedby={hint ? 'edit-name-hint' : undefined}
      spellCheck={false} autoComplete="off" readOnly={saving} value={draft}
      onChange={event => { setDraft(event.target.value); setError(''); }} />
    <button className="win-icon" title="Save (Enter)" aria-label={saving ? 'Saving…' : 'Save display name'}
      disabled={saving || !updateName || !valid || name === account.name.trim()} onClick={save}><Check size={18} /></button>
    {hint && <p role="alert" id="edit-name-hint">{hint}</p>}
  </div>;
}

export function Profile({ ref }: { ref?: Ref<ProfileHandle> }) {
  const { account, updateName, updatePhoto, connection } = useChat();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>();
  const { working, perform, feedback } = useAction();
  const preview = draft !== undefined;
  const bio = useProfileBio();
  const disabled = working || editing || preview || bio.editing;
  const editBio = useRef<HTMLButtonElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const nameEditor = useRef<ProfileHandle>(null);
  useImperativeHandle(ref, () => ({
    cancelEdit() {
      if (working) return true;
      if (bio.editing) {
        bio.cancel();
        return true;
      }
      if (!preview) return nameEditor.current?.cancelEdit() ?? false;
      setDraft(undefined);
      return true;
    },
  }));
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) edit.current?.focus({ preventScroll: true });
    restoreFocus.current = editing;
  }, [editing]);
  const restoreBio = useRef(false);
  useLayoutEffect(() => {
    if (!bio.editing && restoreBio.current) editBio.current?.focus({ preventScroll: true });
    restoreBio.current = bio.editing;
  }, [bio.editing]);

  useLayoutEffect(() => {
    if (!preview && !working) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!working) setDraft(undefined);
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [preview, working]);

  const picker = {
    disabled, perform, label: account.photo ? 'Change photo…' : 'Add photo…',
    failure: 'Couldn’t open the photo. Try a JPEG, PNG or WebP under 40 MB.',
    pick: async (photo: string) => { setDraft(photo); return ''; },
  };
  const avatar = <Avatar person={preview ? { ...account, photo: draft ?? undefined } : account} size={96} />;
  return <div className="win-center win-settings win-account-pane" role="region" aria-label="My Profile"><div className="win-form win-my-profile">
    <div className="win-person-editor">
      {updatePhoto && !disabled ? <div className="win-draft-avatar" style={{ alignSelf: 'center' }}>
        <PhotoPicker {...picker}>
          {avatar}<span style={{ width: 30, height: 30 }}><Camera size={16} /></span>
        </PhotoPicker>
      </div> : avatar}
      {editing ? <DisplayNameEditor ref={nameEditor} close={() => setEditing(false)} /> :
        <div className="win-display-name">
          {updateName ? <button ref={edit} title="Edit display name" aria-label={'Edit display name, ' + account.name}
            disabled={disabled} onClick={() => setEditing(true)}>
            <bdi>{account.name}</bdi><Pencil size={16} />
          </button> : <bdi>{account.name}</bdi>}
        </div>}
      {updatePhoto && <div className="win-buttons">
        {draft === undefined ? <>
          <PhotoPicker {...picker} />
          {account.photo && <button className="win-action danger" disabled={disabled}
            onClick={() => setDraft(null)}>Remove…</button>}
        </> : <>
          <button className="win-action" disabled={working} onClick={() => setDraft(undefined)}>Cancel</button>
          <button className={'win-action ' + (draft ? 'primary' : 'danger')} disabled={working}
            onClick={() => perform(async () => {
              await updatePhoto(draft);
              setDraft(undefined);
              return draft ? 'Photo updated.' : 'Photo removed.';
            }, 'Couldn’t update the photo. Please try again.')}>{draft ? 'Save photo' : 'Remove photo'}</button>
        </>}
      </div>}
    </div>
    {bio.supported && <section className="win-card win-profile-bio">
      <div className="win-members-heading">
        <h2>Bio</h2>
        {bio.editing ? <p>{bio.counter}</p> :
          <button ref={editBio} className="win-action" disabled={disabled} onClick={bio.start}>{bio.label}</button>}
      </div>
      {bio.editing ? <>
        <textarea autoFocus className="win-field" dir="auto" rows={4} aria-label="Bio" aria-description={profileAudience}
          placeholder="A little about you" value={bio.draft} onChange={event => bio.change(event.target.value)}
          readOnly={bio.saving} aria-invalid={!!bio.error} />
        {bio.error && <p role="alert">{bio.error}</p>}
        <div className="win-buttons">
          <button className="win-action" disabled={bio.saving} onClick={bio.cancel}>Cancel</button>
          <button className="win-action primary" disabled={!bio.canSave} onClick={bio.save}>{bio.saving ? 'Saving…' : 'Save bio'}</button>
        </div>
      </> : account.bio && <div className="win-bio-text" dir="auto">{account.bio}</div>}
      <p>{profileAudience}</p>
    </section>}
    <ContactLinkActions working={disabled} perform={perform} share={shareText} Button={ContactButton}
      copy={url => navigator.clipboard.writeText(url)} />
    {!editing && !bio.editing && feedback}
    {connection !== 'demo' && <section className="win-card">
      <div className="win-members-heading" style={{ alignItems: 'center' }}>
        <h2>Public account ID</h2>
        <button className="win-icon" title="Copy account ID" aria-label="Copy account ID" disabled={disabled}
          onClick={() => perform(async () => {
            await navigator.clipboard.writeText(account.id);
            return 'Account ID copied.';
          }, 'Couldn’t copy your account ID.')}><Copy size={15} /></button>
      </div>
      <code>{account.id}</code>
    </section>}
  </div></div>;
}

function ShareContact({ label, onPress, disabled }: Parameters<typeof ContactButton>[0]) {
  return <button className="win-recipient-action" disabled={disabled} onClick={onPress}>
    <Send size={18} />{label}
  </button>;
}

export function Contacts({ mode, invitation = null, close, select, ref, toast, fromMenu }: {
  mode: 'message' | 'contacts' | 'requests'; invitation?: Invitation | null; close: () => void;
  select: (id: string) => void; ref?: Ref<() => boolean>; toast?: ReactNode; fromMenu?: boolean;
}) {
  const chat = useChat();
  const { account, requests, contacts, groups } = chat;
  const search = useRef<HTMLInputElement>(null);
  const links = useAction();
  const replies = useRequestReplies(chat, useAction());
  const working = links.working || replies.working;
  const { step, setStep, title, listing, recipients, filter, setFilter, input, setInput, contact, error,
    review, setReview, requestLabel, notice, finish, requestsOnly, directory, back, dismiss } =
      useContactPicker(chat, mode, invitation, working, close);
  useImperativeHandle(ref, () => back);
  if (step === 'group' && groups) return <GroupPicker nested actions={groups} cancel={dismiss} done={select} />;
  const header = <PanelHeader title={title} back={step !== 'list' || (fromMenu && 'Back to menu')}
    dismiss={dismiss} busy={working} autoFocus={requestsOnly || fromMenu} />;
  const picker = !requests && !(directory && listing) ? <>{header}<p role="status">Contacts are unavailable.</p></> : <>
    {header}
    {listing && <div className="win-recipient-search">
      <label>
        <Search size={15} />
        <input ref={search} placeholder="Search" aria-label="Search contacts" autoFocus={!directory}
          data-initial-focus disabled={working} value={filter} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat && recipients.length === 1) select(recipients[0].id);
          }} />
      </label>
      {!!filter && <button className="win-icon" aria-label="Clear search" onClick={() => {
        setFilter('');
        search.current?.focus();
      }}><X size={14} /></button>}
    </div>}
    <div key={review ? 'review' : filter.trim() ? 'results' : step} className="win-center win-settings win-account-pane">
      <div className="win-form win-contacts">
        {notice && <p role="status">{notice}</p>}
        {requestsOnly && replies.feedback()}
        {!notice && requestsOnly && requests && requests.incoming.length > 0 && <>
          <h2>Contact requests</h2>
          {requests.incoming.map(person => <div className="win-request" key={person.id}>
            <div className="win-person">
              <Avatar person={person} size={36} />
              <div>
                <strong><bdi>{person.name}</bdi></strong>
                {person.viaGroupName && <p>From <bdi>{person.viaGroupName}</bdi></p>}
              </div>
            </div>
            <details>
              <summary aria-label={'Verify account ID before approving ' + person.name}>Verify account ID before approving</summary>
              <code>{person.id}</code>
            </details>
            <div className="win-buttons">
              {(['approve', 'decline'] as const).map(action => <button key={action}
                className={'win-action' + (action === 'approve' ? ' primary' : '')} disabled={working}
                onClick={() => replies.perform(person.id, async () => {
                  await requests.change({ peer: person.id, action });
                  return action === 'approve' ? 'Contact added.' : 'Request declined.';
                })}>{action === 'approve' ? 'Approve' : 'Decline'}</button>)}
            </div>
            {replies.feedback(person.id)}
          </div>)}
        </>}
        {!notice && requestsOnly && groups && <Invitations actions={groups} select={select} working={working} replies={replies} />}
        {!requestsOnly && (review && requests ? <ContactReview invitation={review} account={account} contacts={contacts} requests={requests}
          working={working} perform={links.perform} select={select} close={finish}
          identity={person => <Identity person={person} />}
          note={text => <p>{text}</p>}
          codeField={(value, change, submit) => <input className="win-field" data-initial-focus autoFocus type="password" inputMode="numeric"
            autoComplete="one-time-code" aria-label="Six-digit invitation code" placeholder="Six-digit invitation code"
            value={value} disabled={working} onChange={e => change(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) submit(); }} />}
          button={(label, onPress, primary, disabled) => <ContactButton label={label} primary={primary}
            disabled={working || !!disabled} onPress={onPress} />}
        /> : step === 'add' ?
          <form className="win-review" onSubmit={e => { e.preventDefault(); if (contact && !working) setReview(contact); }}>
            <label htmlFor="win-contact-link">Paste a contact link</label>
            <input className="win-field" id="win-contact-link" placeholder="Contact link" value={input} disabled={working} autoFocus
              autoComplete="off" spellCheck={false} onChange={e => setInput(e.target.value)} />
            {!!input.trim() && !contact && <p role="alert">{error}</p>}
            <button className={contact ? 'win-action primary' : 'win-action'} disabled={working || !contact}>Review contact</button>
          </form> :
          <>
            {requests && !filter.trim() && <div className="win-recipient-actions">
              {!directory && groups && <button className="win-recipient-action" disabled={working} onClick={() => setStep('group')}>
                <UsersRound size={18} />New group
              </button>}
              <button className="win-recipient-action" disabled={working} onClick={() => {
                links.clearFeedback();
                setStep('add');
              }}>
                <UserRoundPlus size={18} />Add contact
              </button>
              <ContactLinkActions working={working} perform={links.perform} share={shareText} Button={ShareContact} />
              {links.feedback}
              {requestLabel && <button className="win-recipient-action" disabled={working}
                onClick={() => setStep('requests')}><Inbox size={18} />{requestLabel}</button>}
            </div>}
            <div>
              {recipients.map(person => <button key={person.id} className="win-member" disabled={working}
                aria-label={person.bot ? person.name + ', Bot' : person.name} onClick={() => select(person.id)}>
                <Avatar person={person} size={34} /><bdi className="win-truncate">{person.name}</bdi>
              </button>)}
              {!recipients.length && <p>{filter.trim() ? 'No matches' : 'No contacts yet.'}</p>}
            </div>
          </>)}
        {(review || step === 'add') && links.feedback}
        {requestsOnly && requests && requests.outgoing.length > 0 && <>
          <h2>Awaiting approval</h2>
          {requests.outgoing.map(person => <Identity key={person.id} person={person} />)}
        </>}
      </div>
    </div>
    {toast}
  </>;
  return mode === 'message' ? <Sheet title={title} busy={working} dismiss={dismiss}>{picker}</Sheet> : picker;
}
