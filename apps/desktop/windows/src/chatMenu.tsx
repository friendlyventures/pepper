import { Dialog } from './Dialog';
import { staticLocationBody } from '../../../mobile/location';
import { Glass } from './Glass';
import { useLayoutEffect, useRef, useState } from 'react';
import { Car, Flag, Hand, Heart, Leaf, Lightbulb, Smile, Utensils, Volleyball } from 'lucide-react';
import { CheckCheck, ChevronDown, ChevronUp, CircleCheck, Clock, Copy, Forward, Link2, Link2Off, Pencil, Reply, Search, Trash2 } from 'lucide-react';
import { mineReactions } from '../../../mobile/groups';
import { useChat } from '../../../mobile/chatContext';
import { canReactToMessage } from '../../../mobile/bots';
import { defaultQuickReactions, deletionMode, type ChatsProps, type Message, type Person } from '../../../mobile/model';
import { deliveryCaption } from '../../shared/botContacts';
import { messageLift, messageMenuLayout, emojiPickerHeight, reactionChoices } from '../../shared/layout';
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
  copyLink?: string; copyText: boolean;
  x: number; y: number; removable: boolean; bubble: HTMLElement;
};

// The lift scales around the center. ResizeObserver can run mid-spring,
// so use the live center but the unscaled layout size for both surfaces.
// Otherwise the backdrop blurs a rim of the photo until the lift ends.
function messageBounds(bubble: HTMLElement) {
  const rect = bubble.getBoundingClientRect();
  const width = bubble.offsetWidth, height = bubble.offsetHeight;
  return new DOMRect(rect.x + (rect.width - width) / 2, rect.y + (rect.height - height) / 2, width, height);
}

