import { Plus, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import type { BotBlock, BotConversation, BotView } from '../../../mobile/botUi';
import { useChat } from '../../../mobile/chatContext';
import { tileMaskUri } from '../../../mobile/tileMask';
import { useQuickAdd } from '../../../mobile/useQuickAdd';

type Props = { bot: BotConversation; view: BotView };
type Catalog = Extract<BotBlock, { type: 'quickAdd' }>;

export function QuickAdd({ bot, view }: Props) {
  const first = view.blocks[0];
  if (!view.approved || view.surface !== 'tab' || first?.type !== 'quickAdd') return null;
  return <Entry key={JSON.stringify([view.id, first.id])} bot={bot} view={view} block={first} />;
}

function Entry({ bot, view, block }: Props & { block: Catalog }) {
  const online = useChat().connection === 'online';
  const field = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const entry = useQuickAdd(bot, view, block, online);
  const hasText = !!entry.text.trim();
  const results = hasText ? entry.suggestions : entry.ideas;
  const open = focused && !entry.error && results.length > 0;
  function send(value?: string) {
    if (!entry.send(value)) return;
    field.current?.focus();
    setFocused(false);
  }
  return <div className="bot-entry" data-search={open ? true : undefined}
    onKeyDown={e => {
      if (e.key === 'Escape' && focused) {
        e.preventDefault();
        e.stopPropagation();
        field.current?.focus();
        setFocused(false);
      }
    }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    {open &&
      <div className="bot-suggestions" data-ideas={!hasText || undefined} key={entry.text}>
        {!hasText && <small>Suggestions</small>}
        {results.map(item => <button key={item.value} type="button"
          aria-label={['Add ' + item.label, item.amount, item.detail].filter(Boolean).join(', ')}
          disabled={entry.disabled} onMouseDown={e => e.preventDefault()} onClick={() => send(item.value)}>
          {item.mask ? <span className="entry-art" aria-hidden
            style={{ maskImage: 'url(' + tileMaskUri(item.mask, '#000000') + ')' }}/> :
            item.image ? <img alt="" draggable={false} src={'data:image/jpeg;base64,' + item.image}
              style={{ width: 34, height: 34, borderRadius: 7, objectFit: 'cover' }} /> :
            <span className="entry-initial" aria-hidden>{item.icon}</span>}
          <bdi>{item.label}</bdi>
          {hasText && (item.amount || item.detail) && <small>{item.amount || item.detail}</small>}
        </button>)}
      </div>}
    <form onSubmit={e => { e.preventDefault(); if (hasText) send(); }}>
      <label><Search size={16} />
        <input ref={field} type="search" placeholder={block.placeholder} aria-label={block.placeholder}
          autoComplete="off" spellCheck={false} value={entry.text} onFocus={() => setFocused(true)} onClick={() => setFocused(true)}
          onChange={e => { setFocused(true); entry.setText(e.target.value); }}/>
      </label>
      {focused && !hasText && <button type="button" onClick={() => { field.current?.blur(); setFocused(false); }}>Done</button>}
      {hasText && <button type="submit" aria-label="Add item" disabled={entry.disabled}><Plus size={19}/></button>}
    </form>
    {entry.error ? <div role="alert">{entry.error}
      <button disabled={!online} onClick={entry.retry}>Retry</button>
      <button onClick={entry.discard}>Discard</button>
    </div> : !online || entry.pending > 0 ? <small role="status">{online ? entry.pending + ' pending' : 'Offline · Search only'}</small> : null}
  </div>;
}
