import type { SearchActions } from '../../shared/searchActions';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, UsersRound, X } from 'lucide-react';
import type { Person } from '../../../mobile/model';
import { useChatTimestamp } from '../../../mobile/useChatTimestamp';
import { searchFilters, searchLabel, type SearchResult } from '../../../mobile/useChatSearch';
import type { ConversationSearchSession } from '../../../mobile/useConversationSearch';
import { chatSearchBar, railWidth, rowHeight, splitSidebar } from '../../shared/inboxLayout';
import { botSearchHit } from '../../shared/botContacts';
import { messageCopy } from '../../shared/messageCopy';
import { staticLocationBody } from '../../../mobile/location';
import { searchMenu } from './shell';
import { Avatar } from './Avatar';
import { Glass } from './Glass';
import { OverlayScrollbar } from './OverlayScrollbar';
import './chatSearch.css';

// A single cut-out glyph works on both solid and translucent search fields.
export function ClearSearch({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <path fillRule="evenodd" d="M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm-2.2 3.8-1 1L7 8l-2.2 2.2 1 1L8 9l2.2 2.2 1-1L9 8l2.2-2.2-1-1L8 7Z"/>
  </svg>;
}

export function SearchRow({ hit, active, select, actions }: { actions?: SearchActions; hit: SearchResult; active: boolean; select?: () => void }) {
  const timestamp = useChatTimestamp();
  const { person, message, title, snippet, match } = hit;
  const options = message && actions?.options(message);
  // Global results have no conversation actions. Their select handler is
  // withheld while refreshing, when the visible result may be stale.
  const canCopy = !!select && !!message?.body && !message.notificationPreview;
  const enabled = canCopy || (options && Object.values(options).some(Boolean));
  async function menu(row: HTMLButtonElement, x?: number, y?: number) {
    if (!enabled || !message) return;
    const rect = row.getBoundingClientRect();
    const { copyLink, copyText } = canCopy ? messageCopy(message) : { copyLink: undefined, copyText: false };
    const choice = await searchMenu(Math.round(x ?? rect.left + rect.width / 2),
      Math.round(y ?? rect.top + rect.height / 2), { ...options, copy: copyText, copyLink: !!copyLink,
        caption: !!(message.image || message.attachment) });
    if (!row.isConnected || row.ariaDisabled === 'true' || !choice) return;
    if (choice !== 'copy' && choice !== 'copyLink') return actions?.choose(message, choice);
    const text = choice === 'copyLink' ? copyLink : copyText && staticLocationBody(message.body);
    if (text) await navigator.clipboard.writeText(text);
  }
  return <button className="win-chat-row win-result"
    onMouseDown={enabled ? event => { if (event.button === 2) event.preventDefault(); } : undefined}
    onContextMenu={enabled ? event => {
      event.preventDefault();
      void menu(event.currentTarget, event.clientX, event.clientY).catch(() => {});
    } : undefined}
    onKeyDown={enabled ? event => {
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        void menu(event.currentTarget).catch(() => {});
      }
    } : undefined} style={{ height: rowHeight }} aria-label={[title, botSearchHit(person, message) && 'Bot', message && timestamp(message.createdAt), snippet].filter(Boolean).join(', ')}
    aria-current={active} aria-disabled={!select} onClick={select}>
    <Avatar person={person} size={40} />
    <span className="win-row-main">
      <span className="win-row-line">
        {person.group && <UsersRound size={13} aria-hidden />}
        <bdi className="win-truncate">{title}</bdi>
        {message && <time>{timestamp(message.createdAt)}</time>}
      </span>
      <span className={message ? 'win-snippet' : 'win-snippet win-truncate'} dir="auto">{match ? <>
        {snippet.slice(0, match[0])}<mark>{snippet.slice(...match)}</mark>{snippet.slice(match[1])}
      </> : snippet}</span>
    </span>
  </button>;
}

