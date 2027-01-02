import { Pencil, Plus, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotApp } from '../../shared/useBotApp';
import type { TileEdit } from '../../../mobile/botBlock';
import type { BotBlock, BotConversation, BotView } from '../../../mobile/botUi';
import { useChat } from '../../../mobile/chatContext';
import { tileMaskUri } from '../../../mobile/tileMask';
import { collectionTileArt } from '../../../mobile/collectionIndex';
import { useQuickAdd } from '../../../mobile/useQuickAdd';

type Props = { bot: BotConversation; view: BotView; kit: BotApp['kit'] };
type Catalog = Extract<BotBlock, { type: 'quickAdd' }>;
type Suggestion = ReturnType<typeof useQuickAdd>['suggestions'][number];

export function QuickAdd(props: Props) {
  const { view } = props;
  const first = view.blocks[0];
  if (!view.approved || view.surface !== 'tab' || first?.type !== 'quickAdd') return null;
  const key = [view.botId, view.id, view.viewId, view.groupAppRevision, first.id, first.actionId, first.field];
  return <Entry key={JSON.stringify(key)} {...props} block={first} />;
}

function Artwork({ mask, image, icon }: Pick<Suggestion, 'mask' | 'image' | 'icon'>) {
  const uri = useMemo(() => mask && tileMaskUri(mask, '#000000'), [mask]);
  if (uri) return <span className="entry-art" aria-hidden style={{ maskImage: 'url(' + uri + ')' }}/>;
  if (image) return <img alt="" draggable={false} src={'data:image/jpeg;base64,' + image} />;
  return <span className="entry-initial" aria-hidden>{icon}</span>;
}

