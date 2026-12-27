import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, UsersRound, X } from 'lucide-react';
import { useChat } from '../../../mobile/chatContext';
import { contactOnline, type Person } from '../../../mobile/model';
import { quickFrequent, quickKey, quickLayout, quickMatches, quickOffset } from '../../shared/quickSwitcher';
import { Avatar, OnlineDot } from './Avatar';
import { ClearSearch } from './ChatSearch';
import { Glass } from './Glass';
import './QuickSwitcher.css';

function geometry() {
  const titleBar = document.querySelector('.win-titlebar');
  return quickLayout(window.innerWidth, window.innerHeight - (titleBar?.clientHeight ?? 0));
}

export function QuickSwitcher({ current, recent, sorted, select, finished }: {
  current?: string; recent: string[]; sorted: Person[];
  select: (id: string) => void; finished: () => void;
}) {
  const chat = useChat();
  const panel = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [g, setGeometry] = useState(geometry);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  // Keep ordering stable during live sync, while still honoring removals.
  const [session] = useState(() => ({ current, recent, sorted,
    frequent: quickFrequent(chat.messages, chat.account.id, chat.history) }));
  const rows = useMemo(() => quickMatches(chat.contacts, session.sorted, session.current, session.recent,
    query, session.frequent), [chat.contacts, session, query]);
  const index = Math.max(0, rows.findIndex(row => row.person.id === selected));

  useLayoutEffect(() => {
    const dialog = panel.current!;
    const resize = () => setGeometry(geometry());
    window.addEventListener('resize', resize);
    dialog.showModal();
    input.current?.focus();
    return () => window.removeEventListener('resize', resize);
  }, []);
  useLayoutEffect(() => {
    const node = list.current!;
    if (rows.length) node.scrollTop = quickOffset(rows, index, node.scrollTop, node.clientHeight);
  }, [index, query, g.listHeight, rows.length]);

  function change(value: string) {
    setQuery(value);
    setSelected(undefined);
  }
  function open(id: string) {
    if (!panel.current?.open) return;
    panel.current.close();
    if (!document.querySelector('[data-switch-blocked="true"]')) select(id);
  }

  return <dialog ref={panel} className="win-quick" aria-label="Switch chat" data-testid="quick-panel" closedby="any"
    style={{ width: g.width, height: g.height }} data-glass="panel"
    onClose={event => {
      // Native dismissal restores focus immediately. Retain only the visual fade.
      const dialog = event.currentTarget;
      if (dialog.open) return;
      Promise.allSettled(dialog.getAnimations().map(a => a.finished)).then(finished);
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.altKey || event.metaKey) return;
      if (event.ctrlKey) {
        if (event.key.toLowerCase() === 'k') {
          event.preventDefault();
          input.current?.select();
        }
        return;
      }
      if (event.shiftKey && event.key !== 'Tab') return;
      const next = quickKey(event.shiftKey ? 'Shift+Tab' : event.key, index, rows.length);
      if (next === undefined && event.key !== 'Tab') return;
      event.preventDefault();
      event.stopPropagation();
      if (next === 'dismiss') return panel.current?.close();
      if (next === 'open') return open(rows[index].person.id);
      input.current?.focus();
      if (typeof next === 'number') setSelected(rows[next].person.id);
    }}>
    <Glass />
    <header style={{ height: g.headerHeight }} onClick={() => input.current?.focus()}>
      <Search size={17} aria-hidden />
      <input ref={input} role="combobox" aria-label="Switch chat" placeholder="Switch to a chat…"
        data-testid="quick-switch" spellCheck={false} autoComplete="off" value={query} aria-autocomplete="list"
        aria-controls="quick-results" aria-expanded aria-activedescendant={rows.length ? 'quick-' + index : undefined}
        onChange={event => change(event.target.value)} />
      <button tabIndex={-1} aria-label={query ? 'Clear search' : 'Close switcher'}
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          event.stopPropagation();
          if (!query) return panel.current?.close();
          change('');
          input.current?.focus();
        }}>{query ? <ClearSearch size={16} /> : <X size={14} />}</button>
    </header>
    <div ref={list} id="quick-results" role="listbox" aria-label="Chats" style={{ height: g.listHeight }}>
      {rows.map(({ person, parts, section }, i) => {
        const active = index === i;
        const present = contactOnline(person, chat);
        const unread = !person.saved && !!chat.unreadByPeer?.[person.id];
        const label = [person.name, person.bot && 'Bot', person.group && 'Group', present && 'Online', unread && 'Unread'];
        return <Fragment key={person.id}>
          {section && <div className="win-quick-section" style={{ height: g.sectionHeight }}>{section}</div>}
          <div role="option" id={'quick-' + i} aria-selected={active} aria-label={label.filter(Boolean).join(', ')}
            data-testid={'quick-result-' + person.id} style={{ height: g.rowHeight }}
            onMouseDown={event => event.preventDefault()} onClick={() => open(person.id)}>
            <span className="win-chat-photo"><Avatar person={person} size={28} /><OnlineDot online={present} /></span>
            {person.group && <UsersRound size={14} aria-hidden />}
            <bdi className="win-truncate">{parts.map((part, j) =>
              part.matched ? <mark key={j}>{part.text}</mark> : part.text)}</bdi>
            {unread && <span className="win-quick-dot" />}
            {active && <CornerDownLeft size={14} aria-hidden />}
          </div>
        </Fragment>;
      })}
      {!rows.length && <div className="win-quick-empty" role="status"><Search size={20} />No chats found</div>}
    </div>
    <footer style={{ height: g.footerHeight, paddingInline: g.narrow ? 12 : 17 }}>
      <span>Tab / ↑↓  Navigate</span><span>↵  Open</span><span>Esc  Close</span>
    </footer>
  </dialog>;
}
