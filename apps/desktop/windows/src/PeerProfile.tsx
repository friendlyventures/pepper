import { groupBotPhotos } from '../../../mobile/bots';
import { AppSettings } from './BotApp';
import { navigatePane } from './navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bell, BellOff, Camera, ChevronLeft, ChevronRight, File, Headphones, Image, Link2, Mic, PanelLeft, Phone, Search, Video, X } from 'lucide-react';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { chatMuteHint } from '../../shared/chatMute';
import { isCallContact, type CallRecord } from '../../../mobile/calling';
import { callEventTime, recordLabel } from '../../shared/callDisplay';
import { callOptions, useCallPrompt, useCalls, type CallPrompt } from '../../shared/useCalls';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { fileAuthor, posted, profileCategories, profilePage } from '../../shared/chatProfile';
import { useGroupConnection } from '../../shared/useGroupConnection';
import { useChat } from '../../../mobile/chatContext';
import { groupMemberProfile } from '../../../mobile/groups';
import { canShowInChat, galleryKey } from '../../../mobile/mediaGallery';
import type { Message, Person } from '../../../mobile/model';
import { sharedLinkDetails, type SharedKind } from '../../../mobile/sharedMedia';
import { useProfilePresence } from '../../../mobile/useProfilePresence';
import { botDescriptionLimit, botNameLimit, useBotProfileEditor } from '../../../mobile/useBotProfileEditor';
import { useSharedMedia } from '../../../mobile/useSharedMedia';
import { AttachmentRow } from './AttachmentRow';
import { Avatar, OnlineDot } from './Avatar';
import { BubblePhoto, ProfilePhoto, type MediaMenu, type PhotoSelection } from './chatPhotos';
import { BotProfile } from './Bots';
import { Dialog } from './Dialog';
import { Glass } from './Glass';
import { GroupMembers } from './Groups';
import { OverlayScrollbar } from './OverlayScrollbar';
import { Profile, type ProfileHandle } from './Profile';
import { PhotoPicker } from './PhotoActions';
import { setCallScene, sharedMediaMenu, showAlertChoices } from './shell';
import { openWebLink } from './openWebLink';
import { useAction } from './useAction';
import './peerProfile.css';

const icons = {
  photos: Image, videos: Video, files: File, audio: Headphones, links: Link2, voice: Mic,
  gifs: () => <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7">
    <path d="M6 16H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2"/>
    <rect x="6" y="8" width="16" height="12" rx="2"/>
    <path d="M12 10.7v6.6l5-3.3Z" stroke="none" fill="currentColor"/>
  </svg>,
};

function SharedLink({ message, url, open, menu }: {
  message: Message; url: string; open: () => void; menu?: MediaMenu;
}) {
  const { title, host, subtitle, image, swatch, initial } = sharedLinkDetails(message, url);
  const date = posted.format(message.createdAt);
  return <a href={url} title={url} {...menu} onClick={e => { e.preventDefault(); open(); }}
    aria-label={[title, subtitle, url, date].filter(Boolean).join(', ')}>
    <span className="win-link-thumbnail" aria-hidden style={{ backgroundColor: 'var(--' + swatch + ')' }}>
      {initial}
      {image && <img key={image} src={image} alt="" loading="lazy" draggable={false} onError={e => { e.currentTarget.hidden = true; }}/>}
    </span>
    <span className="win-link-details">
      <bdi>{title}</bdi>
      {subtitle && <bdi className="win-truncate">{subtitle}</bdi>}
      <span>
        {host !== title && <bdi dir="ltr" className="win-truncate">{host}</bdi>}
        <time>{date}</time>
      </span>
    </span>
  </a>;
}

function MoreMedia({ load }: { load: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) load();
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [load]);
  return <button ref={ref} className="win-action" onClick={load}>Load more</button>;
}

