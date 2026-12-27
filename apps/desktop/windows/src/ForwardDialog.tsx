import { useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, CircleDotDashed, CircleEllipsis, Forward, Paperclip, Play, Captions, CircleUserRound, Image, UsersRound, X } from 'lucide-react';
import { recipientColumns, useForwardPicker } from '../../shared/useForwardPicker';
import type { Message, Person } from '../../../mobile/model';
import { useMediaSource } from '../../../mobile/useMediaSource';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';
import './album.css';

export function ForwardLabel({ name }: { name: string }) {
  return <div className="chat-attribution">
    <Forward size={13} aria-hidden/>
    <span>Forwarded from <bdi>{name}</bdi></span>
  </div>;
}

export function ForwardDialog({ messages, dismiss, stale }: {
  messages: readonly Message[]; dismiss: (notice?: string, forwarded?: boolean) => void; stale?: boolean;
}) {
  const { rows, recipients, first, title, attribution, preview, motion, previewLabel, canSubmit, copy, link, sent, busy, error,
    highlight, highlightTarget, keyboardMatch, moveTarget, query, changeQuery, comment, setComment,
    expanded, setExpanded, selected, toggleRecipient,
    submit, clearSelection, choices, dismiss: cancel } = useForwardPicker(messages, notice => dismiss(notice, !!notice));
  useLayoutEffect(() => {
    if (stale && !busy) cancel();
  }, [stale, busy, cancel]);
  const thumbnail = useMediaSource(first, !!first.image && !first.image.kind);
  const PreviewIcon = first.attachment ? Paperclip : first.image?.kind ? Play : first.image ? Image : Forward;
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  const [copyError, setCopyError] = useState(false);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setColumns(recipientColumns(entry.contentRect.width)));
    observer.observe(grid.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { grid.current!.scrollTop = 0; }, [query]);

  function toggle(peer: Person) {
    toggleRecipient(peer);
    if (query) {
      changeQuery('');
      search.current?.focus();
    }
  }

  function focusRecipient(index: number, step: number) {
    const buttons = grid.current!.querySelectorAll('button');
    while (buttons[index]?.disabled) index += step;
    if (index < 0) search.current?.focus();
    else buttons[index]?.focus();
  }

  return <Dialog data-glass="panel" className="win-forward" aria-label="Forward" busy={busy} dismiss={cancel}
    onKeyDown={e => {
      if (e.key === 'Escape' && expanded && !e.nativeEvent.isComposing) {
        e.preventDefault();
        setExpanded(false);
      }
    }}>
    <header>
      <h2 className="win-truncate">{recipients.map(p => p.name).join(', ') || title}</h2>
      {!!recipients.length && <button className="win-icon" disabled={busy} aria-label="Clear selection"
        onClick={clearSelection}><X size={15}/></button>}
      <button className="win-action" disabled={busy} onClick={cancel}>Cancel</button>
    </header>
    <input type="search" className="win-field" data-initial-focus ref={search}
      placeholder="Search chats" aria-label="Search chats" aria-controls="forward-recipients"
      aria-activedescendant={highlight ? 'recipient-' + highlight : undefined}
      value={query} disabled={busy} onChange={e => changeQuery(e.target.value)}
      onBlur={() => highlightTarget()} onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          const match = keyboardMatch();
          if (match) toggle(match);
        } else if (e.key.startsWith('Arrow') && (!query || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const next = moveTarget(e.key, columns);
          if (next !== undefined) grid.current?.children[next]?.scrollIntoView({ block: 'nearest' });
        }
      }}/>
    <div id="forward-recipients" className="win-forward-grid" ref={grid} style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
      {!rows.length && <p>No matching chats</p>}
      {rows.map((peer, i) => {
        const done = sent.includes(peer.id);
        const checked = selected.includes(peer.id);
        return <button key={peer.id} id={'recipient-' + peer.id} data-active={highlight === peer.id || undefined} aria-pressed={checked} disabled={busy || done}
          aria-label={done ? 'Forwarded to ' + peer.name : peer.name} title={peer.name}
          onKeyDown={e => {
            const step = { ArrowDown: columns, ArrowUp: -columns, ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (!step) return;
            e.preventDefault();
            focusRecipient(i + step, step);
          }}
          onClick={() => toggle(peer)}>
          <span className="win-forward-avatar">
            <Avatar person={peer} size={52}/>
            {(checked || done || peer.group) && <i>{checked || done ? <Check size={12}/> : <UsersRound size={12}/>}</i>}
          </span>
          <bdi>{peer.name}</bdi>
        </button>;
      })}
    </div>
    {error && <div role="alert">{sent.length > 0 && sent.length + ' sent. '}{error}</div>}
    {copyError && <div role="alert">Couldn’t copy text. Try again.</div>}
    <div className="win-forward-options">
      {expanded && choices.map(({ label, choose }, i) =>
        <button key={label} disabled={busy} onClick={choose}>
          {i ? <Captions size={16}/> : <CircleUserRound size={16}/>}{label}</button>)}
      <button className="win-forward-preview" aria-expanded={expanded} disabled={busy}
        aria-label={previewLabel} onClick={() => setExpanded(!expanded)}>
        {thumbnail.source ? <img alt="" src={thumbnail.source} onError={thumbnail.failed} draggable={false}/> :
          <PreviewIcon size={18} fill={PreviewIcon === Play ? "currentColor" : "none"}/>}
        <span><strong>{attribution}</strong><bdi>{preview}</bdi></span>
        {motion && <strong aria-hidden="true" title={motion.description}
          style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <CircleDotDashed size={17}/>{motion.label}
        </strong>}
        {expanded ? <ChevronDown size={17}/> : <CircleEllipsis size={17}/>}
      </button>
    </div>
    {recipients.length ? <footer>
      <input className="win-field" placeholder="Add a comment…" aria-label="Add a comment" value={comment}
        disabled={busy} onFocus={() => setExpanded(false)} onChange={e => setComment(e.target.value)}/>
      <button className="win-action primary" disabled={!canSubmit} onClick={submit}>
        {busy ? 'Sending…' : (error ? 'Retry' : 'Send') + ' (' + recipients.length + ')'}
      </button>
    </footer> : !!copy && <button className="win-action" onClick={async () => {
      try {
        await navigator.clipboard.writeText(copy);
        dismiss(link ? 'Link copied' : 'Text copied');
      } catch { setCopyError(true); }
    }}>{link ? 'Copy Link' : 'Copy Text'}</button>}
  </Dialog>;
}
