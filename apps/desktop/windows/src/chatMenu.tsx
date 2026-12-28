import { Dialog } from './Dialog';
import { staticLocationBody } from '../../../mobile/location';
import { Glass } from './Glass';
import { useLayoutEffect, useRef, useState } from 'react';
import { Car, Flag, Hand, Heart, Leaf, Lightbulb, Smile, Utensils, Volleyball } from 'lucide-react';
import { CheckCheck, ChevronDown, ChevronUp, CircleCheck, Clock, Copy, Forward, Link2Off, Pencil, Reply, Search, Trash2 } from 'lucide-react';
import { useChat } from '../../../mobile/chatContext';
import { canReactToMessage } from '../../../mobile/bots';
import { defaultQuickReactions, deletionMode, type ChatsProps, type Message, type Person } from '../../../mobile/model';
import { deliveryCaption } from '../../shared/botContacts';
import { messageMenuLayout, emojiPickerHeight } from '../../shared/layout';
import { receiptFor } from '../../../mobile/receipt';
import { categories, searchReactions } from '../../shared/reactionCatalog';
import { copyClip, copyPhoto } from './shell';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { copyVideo, downloadVideo, videoCopyLimit } from './receivedVideo';
import { inlineVideo, videoRenditions } from './videoRenditions';
import { useAction } from './useAction';

const categoryIcons = [Smile, Hand, Leaf, Utensils, Car, Volleyball, Lightbulb, Heart, Flag];

export type MenuTarget = {
  message: Message; slide: Message; album?: readonly Message[]; reactionTarget?: 'caption';
  x: number; y: number; removable: boolean;
};