function GroupConnection({ peer, groupId, message }: { peer: Person; groupId: string; message: (id: string) => void }) {
  const action = useGroupConnection(useChat(), groupId, peer);
  if (action.state === 'unavailable') return null;
  if (action.state === 'contact') return <button className="win-action primary" onClick={() => message(peer.id)}>Message</button>;
  if (action.status) return <button className="win-action" disabled aria-live="polite">{action.status}</button>;
  if (action.state === 'incoming') return <div className="win-form" data-switch-blocked={action.working || undefined}>
    <p>{action.incoming?.viaGroupName ? <>From <bdi>{action.incoming.viaGroupName}</bdi></> : 'Wants to connect with you'}</p>
    <p>Verify the account ID before approving a contact.</p>
    <code>{peer.id}</code>
    {action.error && <p role="alert">{action.error}</p>}
    <div className="win-buttons">
      <button className="win-action" disabled={action.working} onClick={action.decline}>Decline</button>
      <button className="win-action primary" disabled={action.working} onClick={action.approve}>Approve</button>
    </div>
  </div>;
  return <>
    <button className="win-action primary" onClick={action.start}>Request to connect</button>
    {action.reviewing && <Dialog data-glass="panel" aria-labelledby="connect-title" busy={action.working} dismiss={action.cancel}>
      <div className="win-form">
        <h2 id="connect-title">{action.question}</h2>
        <p>{action.explanation}</p>
        {action.error && <p role="alert">{action.error}</p>}
        <div className="win-buttons">
          <button className="win-action" data-initial-focus disabled={action.working} onClick={action.cancel}>Cancel</button>
          <button className="win-action primary" disabled={action.working} onClick={action.send}>
            {action.working ? 'Sending…' : 'Send request'}
          </button>
        </div>
      </div>
    </Dialog>}
  </>;
}

const callIcons = { voice: Phone, video: Video, search: Search };

function CallChooser({ request, close }: { request: CallPrompt; close: () => void }) {
  const { peer, roster } = request;
  const { title, options, error, select } = useCallPrompt(request, !!setCallScene, close);
  return <Dialog className="call-chooser" aria-label={title + ' · ' + peer.name} dismiss={close}>
    <div className="call-chooser-title">
      <h2>{title}</h2>
      <button aria-label="Cancel" data-initial-focus onClick={close}><X size={16}/></button>
    </div>
    <div className="call-chooser-peer">
      <Avatar person={peer} size={44}/><bdi>{peer.name}</bdi>
    </div>
    {roster.map(({ person, name }) => <div className="call-member" key={person.id}>
      <Avatar person={person} size={28}/><bdi className="win-truncate">{name}</bdi>
    </div>)}
    <div className="call-choices">
      {options.map(({ kind, title }) => {
        const Icon = callIcons[kind];
        return <button key={kind} onClick={() => select(kind)}>
          <Icon size={18}/><span>{title}</span>
        </button>;
      })}
    </div>
    {error && <p role="alert">{error}</p>}
  </Dialog>;
}

export function CallButton({ peer, source = 'history', record, selecting, search }: {
  peer: Person; source?: 'profile' | 'history'; record?: CallRecord; selecting?: boolean; search?: () => void;
}) {
  const profile = source === 'profile';
  const { prompt, start } = useCalls(peer, profile, !!setCallScene);
  const [dialog, show] = useState<CallPrompt>();
  const [error, setError] = useState<string>();
  const title = record && recordLabel(record);
  const clock = record && callEventTime(record.startedAt);
  const content = record && <>
    <span data-missed={record.outcome === 'missed'}>{title}</span>
    <time>{clock}</time>
  </>;
  if (!prompt || selecting) {
    if (dialog) show(undefined);
    return content;
  }
  if (profile && !peer.group) {
    const actions = [...callOptions, ...(search ? [{ kind: 'search', title: 'Search this chat', short: 'Search' } as const] : [])];
    return <>
      <div className="profile-call-actions">
        {actions.map(({ kind, short, title }) => {
          const Icon = callIcons[kind];
          return <button key={kind} aria-label={title} title={title}
            onClick={() => kind === 'search' ? search?.() : setError(start(kind))}>
            <Icon size={18}/>{short}
          </button>;
        })}
      </div>
      {error && <p role="alert">{error}</p>}
    </>;
  }
  const label = `Call ${peer.name}`;
  return <>
    <button className={record ? 'call-back' : profile ? 'win-action' : 'chat-round chat-glass'}
      aria-label={record ? title + ', ' + clock + '. ' + label : label} title={label}
      aria-haspopup="dialog" aria-expanded={!!dialog} onMouseDown={event => event.preventDefault()}
      onClick={() => show(prompt)}>
      {content ?? <>{!profile && <Glass/>}<Phone size={17}/>{profile && 'Voice call'}</>}
    </button>
    {dialog && <CallChooser request={dialog} close={() => show(undefined)}/>}
  </>;
}