function Entry({ bot, view, block, kit }: Props & { block: Catalog }) {
  const online = useChat().connection === 'online';
  const field = useRef<HTMLInputElement>(null);
  const list = useId();
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState<Suggestion>();
  const [last, setLast] = useState<{ label: string; amount?: string; revision: number }>();
  const entry = useQuickAdd(bot, view, block, online);
  const hasText = !!entry.text.trim();
  const open = focused && !entry.error;
  const results = hasText ? entry.suggestions : last ? entry.related(last.label).filter(item => item.label !== last.label) : entry.ideas;
  const expanded = open && results.length > 0;
  const index = expanded && !entry.disabled && selected ? results.findIndex(row =>
    row.value === selected.value && row.label === selected.label && row.detail === selected.detail &&
    row.amount === selected.amount && row.custom === selected.custom && row.recent === selected.recent) : -1;
  const options = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { options.current?.scrollTo(0, 0); }, [entry.text]);
  const active = index >= 0 ? list + '-' + index : undefined;
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // The send acknowledgement can arrive before the updated board. Only
  // offer an edit supplied by a unique, current tile on that same tab.
  const name = hasText ? entry.target ?? entry.text.trim() : last?.label;
  const match = open && name && (!last || view.revision > last.revision) ? entry.activeItem(name) : undefined;
  const edit = !entry.pending && !match?.disabled && !match?.confirm && match?.tile?.edit;
  const added = !!last || !!match;
  const quantities = edit && edit.prompt.field === block.collection?.quantity ? entry.quantityChoices(edit.prompt.value) : [];
  const updating = edit && kit.quantity?.actionId === edit.actionId ? kit.quantity.value : undefined;
  const busy = entry.disabled || kit.disabled || !!kit.quantity;
  const restored = !focused && !entry.error ? kit.restored : undefined;
  const amount = restored && (kit.quantity?.actionId === restored.edit.actionId ? kit.quantity.value : restored.edit.prompt.value);
  useLayoutEffect(() => {
    if (!restored) return;
    // The docked row replaces the transient confirmation in this same space.
    if (kit.feedback?.kind === 'toast') kit.dismissFeedback();
    // Restoring a tile can leave focus on the page body when its old button unmounts.
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      const panel = field.current?.closest('.bot-app, .chat-pane');
      if (!panel || panel.closest('[inert]') || (event.target !== document.body && !panel.contains(event.target as Node))) return;
      event.preventDefault();
      kit.dismissRestore();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [kit, restored]);

  function amounts(label: string, target: TileEdit, values: string[]) {
    const current = kit.quantity?.actionId === target.actionId ? kit.quantity.value : target.prompt.value;
    return <div className="bot-amounts" role="group" aria-label={target.prompt.label}>
      {values.map(value => <button type="button" key={JSON.stringify([view.revision, target.actionId, value])}
        disabled={busy || !!entry.pending || value === current} aria-pressed={value === current}
        aria-label={'Set ' + label + ' to ' + value} onClick={() => {
          if (kit.quickQuantity(label, target, value) && open) field.current?.focus({ preventScroll: true });
        }}>{value}</button>)}
    </div>;
  }
  function close() {
    setFocused(false);
    setSelected(undefined);
    setLast(undefined);
  }
  function dismiss() {
    field.current?.blur();
    close();
  }
  function send(item?: Suggestion) {
    const value = item?.value ?? entry.text.trim();
    kit.dismissRestore();
    if (!entry.send(value)) return;
    const row = item ?? results.find(r => r.value === value);
    setLast({ label: row?.modified ? row.label + ': ' + row.detail : row?.label ?? value, amount: row?.amount, revision: view.revision });
    setSelected(undefined);
    field.current?.focus({ preventScroll: true });
    setFocused(true);
  }
  return <div className="bot-entry" data-search={open || undefined}
    onKeyDown={e => {
      if (e.key === 'Escape' && focused && !e.nativeEvent.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}>
    {restored && <div className="bot-restored">
      <div role="status"><bdi title={restored.label}>{restored.label}</bdi> · {amount}</div>
      {amounts(restored.label, restored.edit, restored.values)}
      <button type="button" aria-label="Dismiss quantity options" onClick={kit.dismissRestore}><X size={16}/></button>
    </div>}
    {open && <div className="bot-entry-backdrop" aria-hidden onMouseDown={e => e.preventDefault()} onClick={dismiss} />}
    <div className="bot-picker">
      {open && (added || expanded) && <div className="bot-matches" onMouseDown={e => e.preventDefault()}>
        {added && <div className="bot-added">
          {match?.tile && <Artwork {...collectionTileArt(entry.pack, match.label, match.tile)}/>}
          <div role="status">
            <small>{updating ? 'Updating…' : match ? 'Added' : entry.pending ? 'Sending…' : 'Last entry'}</small>
            <bdi>{match ? [match.label, updating ?? match.tile?.detail].filter(Boolean).join(' · ') :
              [last?.amount, name].filter(Boolean).join(' ')}</bdi>
          </div>
          {match && edit && <button type="button" aria-label={'Edit ' + match.label} disabled={busy}
            onClick={() => { field.current?.focus(); kit.edit(match.label, edit); }}>
            <Pencil size={14} aria-hidden /> Edit
          </button>}
        </div>}
        {match && edit && quantities.length > 0 && amounts(match.label, edit, quantities)}
        {expanded && <>
          {!hasText && !last && <small>Suggestions</small>}
          <div className="bot-suggestions" role="listbox" aria-label="Suggestions" id={list}
            data-ideas={!hasText || undefined} ref={options}>
            {results.map((item, i) => {
              const marker = item.custom ? 'Custom' : item.recent ? 'Recent' : undefined;
              const detail = [item.amount, (!item.amount || item.modified) && item.detail, marker].filter(Boolean).join(' · ');
              return <button key={item.value} type="button" role="option" tabIndex={-1}
                id={list + '-' + i} aria-selected={i === index} data-custom={item.custom || undefined}
                aria-label={['Add ' + item.label, item.amount, item.detail, marker].filter(Boolean).join(', ')}
                disabled={entry.disabled} onClick={() => send(item)}>
                <Artwork {...item}/>
                <bdi>{item.label}</bdi>
                {hasText && detail && <small data-amount={!!item.amount || undefined}>{detail}</small>}
              </button>;
            })}
          </div>
        </>}
      </div>}
      <form onSubmit={e => { e.preventDefault(); if (hasText) send(); else dismiss(); }}>
        <label><Search size={16} aria-hidden />
          <input ref={field} type="search" placeholder={last ? 'Next item…' : block.placeholder} aria-label={block.placeholder}
            role="combobox" aria-autocomplete="list" aria-expanded={expanded}
            aria-controls={expanded ? list : undefined} aria-activedescendant={active}
            autoComplete="off" spellCheck={false} value={entry.text} onFocus={() => { kit.dismissRestore(); setFocused(true); }} onClick={() => setFocused(true)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              // A repaint can remove a highlighted match before Enter. Never submit a partial draft in its place.
              if (e.key === 'Enter' && (hasText || selected !== undefined)) {
                e.preventDefault();
                if (!e.repeat && index >= 0) send(results[index]);
                else if (!e.repeat && selected === undefined && !entry.blocked) send(entry.suggestions.find(row => row.preferred));
                else setSelected(undefined);
              }
              if (expanded && !entry.disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                const next = e.key === 'ArrowDown' ? index + 1 : (index < 0 ? results.length : index) - 1;
                setSelected(results[next]);
              }
            }}
            onChange={e => { setFocused(true); setSelected(undefined); setLast(undefined); entry.setText(e.target.value); }}/>
        </label>
        {hasText && <button type="submit" aria-label="Add item" disabled={entry.disabled}><Plus size={19}/></button>}
        {open && <button type="button" onClick={() => { entry.setText(''); dismiss(); }}>{hasText ? 'Cancel' : 'Done'}</button>}
      </form>
    </div>
    {entry.error ? <div role="alert">{entry.error}
      <button disabled={!online} onClick={entry.retry}>Retry</button>
      <button onClick={() => { setLast(undefined); entry.discard(); }}>Discard</button>
    </div> : !online ? <small role="status">Offline · Search only</small> :
      entry.pending > 0 && !open ? <small className="bot-queued" role="status">{entry.pending} pending</small> : null}
  </div>;
}
