import { Plus, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import type { BotBlock, BotConversation, BotView } from '../../../mobile/botUi';
import { useChat } from '../../../mobile/chatContext';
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
  function send(value?: string) {
    if (entry.send(value)) field.current?.focus();
  }
  return <div className="bot-entry" onFocus={() => setFocused(true)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <form onSubmit={e => { e.preventDefault(); if (hasText) send(); }}>
      <label><Search size={16} />
        <input ref={field} type="search" placeholder={block.placeholder} aria-label={block.placeholder}
          autoComplete="off" spellCheck={false} value={entry.text} onChange={e => entry.setText(e.target.value)}/>
      </label>
      {hasText && <button type="submit" aria-label="Add item" disabled={entry.disabled}><Plus size={19}/></button>}
    </form>
    {entry.error ? <div role="alert">{entry.error}
      <button disabled={!online} onClick={entry.retry}>Retry</button>
      <button onClick={entry.discard}>Discard</button>
    </div> : !online || entry.pending > 0 ? <small role="status">{online ? entry.pending + ' pending' : 'Offline · Search only'}</small> : null}
    {(focused || !!entry.text) && !entry.error && !!entry.suggestions.length &&
      <div className="bot-suggestions">{entry.suggestions.map(item =>
        <button key={item.value} aria-label={'Add ' + item.label + (item.detail ? ', ' + item.detail : '')}
          onMouseDown={e => e.preventDefault()} disabled={entry.disabled} onClick={() => send(item.value)}>
          <span><bdi>{item.label}</bdi>{(item.detail || item.recent) && <small>{item.detail || 'Recent'}</small>}</span>
          <Plus size={16} />
        </button>)}</div>}
  </div>;
}