export function ToolbarActions({ find, sidebar, disabled }: {
  find?: () => void; sidebar?: SidebarAction; disabled?: boolean;
}) {
  return <>
    {find && <button className="chat-round chat-glass chat-find" aria-label="Search this chat"
      disabled={disabled} title="Search this chat (Ctrl+F)" onClick={find}><Glass/><Search size={17}/></button>}
    {sidebar && <button className="chat-round chat-glass" disabled={disabled} aria-keyshortcuts="Control+B"
      aria-label={sidebar.hidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebar.hidden}
      title={sidebar.hidden ? 'Show sidebar (Ctrl+B)' : 'Hide sidebar (Ctrl+B)'} onClick={sidebar.toggle}>
      <Glass/><PanelLeft size={18} aria-hidden />
    </button>}
  </>;
}

export function PeerProfile({ peer, open, close, find, sidebar, member, groupId, messageMember, showInChat }: {
  showInChat?: (peer: string, message: Message) => void;
  sidebar?: SidebarAction;
  messageMember?: (id: string) => void;
  groupId?: string;
  find?: () => void; member?: 'contact' | 'member';
  peer: Person; open?: (selection: PhotoSelection & { profilePeer: string }) => void; close: () => void;
}) {
  const chat = useChat();
  const appOnly = chat.botUI?.forPeer(peer.id)?.appOnly;
  const { working, perform, feedback, clearFeedback } = useAction();
  const editor = useBotProfileEditor(chat, peer);
  const editing = editor?.editing;
  const wasEditing = useRef(false);
  const groups = chat.groups;
  const direct = member !== 'member' && isCallContact(chat, peer);
  const profileFind = appOnly || direct || peer.deleted ? undefined : find;
  const presence = useProfilePresence(peer, chat);
  const profile = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const previous = useRef<{ kind: SharedKind; scroll: number } | undefined>(undefined);
  const [kind, select] = useState<SharedKind>();
  const limited = member === 'member' || !!(member && peer.bot);
  const mute = !kind && !limited && chatMuteMenu(chat, peer);
  const muteHint = chatMuteHint(peer, !!appOnly);
  const [portrait, setPortrait] = useState<string>();
  const [draft, setDraft] = useState<string | null>();
  const [selected, setSelected] = useState<string>();
  const target = selected ? groupMemberProfile(peer, selected, chat) : undefined;
  const row = useRef<HTMLButtonElement>(null);
  const selfBack = useRef<HTMLButtonElement>(null);
  const appBack = useRef<(() => void) | undefined>(undefined);
  const selfProfile = useRef<ProfileHandle>(null);
  const closeMember = useCallback(() => {
    if (!selfProfile.current?.cancelEdit()) navigatePane('detail', false, () => setSelected(undefined));
  }, []);
  const page = profilePage(peer, kind);
  if (member && !kind) page.back = 'Back to group';
  const photo = page.portrait;
  const overview = !kind && !member && !peer.saved && !peer.deleted;
  const size = overview ? chatToolbar.profilePhoto : 42;
  const [linkError, setLinkError] = useState(false);
  const { counts, items, more, loadMore, loading } = useSharedMedia(limited ? '' : peer.id, chat, kind);
  const rows = appOnly || !open ? [] : profileCategories(counts);
  const currentJump = useRef(showInChat);
  useLayoutEffect(() => { currentJump.current = showInChat; }, [showInChat]);
  function menu(message: Message): MediaMenu | undefined {
    if (!showInChat || !canShowInChat(message)) return;
    async function present(row: HTMLElement, x: number, y: number) {
      if (await sharedMediaMenu(Math.round(x), Math.round(y)) && row.isConnected) {
        currentJump.current?.(peer.id, message);
      }
    }
    return {
      'aria-keyshortcuts': 'Shift+F10 ContextMenu',
      onContextMenu(event) {
        event.preventDefault();
        void present(event.currentTarget, event.clientX, event.clientY);
      },
      onKeyDown(event) {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        void present(event.currentTarget, rect.left + rect.width / 2, rect.top + rect.height / 2);
      },
    };
  }
  const photos = groupBotPhotos(chat, peer);
  const [picking, showPicker] = useState(false);
  const linked = photos.find(option => option.selected);
  const hasPhoto = !!peer.group?.photoVersion || !!peer.group?.photoBot;
  const picker = <>
    <PhotoPicker label={photos.length ? 'Choose a photo' : hasPhoto ? 'Change photo' : 'Add photo'}
      disabled={working} perform={perform} failure="Couldn’t prepare this photo. Try another image."
      pick={async photo => { setDraft(photo); showPicker(false); return ''; }}/>
    {!!photos.length && <p>Link a photo to follow changes automatically. Choosing another photo ends the link.</p>}
    {photos.map(option => option.selected ?
      <div key={option.member.id} className="win-member"><Avatar person={option.member} size={30}/>
        <small>Using {option.member.name}’s photo</small></div> :
      <button key={option.member.id} className="win-member" disabled={working}
        onClick={() => perform(async () => {
          await option.choose();
          showPicker(false);
          return '';
        }, 'Couldn’t link the photo. Check the group and try again.')}>
        <Avatar person={option.member} size={30}/>{option.label}
      </button>)}
    {hasPhoto && <button className="win-action danger" disabled={working}
      onClick={() => { setDraft(null); showPicker(false); }}>Remove photo</button>}
  </>;
  const photoControls = !kind && groups && peer.group?.photoVersion !== undefined &&
    peer.group.members.some(member => member.id === chat.account.id) &&
    <div className="win-buttons">
      {draft === undefined ? !photos.length ? picker : <>
        <button className="win-action" disabled={working} onClick={() => { clearFeedback(); showPicker(true); }}>
          {hasPhoto ? 'Change photo' : 'Add photo'}
        </button>
        {linked && <small>Using {linked.member.name}’s photo</small>}
        {picking && <Dialog data-glass="panel" aria-label="Group photo" busy={working} dismiss={() => showPicker(false)}>
          <div className="win-form win-bot-review">
            <h2 data-initial-focus tabIndex={-1}>Group photo</h2>
            {picker}
            {feedback}
            <button className="win-action" disabled={working} onClick={() => showPicker(false)}>Cancel</button>
          </div>
        </Dialog>}
      </> : <>
        <button className="win-action" disabled={working} onClick={() => setDraft(undefined)}>Cancel</button>
        <button className={'win-action ' + (draft ? 'primary' : 'danger')} disabled={working}
          onClick={() => perform(async () => {
            await groups.setPhoto(peer.id, draft);
            setDraft(undefined);
            return draft ? 'Photo updated.' : 'Photo removed.';
          }, 'Couldn’t update the photo. Please try again.')}>{draft ? 'Save photo' : 'Remove photo'}</button>
      </>}
    </div>;
  const goBack = useCallback(() => {
    if (working) return;
    if (editor?.editing) return editor.cancel();
    if (draft !== undefined) return setDraft(undefined);
    if (appBack.current) return appBack.current();
    if (!kind) return close();
    navigatePane('detail', false, () => {
      select(undefined);
      setLinkError(false);
    });
  }, [close, kind, draft, working, editor]);
  useLayoutEffect(() => {
    if (target && target.kind !== 'self') return;
    // Handle Back after inline editors and before the window's inbox shortcut.
    // Keep this on the document so a click on whitespace doesn't strand focus.
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing ||
          !(e.key === 'Escape' || e.key === 'BrowserBack' || (e.altKey && e.key === 'ArrowLeft')) ||
          profile.current?.closest('.chat-pane[inert]') || document.querySelector('dialog[open]') ||
          (e.target instanceof Element && e.target.closest('.win-sidebar'))) return;
      e.preventDefault();
      e.stopPropagation();
      if (target) closeMember();
      else goBack();
    }
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [goBack, target, closeMember]);
  useLayoutEffect(() => {
    if (target?.kind === 'self') selfBack.current?.focus();
    if (target) return;
    if (selected) setSelected(undefined);
    row.current?.focus({ preventScroll: true });
    row.current = null;
  }, [selected, target?.kind]);
  // Announce the destination and leave Back as the first tab stop.
  useLayoutEffect(() => { profile.current?.focus({ preventScroll: true }); }, [kind]);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) {
      (profile.current?.querySelector<HTMLButtonElement>('[data-edit-bot]') ?? profile.current)?.focus();
    }
    wasEditing.current = !!editing;
  }, [editing]);
  useLayoutEffect(() => {
    if (!kind && !loading && previous.current) {
      const list = body.current!;
      list.scrollTop = previous.current.scroll;
      list.querySelector<HTMLButtonElement>('[data-category="' + previous.current.kind + '"]')?.focus({ preventScroll: true });
      previous.current = undefined;
    }
  }, [kind, loading]);

  const titleId = member ? 'member-profile-title' : 'profile-title';
  if (editor?.editing) {
    const busy = working || editor.busy;
    return <section className="win-peer-profile" ref={profile} aria-label="Edit bot profile" data-switch-blocked>
      <header>
        <button className="chat-round chat-glass" aria-label="Cancel editing bot profile" disabled={busy}
          onClick={goBack}><Glass/><ChevronLeft size={18}/></button>
        <div className="win-draft-avatar">
          <PhotoPicker label={editor.photo ? 'Change profile photo' : 'Add profile photo'} disabled={busy} perform={perform}
            failure="Couldn’t prepare this photo. Try another image." pick={async photo => { editor.setPhoto(photo); return ''; }}>
            <Avatar person={{ ...peer, name: editor.name, photo: editor.photo }} size={72}/>
            <span style={{ width: 30, height: 30 }}><Camera size={16}/></span>
          </PhotoPicker>
        </div>
        <div className="win-profile-title">
          <input className="win-field" autoFocus placeholder="Bot name" aria-label="Bot name" disabled={busy} value={editor.name}
            maxLength={botNameLimit} onChange={e => editor.setName(e.target.value)} form={titleId}/>
          {editor.photo && <div className="win-buttons"><button className="win-action danger" disabled={busy}
            onClick={() => editor.setPhoto(null)}>Remove photo</button></div>}
        </div>
      </header>
      <div className="win-shared">
        <OverlayScrollbar/>
        <div className="win-profile-body" data-overview>
          <form id={titleId} className="win-form win-bot-profile" onSubmit={e => {
            e.preventDefault();
            if (!busy && editor.canSave) void editor.save();
          }}>
            <label htmlFor={titleId + '-description'}>Description
              <span>{Array.from(editor.description).length}/{botDescriptionLimit}</span>
            </label>
            <textarea id={titleId + '-description'} className="win-field" rows={4} disabled={busy} value={editor.description}
              placeholder="What does this bot do?" onChange={e => editor.setDescription(e.target.value)}/>
            {feedback}
            {editor.error && <p role="alert">{editor.error}</p>}
            <div className="win-buttons">
              <button type="button" className="win-action" disabled={busy} onClick={goBack}>Cancel</button>
              <button className="win-action primary" disabled={busy || !editor.canSave}>{editor.busy ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      </div>
    </section>;
  }
  return <>
  <section className="win-peer-profile" ref={profile} tabIndex={-1} aria-labelledby={titleId} inert={!!target}
    data-switch-blocked={working || draft !== undefined || undefined}>
    <header className={page.groupOverview ? 'win-overview win-group-overview' : overview ? 'win-overview' : undefined}>
      <button className="chat-round chat-glass" disabled={working}
        aria-label={draft !== undefined ? 'Cancel photo change' : page.back} onClick={goBack}><Glass/><ChevronLeft size={18}/></button>
      <span className="win-chat-photo">
        {photo ? <button aria-label="View profile photo" onClick={() => setPortrait(peer.id)}>
          <Avatar person={peer} size={size}/>
        </button> : <Avatar person={draft === undefined ? peer : { ...peer, photo: draft ?? undefined }}
          size={size}/>}
        {!kind && !peer.group && <span aria-hidden><OnlineDot online={presence.online} portraitSize={size}/></span>}
      </span>
      <div className="win-profile-title">
        <h2 id={titleId} style={{ WebkitLineClamp: page.titleLines }} title={page.title}>{page.title}</h2>
        {page.subtitle ? <bdi className="win-truncate">{page.subtitle}</bdi> :
          presence.label && <span role="status" className={presence.online ? 'win-profile-online' : undefined}>
            {presence.label}
          </span>}
        {photoControls}
      </div>
      {!kind && (profileFind || sidebar) && <div className="win-profile-tools">
        <ToolbarActions find={profileFind} sidebar={sidebar} disabled={working || draft !== undefined}/>
      </div>}
    </header>
    {photoControls && feedback}
    <div className="win-shared" inert={working || draft !== undefined} ref={body} key={kind ?? 'overview'}>
      <OverlayScrollbar/>
      <div className="win-profile-body" data-overview={!kind || undefined}>
        {!kind && !member && peer.group && <AppSettings peer={peer} active={!target} ref={appBack}/>}
        {!kind && !appOnly && member !== 'member' && <CallButton key={peer.id} peer={peer} source="profile" search={find}/>}
        {mute && <button key={peer.id + ':notifications'} className="win-shared-kind win-chat-notifications"
          aria-haspopup="menu" onClick={event => void showAlertChoices(event.currentTarget, mute.choices)}>
          {mute.muted ? <BellOff size={19}/> : <Bell size={19}/>}
          <span>Chat notifications<span>{mute.status}</span>
            {muteHint && <small>{muteHint}</small>}
          </span>
          <ChevronRight size={14}/>
        </button>}
        {page.bio && <div className="win-peer-bio">Bio<div dir="auto">{page.bio}</div></div>}
        {!kind && member && groupId && messageMember && !peer.bot &&
          <GroupConnection key={groupId + ':' + peer.id} groupId={groupId} peer={peer} message={messageMember}/>}
        {!kind && peer.bot && <BotProfile person={peer} groupId={groupId}
        onOpen={groupId ? view => {
          chat.botUI?.forPeer(groupId)?.select(view);
          if (messageMember) messageMember(groupId); else close();
        } : undefined} edit={editor && (() => {
          clearFeedback();
          editor.start();
        })}/>}
        {limited ? null : loading ? <p role="status">Loading media…</p> : !kind ? <>
          {rows.map(({ kind: key, label }) => {
            const Icon = icons[key];
            return <button className="win-shared-kind" key={key} data-category={key} onClick={() => {
              previous.current = { kind: key, scroll: body.current!.scrollTop };
              navigatePane('detail', true, () => select(key));
            }}>
              <Icon size={19} strokeWidth={1.7}/>{label}<ChevronRight size={14}/>
            </button>;
          })}
          {!appOnly && !rows.length && !peer.bot && <p>{page.empty}</p>}
          {peer.group && chat.groups && <GroupMembers peer={{ ...peer, group: peer.group }}
            actions={chat.groups} close={close} openMember={(id, button) => {
              row.current = button;
              navigatePane('detail', true, () => setSelected(id));
            }}/>}
        </> : <>
          {!items.length && <p>{page.empty}</p>}
          {linkError && <p role="alert">Couldn’t open this link.</p>}
          <div className={page.grid ? 'win-shared-grid' : 'win-shared-list'}>
            {items.map(({ message, ordinal, url }) => {
              const key = galleryKey(message) + ':' + ordinal;
              if (url) return <SharedLink key={key} menu={menu(message)} message={message} url={url} open={() => {
                setLinkError(false);
                void openWebLink(url).catch(() => setLinkError(true));
              }}/>;
              if (message.attachment) {
                const author = fileAuthor(peer, chat.account.id, message);
                return <div key={key} className="win-profile-file" {...menu(message)}>
                  <AttachmentRow message={message} loadAttachment={chat.loadAttachment}/>
                  <span>{author && <bdi className="win-truncate">{author}</bdi>}<time>{posted.format(message.createdAt)}</time></span>
                </div>;
              }
              return open && message.image && <BubblePhoto key={key} message={message} menu={menu(message)}
                open={selection => open({ ...selection, profilePeer: peer.id })}/>;
            })}
          </div>
          {more && <MoreMedia load={loadMore}/>}
        </>}
      </div>
    </div>
    {photo && portrait === peer.id && <ProfilePhoto photo={photo} name={peer.name} dismiss={() => setPortrait(undefined)}/>}
  </section>
  {target && (target.kind === 'self' ? <section className="win-peer-profile">
    <header><button ref={selfBack} className="chat-round chat-glass" aria-label="Back to group"
      onClick={closeMember}><Glass/><ChevronLeft size={20}/></button></header>
    <Profile ref={selfProfile}/>
  </section> : <PeerProfile key={target.kind} member={target.kind} groupId={peer.id} peer={target.person}
      open={open} close={closeMember} messageMember={messageMember} showInChat={showInChat}/>)}
  </>;
}