export function MessageMenu({ target, peer, stored, dismiss, reply, forward, edit, remove, requestDelete, failed, showTimes, toggleTimes, select, selectAlbum }: {
  select?: () => void;
  selectAlbum?: { count: number; start: () => void };
  target: MenuTarget; peer: Person; stored: boolean; dismiss: () => void; reply?: () => void;
  forward?: () => void;
  showTimes: boolean; toggleTimes?: () => void;
  edit?: () => void; remove: () => void; requestDelete?: () => void; failed: (reason: string) => void;
}) {
  const chat = useChat();
  const { account, react, loadImage, quickReactions = defaultQuickReactions } = chat;
  const { x, y, message, removable, reactionTarget } = target;
  const allowReaction = stored && canReactToMessage(peer, message, chat, reactionTarget);
  // A sync should never move a reaction under the pointer while the menu is open.
  const [quick] = useState(quickReactions);
  const mine = (reactionTarget ? message.captionReactions : message.reactions)?.mine;
  const choices = mine && !quick.includes(mine) ? [mine, ...quick.slice(0, -1)] : quick;
  const showReceipt = message.sender === account.id &&
    (message.recipient !== account.id || message.status === 'queued' || message.status === 'failed');
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<{ index: number }>();
  const grid = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const panel = grid.current;
    if (!panel || !category || query) return;
    const section = panel.children[category.index] as HTMLElement | undefined;
    if (section) panel.scrollTop = section.offsetTop;
  }, [category, query]);
  function collapse() {
    setExpanded(false);
    toggle.current?.focus({ preventScroll: true });
  }
  const [copy, setCopy] = useState<'loading' | 'failed'>();
  const media = message.image?.kind ? 'video' : 'photo';
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // Pointer-opened menus must not preselect the first reaction. Tab
    // still enters the row, with a visible ring on the focused control.
    el.focus({ preventScroll: true });
    const pane = el.closest('.chat-pane')!;
    let menuHeight = 0;
    const place = () => {
      // Keep the strip anchored when swapping actions for emoji search.
      if (!grid.current) menuHeight = el.offsetHeight;
      const frame = pane.getBoundingClientRect();
      const layout = messageMenuLayout(frame, { x, y }, menuHeight, allowReaction);
      el.style.width = layout.width + 'px';
      el.style.maxHeight = layout.maxHeight + 'px';
      el.style.left = frame.x + layout.left + 'px';
      el.style.top = frame.y + layout.top + 'px';
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(pane);
    place();
    window.addEventListener('resize', place);
    return () => {
      el.close();
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [x, y, allowReaction]);

  function choose(emoji: string) {
    dismiss();
    try { react(message, mine === emoji ? null : emoji, reactionTarget); }
    catch { failed('Couldn’t save this reaction.'); }
  }

  const reaction = (emoji: string, label?: string) => <button key={emoji} title={label || emoji}
    aria-pressed={mine === emoji} onClick={() => choose(emoji)}>{emoji}</button>;
  return <dialog className="chat-menu" ref={dialog} aria-label="Message actions"
    style={{ height: expanded && allowReaction ? emojiPickerHeight : undefined }}
    closedby="any"
    // Repeated right-clicks can land on the menu that just opened.
    // Only an outside press or a menu action should dismiss it.
    onContextMenu={e => e.preventDefault()}
    onCancel={dismiss} onKeyDown={e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (expanded) collapse();
        else dismiss();
      }
    }}>
    {allowReaction && <div className="chat-glass chat-reaction-panel" data-expanded={expanded || undefined}>
      <Glass/>
      <div className="chat-quick">
        {choices.map(emoji => reaction(emoji))}
        <button ref={toggle} aria-label={expanded ? 'Fewer emoji' : 'More emoji'} aria-expanded={expanded}
          onClick={() => expanded ? collapse() : setExpanded(true)}>
          {expanded ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}
        </button>
      </div>
      {expanded && <div className="chat-picker">
        <div role="group" aria-label="Emoji categories" className="chat-categories">
          {categories.map(({ name }, i) => {
            const Icon = categoryIcons[i] ?? Smile;
            return <button key={name} aria-label={name} title={name} onClick={() => {
              setQuery('');
              setCategory({ index: i });
            }}><Icon size={15}/></button>;
          })}
        </div>
        <label><Search size={15}/><input autoFocus type="search" aria-label="Find emoji" placeholder="Search"
          value={query} onChange={e => { setCategory(undefined); setQuery(e.target.value); }} /></label>
        <div key={query} ref={grid} className="chat-grid">
        {query.trim() ? searchReactions(query, quick).map(({ emoji, keywords }) => reaction(emoji, keywords)) :
          categories.map(group => <div key={group.name}>
            <strong>{group.name}</strong>
            {group.emoji.map((emoji, i) => reaction(emoji, group.keywords[i]))}
          </div>)}
        </div>
      </div>}
    </div>}
    {(!expanded || !allowReaction) && <div className="chat-actions chat-glass">
        <Glass/>
        {reply && <button onClick={() => { dismiss(); reply(); }}><Reply size={16}/> Reply</button>}
        {forward && <button onClick={() => { dismiss(); forward(); }}><Forward size={16}/> Forward</button>}
        {edit && <button onClick={() => { dismiss(); edit(); }}><Pencil size={16}/> Edit {message.image || message.attachment ? 'caption' : 'message'}</button>}
        {!reactionTarget && message.image && loadImage && (message.image.size ?? 0) <= videoCopyLimit &&
          <button disabled={copy === 'loading'} onClick={async () => {
          // Keep this action tied to the open menu. Dismissal, leaving the
          // conversation or deleting the message cancels a pending download.
          const active = () => !!dialog.current?.open;
          const kind = message.image?.kind;
          setCopy('loading');
          try {
            if (message.image && (deferredVideo(message) || message.image.hdrSize !== undefined)) {
              const download = deferredVideo(message) ? await downloadVideo(message, chat.loadVideo, active) : undefined;
              try {
                const blob = download?.file ?? inlineVideo(await loadImage(message, active));
                const { sdr } = await videoRenditions(blob, message.image);
                await copyVideo(sdr, active);
              } finally {
                await download?.release();
              }
            } else {
              const uri = await loadImage(message, active);
              if (!active()) return;
              if (kind) await copyClip(uri, kind);
              else await copyPhoto(uri, message.image?.motionSize);
            }
            if (active()) dismiss();
          } catch {
            if (active()) setCopy('failed');
          }
        }}><Copy size={16}/>{copy === 'loading' ? 'Copying…' :
          copy === 'failed' ? `Couldn’t copy ${media}. Retry` : `Copy ${media}`}</button>}
        {!!message.body && <button onClick={() => {
          dismiss();
          void navigator.clipboard.writeText(staticLocationBody(message.body))
            .catch(() => failed('Couldn’t copy text.'));
        }}><Copy size={16}/> Copy text</button>}
        {removable && <button onClick={() => { dismiss(); remove(); }}><Link2Off size={16}/> Remove preview</button>}
        {toggleTimes && <button onClick={() => { dismiss(); toggleTimes(); }}><Clock size={16}/>{showTimes ? 'Hide Times' : 'Show Times'}</button>}
        {requestDelete && <button className="chat-delete" onClick={() => { dismiss(); requestDelete(); }}>
          <Trash2 size={16}/> Delete message
        </button>}
        {select && <button className="chat-select" onClick={() => { dismiss(); select(); }}>
          <CircleCheck size={16}/> Select
        </button>}
        {selectAlbum && <button className="chat-select-album" onClick={() => { dismiss(); selectAlbum.start(); }}>
          <CheckCheck size={16}/> Select All {selectAlbum.count} Items
        </button>}
        <small>{showReceipt ? deliveryCaption(peer, message, receiptFor(message).label) + ' · ' : ''}{new Date(message.createdAt).toLocaleString(undefined, {
          month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        })}</small>
    </div>}
  </dialog>;
}