// Cut a window around the live bubble instead of cloning its text, photo
// or video. The modal dialog still owns every pointer and keyboard event.
function messageFocus(bubble: HTMLElement, pane: Element) {
  const transcript = bubble.closest('.chat-scroll')!;
  const focus = document.createElement('div');
  focus.className = 'chat-message-focus';
  focus.ariaHidden = 'true';
  pane.append(focus);
  function update() {
    const frame = focus.getBoundingClientRect();
    const box = messageBounds(bubble);
    // A partially visible photo continues under the floating toolbar and
    // composer. Keep both controls behind the blur, including their text.
    const style = getComputedStyle(transcript);
    const top = Math.max(box.top, frame.top + parseFloat(style.scrollPaddingTop));
    const bottom = Math.min(box.bottom, frame.bottom - parseFloat(style.scrollPaddingBottom));
    const x = box.left - frame.left - 1, y = top - frame.top - 1;
    const width = box.width + 2, height = Math.max(0, bottom - top + 2);
    const r = Math.min(16, width / 2, height / 2);
    const outer = `M0 0 H${frame.width} V${frame.height} H0 Z`;
    const inner = `M${x+r} ${y} h${width-2*r} q${r} 0 ${r} ${r} v${height-2*r} q0 ${r} ${-r} ${r} ` +
      `h${2*r-width} q${-r} 0 ${-r} ${-r} v${2*r-height} q0 ${-r} ${r} ${-r} Z`;
    focus.style.clipPath = `path(evenodd, "${outer} ${inner}")`;
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fade = focus.animate([{ opacity: 0 }, { opacity: 1 }], reduced ? 0 : messageLift.backdrop * 1000);
  let lift: Animation | undefined;
  pane.addEventListener('scroll', update, true);
  return { update, lift() {
    if (reduced) return;
    lift = bubble.animate([{ scale: '0.965', transformOrigin: 'center' }, { scale: '1', transformOrigin: 'center' }],
      { duration: messageLift.spring * 1000, easing: 'cubic-bezier(.18,1.5,.32,1)' });
  }, close() {
    pane.removeEventListener('scroll', update, true);
    lift?.cancel();
    if (reduced || !bubble.isConnected || document.hidden || !document.hasFocus()) return focus.remove();
    fade.reverse();
    fade.finished.then(() => focus.remove(), () => focus.remove());
  } };
}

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
  const { x, y, bubble, message, removable, reactionTarget, copyLink, copyText } = target;
  const allowReaction = stored && canReactToMessage(peer, message, chat, reactionTarget);
  // A sync should never move a reaction under the pointer while the menu is open.
  const [quick] = useState(quickReactions);
  const reactions = reactionTarget ? message.captionReactions : message.reactions;
  const mineAll = mineReactions(reactions);
  const choices = reactionChoices(quick, mineAll);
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
  const position = useRef<() => void>(undefined);
  // A constrained dialog can have the exact same height after switching
  // to search. ResizeObserver alone won't report that content change.
  useLayoutEffect(() => { position.current?.(); }, [expanded]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // Pointer-opened menus must not preselect the first reaction. Tab
    // still enters the row, with a visible ring on the focused control.
    el.focus({ preventScroll: true });
    const pane = el.closest('.chat-pane')!;
    const focus = messageFocus(bubble, pane);
    let menuHeight = 0;
    const place = () => {
      if (!bubble.isConnected || !bubble.offsetWidth) return el.requestClose();
      // Include actions below the fold when returning from emoji search.
      const actions = el.querySelector('.chat-actions');
      if (actions) menuHeight = el.offsetHeight + actions.scrollHeight - actions.clientHeight;
      const frame = pane.getBoundingClientRect();
      const layout = messageMenuLayout(frame, { x, y }, menuHeight, allowReaction, messageBounds(bubble));
      el.style.width = layout.width + 'px';
      let maxHeight = grid.current ? frame.height - 16 : layout.maxHeight;
      if (actions && maxHeight < menuHeight) {
        // End a compact scroll viewport between rows, with space for a
        // focus ring. Every button remains reachable by wheel and Tab.
        const chrome = el.offsetHeight - actions.clientHeight;
        const row = Array.from(actions.querySelectorAll('button')).reverse().find(button =>
          button.offsetTop + button.offsetHeight + 4 <= maxHeight - chrome);
        if (row) maxHeight = chrome + row.offsetTop + row.offsetHeight + 4;
      }
      const top = grid.current ? Math.min(layout.top, frame.height - Math.min(maxHeight, emojiPickerHeight) - 8) : layout.top;
      el.style.maxHeight = maxHeight + 'px';
      el.style.left = frame.x + layout.left + 'px';
      el.style.top = frame.y + top + 'px';
      focus.update();
    };
    let frameRequest = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frameRequest);
      frameRequest = requestAnimationFrame(place);
    });
    observer.observe(el);
    observer.observe(pane);
    observer.observe(bubble);
    position.current = place;
    place();
    focus.lift();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const rect = el.getBoundingClientRect();
      const origin = Math.max(0, Math.min(rect.width, x - rect.left));
      el.style.transformOrigin = origin + 'px ' + Math.max(0, Math.min(rect.height, y - rect.top)) + 'px';
      const spring = { duration: messageLift.spring * 1000, easing: 'cubic-bezier(.18,1.24,.32,1)' };
      el.animate([{ scale: String(messageLift.scale) }, { scale: '1' }], spring);
      el.animate([{ opacity: 0 }, { opacity: 1 }], 60);
      for (const button of el.querySelectorAll<HTMLElement>('.chat-quick button')) {
        const distance = Math.abs(button.offsetLeft + button.offsetWidth / 2 - origin);
        button.animate([{ scale: '0.28', opacity: 0 }, { scale: '1', opacity: 1 }],
          { ...spring, fill: 'backwards', delay: messageLift.wave * 1000 * distance / rect.width });
      }
    }
    const close = () => el.requestClose();
    window.addEventListener('blur', close);
    window.addEventListener('resize', place);
    return () => {
      el.close();
      observer.disconnect();
      position.current = undefined;
      cancelAnimationFrame(frameRequest);
      focus.close();
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', place);
    };
  }, [x, y, bubble, allowReaction]);

  function choose(emoji: string) {
    dismiss();
    try { react(message, emoji, reactionTarget); }
    catch { failed('Couldn’t save this reaction.'); }
  }

  const reaction = (emoji: string, label?: string) => <button key={emoji} title={label || emoji}
    aria-pressed={mineAll.includes(emoji)} onClick={() => choose(emoji)}>{emoji}</button>;
  return <dialog className="chat-menu chat-message-menu" ref={dialog} aria-label="Message actions"
    style={{ height: expanded && allowReaction ? emojiPickerHeight : undefined }}
    closedby="any"
    // Repeated right-clicks can land on the menu that just opened.
    // Only an outside press or a menu action should dismiss it.
    onContextMenu={e => e.preventDefault()}
    onCancel={dismiss} onKeyDown={e => {
      if (!expanded && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.chat-actions button:enabled'));
        const step = e.key === 'ArrowDown' ? 1 : -1;
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        e.stopPropagation();
        rows[index < 0 ? (step === 1 ? 0 : rows.length - 1) : (index + step + rows.length) % rows.length]?.focus();
      }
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
        {query.trim() ? searchReactions(query, [...quick, ...mineAll]).map(({ emoji, keywords }) => reaction(emoji, keywords)) :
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
        {copyLink && <button onClick={() => {
          dismiss();
          void navigator.clipboard.writeText(copyLink).catch(() => failed('Couldn’t copy link.'));
        }}><Link2 size={16}/> Copy link</button>}
        {copyText && <button onClick={() => {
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