export function ChatSearch({ actions, session, peer, input, split, rail, menu, compose, footer, global, close }: {
  actions?: SearchActions; session: ConversationSearchSession; peer: Person; input: RefObject<HTMLInputElement | null>;
  menu: ReactNode; compose: ReactNode; footer: ReactNode; split: boolean; rail: boolean; global: () => void; close: () => void;
}) {
  const { query, type, list, filter, current, results, countLabel, canOlder, canNewer,
    older, newer, loadMore, loading, more, showProgress, choose } = session;
  const expanded = split || list;
  const scroll = useRef<HTMLDivElement>(null);
  const { height, margin, action, gap } = chatSearchBar;
  function closeFind() {
    if (list && !split) session.setList(false);
    else close();
  }
  function jump(move: () => void) {
    move();
    input.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [input, expanded, split]);
  useLayoutEffect(() => {
    if (split && list) session.setList(false);
  }, [split, list, session]);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [query, filter]);
  useLayoutEffect(() => {
    scroll.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [session.selectedKey, expanded]);

  return <section role="search" aria-label={'Search in ' + peer.name}
    className={'win-chat-search' + (split ? ' win-sidebar' : ' inline') + (expanded ? ' expanded' : '')}
    style={split ? splitSidebar : { left: rail ? railWidth : 0 }}>
    <div className={split ? 'win-toolbar' : 'win-chat-bar'} style={split ? undefined : { marginInline: margin }}>
      {split && menu}
      <div className={'win-search' + (expanded ? '' : ' chat-glass')} data-glass="pill"
        onClick={e => { if (!(e.target as Element).closest('button')) input.current?.focus(); }} style={split ? undefined : { height }}>
        <Glass />
        <Search size={13} />
        <input ref={input} placeholder="Search this chat" aria-label={'Search in ' + peer.name}
          value={query} spellCheck={false} onChange={e => type(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
            if (e.key === 'Enter' && list && current) choose(current);
            else if (e.key === 'Enter') older();
            else if (e.key === 'ArrowUp') older();
            else if (e.key === 'ArrowDown') newer();
            else return;
            e.preventDefault();
          }} />
        {(query || split) && <button aria-label={query ? 'Clear search' : 'Close search'}
          onClick={query ? () => { type(''); input.current?.focus(); } : closeFind}><ClearSearch/></button>}
      </div>
      {split ? compose : <button className="chat-round chat-glass" aria-label="Close search" title="Close search (Esc)" onClick={closeFind}>
        <Glass/><X size={16}/>
      </button>}
    </div>
    {expanded && <>
      <button className="win-scope" aria-label="Search all chats" onClick={global}>
        <Avatar person={peer} size={20}/><bdi className="win-truncate">{peer.name}</bdi><X size={14}/>
      </button>
      <div className="win-filters" role="group" aria-label="Search filters">
        {searchFilters.map(value => value !== 'all' && value !== 'chats' &&
          <button key={value} aria-pressed={filter === value}
            onClick={() => { session.filterBy(value); input.current?.focus(); }}>{searchLabel(value)}</button>)}
      </div>
    </>}
    <div className={'win-chat-nav' + (expanded ? '' : ' chat-glass')} style={{ marginInline: margin, gap }}>
      {!expanded && <Glass/>}
      <span role="status">{showProgress ? 'Searching…' : countLabel}</span>
      {!split && <button aria-expanded={list} onClick={() => jump(() => session.setList(!list))} style={{ height: action }}>
        {list ? 'Show in Chat' : 'Show as List'}
      </button>}
      <button aria-label="Older result" title="Older result" disabled={!canOlder} onClick={() => jump(older)}
        style={{ width: action, height: action }}><ChevronUp size={16}/></button>
      <button aria-label="Newer result" title="Newer result" disabled={!canNewer} onClick={() => jump(newer)}
        style={{ width: action, height: action }}><ChevronDown size={16}/></button>
    </div>
    {expanded && <div className="win-list" ref={scroll} onScroll={({ currentTarget: node }) => {
      if (more && node.scrollHeight - node.scrollTop - node.clientHeight < 140) loadMore();
    }}>
      <OverlayScrollbar/>
      <div className="win-list-content">
        {results.map(hit => <SearchRow actions={actions} key={hit.key} hit={hit} active={session.selectedKey === hit.key}
          select={() => jump(() => choose(hit))}/>)}
        {more && !loading && <button className="win-more" onClick={loadMore}>Show more</button>}
      </div>
    </div>}
    {split && footer}
  </section>;
}