export function DeleteMessageDialog({ message, peer, dismiss, deleteMessage }: {
  message: Message; peer: Person; dismiss: () => void; deleteMessage: ChatsProps['deleteMessage'];
}) {
  const { account, discardFailed } = useChat();
  const unsent = message.status === 'failed';
  const { working, perform, feedback } = useAction();
  const [both, setBoth] = useState(true);
  const mode = deletionMode(peer, message.sender, account.id);
  const everyone = mode === 'direct' ? both : mode === 'everyone';
  return <Dialog className="chat-confirm" data-glass="panel" aria-labelledby="delete-title" aria-describedby="delete-impact"
    busy={working} dismiss={dismiss}>
    <div className="win-form">
      <h2 id="delete-title">{unsent ? 'Delete unsent message?' : 'Delete message?'}</h2>
      <p id="delete-impact">{unsent ? 'This removes it from this device.' : peer.saved ? 'This removes the message from all your devices.' : everyone
        ? peer.group ? <>This will delete the message for everyone in <bdi>{peer.name}</bdi>.</> :
          'This will delete the message for both of you.'
        : 'This will delete the message only for you, on all your devices.'} This can’t be undone.</p>
      {!unsent && mode === 'direct' && <label>
        <input type="checkbox" checked={both} disabled={working} onChange={e => setBoth(e.target.checked)}/>
        <span>Also delete for <bdi>{peer.name}</bdi></span>
      </label>}
      {feedback}
      <div className="win-buttons">
        <button className="win-action" data-initial-focus disabled={working} onClick={dismiss}>Cancel</button>
        <button className="win-action danger" disabled={working || !(unsent ? discardFailed : deleteMessage)} onClick={() => {
          if (unsent) {
            discardFailed?.(message);
            dismiss();
            return;
          }
          if (deleteMessage) void perform(async () => {
            await deleteMessage(message, everyone ? 'everyone' : 'me');
            dismiss();
            return '';
          }, 'Couldn’t delete this message. Try again.');
        }}>{working ? 'Deleting…' : unsent || peer.saved ? 'Delete' : everyone ? 'Delete for everyone' : 'Delete for me'}</button>
      </div>
    </div>
  </Dialog>;
}
