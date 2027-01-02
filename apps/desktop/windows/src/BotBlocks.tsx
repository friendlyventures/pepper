import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { botImageSize, linkHost, type BotBlock } from '../../../mobile/botBlock';
import { Check, LayoutGrid, List, Pencil, Search } from 'lucide-react';
import { blockRows, isTileGrid, useTileGrid, useBotChart, useBotBlocks, useBotFormKey, useBotSegments, type BotBlocksProps, type BotForm } from '../../../mobile/useBotBlocks';
import { isMovingTile } from '../../../mobile/tileMoves';
import { tileMaskUri } from '../../../mobile/tileMask';
import { inputModes, rangeLabel } from '../../../mobile/botLayout';
import { Drawing, Intent } from './BotLayout';
import './BotBlocks.css';

export function BotBlocks(props: BotBlocksProps) {
  const key = useBotFormKey(props.blocks);
  return <Controls key={key} {...props} />;
}

function Controls(props: BotBlocksProps) {
  const form = useBotBlocks(props);
  return <div className="bot-blocks">
    {blockRows(props.blocks).map(row => {
      if ('shelves' in row) return <div className="bb-shelves" key={row.key}>
        {row.shelves.map(({ block, index, key }) => <Section key={key} block={block} path={String(index)} form={form} />)}
      </div>;
      const { block, index, gridCaption } = row;
      return <Block key={itemKey(block, index)} block={block} path={String(index)} form={form} gridCaption={gridCaption} />;
    })}
  </div>;
}

function itemKey(block: BotBlock, index: number) {
  if (block.type === 'grid' && block.browse) return 'grid:' + block.browse;
  return block.type === 'segments' ? 'segments:' + block.id : index;
}

function Block({ block, path, form, gridCaption }: { block: BotBlock; path: string; form: BotForm; gridCaption?: boolean }) {
  switch (block.type) {
    // The tab host pins quick entry outside the scrolling block list.
    case 'quickAdd': return null;
    case 'panel':
      return <div className={'bb-flow bb-flow-' + (block.direction ?? 'column') + (block.motion ? ' bb-' + block.motion : '')}
        style={{ gap: block.gap ?? 10, padding: block.padding ?? (block.tone && block.tone !== 'plain' ? 12 : 0),
          borderRadius: block.radius ?? 12, backgroundColor: block.tone === 'card' ? 'var(--surface)' :
            block.tone === 'accent' ? 'var(--selection)' : undefined }}>
        {block.blocks.map((child, i) => <Block key={itemKey(child, i)} block={child} path={path + '.' + i} form={form} />)}
      </div>;
    case 'when':
      return form.values.get(block.field) === block.equals
        ? <div className="bb-stack">{block.blocks.map((child, i) =>
          <Block key={itemKey(child, i)} block={child} path={path + '.' + i} form={form} />)}</div> : null;
    case 'intent':
      return <Intent key={JSON.stringify([block, form.blocked])} block={block} disabled={form.blocked} />;
    case 'drawing':
      return <Drawing block={block} />;
    case 'range': {
      const current = Number(form.values.get(block.id) ?? block.value);
      const text = rangeLabel(block, current);
      return <label className="bb-field">{block.label} · {text}
        <input type="range" min={block.min} max={block.max} step={block.step ?? 1} value={current}
          aria-label={block.label} aria-valuetext={text} disabled={form.blocked} style={{ accentColor: 'var(--primary)' }}
          onChange={e => form.set(block.id, e.currentTarget.value)} />
      </label>;
    }
    case 'article':
      return <Article block={block} path={path} form={form} />;
    case 'image':
      return <Picture raw={block.image} alt={block.alt} />;
    case 'segments':
      return <Segments block={block} path={path} form={form} />;
    case 'section':
      return <Section block={block} path={path} form={form} />;
    case 'stack': case 'row': case 'grid':
      if (isTileGrid(block)) return <TileGrid block={block} path={path} form={form} />;
      return <div className={'bb-' + block.type}>
        {block.blocks.map((child, i) => <Block key={itemKey(child, i)} block={child} path={path + '.' + i} form={form} />)}
      </div>;
    case 'text': {
      const copy = gridCaption ? <h3 className="bb-grid-caption">{block.text}</h3> :
        block.style === 'title' ? <h3 className="bb-title">{block.text}</h3> :
        <div className={'bb-text bb-' + (block.style ?? 'body')}>{block.text}</div>;
      return form.isNew(block.newSince) ? <div className="bb-field"><NewMark />{copy}</div> : copy;
    }
    case 'divider':
      return <div className="bb-divider" role="separator" />;
    case 'metric':
      return <div className="bb-panel">
        <span className="bb-caption">{block.label}</span>
        <strong className="bb-value">{block.value}</strong>
        {block.detail && <span className="bb-caption">{block.detail}</span>}
      </div>;
    case 'chart':
      return <Chart block={block} />;
    case 'progress': {
      const percent = Math.round(block.value * 100);
      return <div className="bb-field" role="progressbar" aria-label={block.label} aria-valuenow={percent}>
        <div className="bb-axis"><span>{block.label}</span><span>{percent}%</span></div>
        <div className="bb-track"><div style={{ width: percent + '%' }} /></div>
      </div>;
    }
    case 'input':
      return <label className="bb-field">
        <span className="bb-caption">{block.label}{block.required ? ' *' : ''}</span>
        {(block.lines ?? 1) > 1 ? <textarea className="bb-input" rows={block.lines} disabled={form.blocked}
          required={block.required} autoComplete="off" spellCheck={false} inputMode={inputModes[block.keyboard ?? 'text']}
          placeholder={block.placeholder} value={form.values.get(block.id) ?? ''}
          onChange={e => form.set(block.id, e.currentTarget.value)} /> :
        <input className="bb-input" inputMode={inputModes[block.keyboard ?? 'text']} disabled={form.blocked} required={block.required} autoComplete="off" spellCheck={false}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && block.submitActionId) {
              e.preventDefault();
              form.submitInput(block);
            }
          }}
          placeholder={block.placeholder} value={form.values.get(block.id) ?? ''}
          onChange={e => form.set(block.id, e.currentTarget.value)} />}
      </label>;
    case 'toggle':
      return <label className="bb-axis">
        <span>{block.label}</span>
        <input className="bb-switch" type="checkbox" role="switch" disabled={form.blocked}
          checked={form.values.get(block.id) === 'true'} onChange={e => form.set(block.id, String(e.currentTarget.checked))} />
      </label>;
    case 'choice':
      return <div className="bb-field" role="group" aria-label={block.label}>
        <span className="bb-caption">{block.label}</span>
        <div className="bb-row">
          {block.options.map(option => <button type="button" key={option.id} className="bb-control" disabled={form.blocked}
            aria-pressed={option.id === form.values.get(block.id)} onClick={() => form.set(block.id, option.id)}>{option.label}</button>)}
        </div>
      </div>;
    case 'button': case 'link': {
      const confirming = block.type === 'button' && form.confirming(path, block);
      const tile = block.type === 'button' && !confirming ? block.tile : undefined;
      const art = block.type === 'button' && tile ? form.tileArt(block) : undefined;
      const edit = tile?.edit;
      const moving = isMovingTile(block);
      const change = edit && form.onEdit && block.type === 'button' && !block.disabled && !form.blocked
        ? () => form.onEdit?.(block.label, edit) : undefined;
      return <div className="bb-field" data-editable={!!edit || undefined}>
        {confirming && <div role="alert">{block.confirm ?? block.label + '?'}</div>}
        <button type="button" role={block.type === 'link' ? 'link' : undefined} className={tile ? 'bb-tile' : 'bb-control'}
          aria-pressed={tile?.checked} aria-keyshortcuts={change ? 'F2 Shift+F10' : undefined}
          onContextMenu={change ? e => {
            e.preventDefault();
            e.stopPropagation();
            change();
          } : undefined} onKeyDown={e => {
            if (change && (e.key === 'F2' || e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
              e.preventDefault();
              change();
            }
            if (tile && e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
          }}
          disabled={form.blocked || (block.type === 'button' && block.disabled)} aria-busy={moving || form.busy === path}
          data-updating={moving || (tile && form.updating && block.type === 'button' && !block.disabled) || undefined}
          data-waiting={tile && form.busy === path && block.type === 'button' && form.slowTile === block.actionId ? true : undefined}
          data-style={block.type === 'button' ? block.style : undefined} onClick={() => void form.press(path, block)}>
          {tile ? <>
            {art?.mask ? <TileInk mask={art.mask} /> : art?.image ? <Picture raw={art.image} layout="tile-art" /> :
              art?.icon && <span className="bb-glyph" aria-hidden>{art.icon}</span>}
            <span className="bb-tile-text"><span className="bb-tile-name">{block.label}</span>
              {tile.detail && <span className="bb-caption">{tile.detail}</span>}</span>
            {tile.checked !== undefined && <span className="bb-ring" aria-hidden>{tile.checked && <Check size={13} strokeWidth={3} />}</span>}
          </> : block.label}
          {block.type === 'link' && <>&nbsp;↗<span className="bb-caption">{linkHost(block.url)}</span></>}
        </button>
        {edit && form.onEdit && <button type="button" className="bb-edit" aria-label={'Edit ' + block.label}
          title={'Edit ' + block.label + ' (F2)'} disabled={!change} onClick={change}>
          <Pencil size={14} aria-hidden />
        </button>}
        {confirming && <button className="bb-control" type="button" disabled={form.blocked} onClick={form.cancel}>Cancel</button>}
        {form.issue?.path === path && <div role="alert" className="bb-error">{form.issue.message}</div>}
      </div>;
    }
  }
}

function TileInk({ mask }: { mask: string }) {
  const uri = useMemo(() => tileMaskUri(mask, '#000000'), [mask]);
  return <span className="bb-ink" aria-hidden style={{ maskImage: 'url(' + uri + ')' }} />;
}

function TileGrid({ block, path, form }: {
  block: Extract<BotBlock, { type: 'grid' }>; path: string; form: BotForm;
}) {
  const { list, setList, query, setQuery, visible } = useTileGrid(block.blocks, path);
  return <div className="bb-stack">
    {block.browse && <div className="bb-axis">
      <label className="bb-filter">
        <Search size={16} aria-hidden />
        <input type="search" aria-label="Search items" autoComplete="off" spellCheck={false} placeholder="Search items"
          value={query} maxLength={128} onChange={e => { form.cancel(); setQuery(e.currentTarget.value); }} />
      </label>
      <button type="button" className="bb-layout" aria-label={list ? 'Show grid' : 'Show list'}
        onClick={() => { form.cancel(); setList(!list); }}>
        {list ? <LayoutGrid size={16} aria-hidden /> : <List size={17} aria-hidden />}
        {list ? 'Grid' : 'List'}
      </button>
    </div>}
    {visible.length ? <div className={list ? 'bb-list' : 'bb-tiles'}>
      {visible.map(cell => <Block key={cell.key} block={cell.button} path={cell.path} form={form} />)}
    </div> : <span role="status" className="bb-caption">No matches in this section</span>}
  </div>;
}

function Picture({ raw, alt, layout }: { raw: string; alt?: string; layout?: 'lead' | 'thumb' | 'tile-art' }) {
  const size = useMemo(() => botImageSize(raw), [raw]);
  const [failed, setFailed] = useState<string>();
  if (!size || failed === raw) return alt ? <span>{alt}</span> : null;
  return <img alt={alt ?? ''} draggable={false} src={'data:image/jpeg;base64,' + raw}
    className={'bb-' + (layout ?? 'image')} width={size.width} height={size.height}
    onError={() => setFailed(raw)} />;
}

function NewMark() {
  return <span className="bb-mark">New</span>;
}

function Segments({ block, path, form }: {
  block: Extract<BotBlock, { type: 'segments' }>; path: string; form: BotForm;
}) {
  const { panel, select, move } = useBotSegments(block);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  return <div className="bb-stack">
    <div className="bb-segments" role="tablist">
      {block.options.map((option, index) =>
        <button key={option.id} id={id + option.id} type="button" role="tab" ref={button => { buttons.current[index] = button; }}
          aria-selected={panel === option} aria-controls={id} tabIndex={panel === option ? 0 : -1}
          onClick={() => select(option.id)} onKeyDown={event => {
            if (event.altKey || event.metaKey || event.ctrlKey) return;
            const next = move(index, event.key);
            if (next === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            buttons.current[next]?.focus();
          }}>{option.label}</button>)}
    </div>
    <div key={panel.id} id={id} role="tabpanel" aria-labelledby={id + panel.id} tabIndex={0} className="bb-stack">
      {panel.blocks.map((child, i) =>
        <Block key={i} block={child} path={path + '.' + panel.id + '.' + i} form={form} />)}
    </div>
  </div>;
}

// Give native double-click word selection a short head start. Any second
// gesture cancels this pending click, including scrolling to another story.
function deferHeadline(open: () => void) {
  const controller = new AbortController();
  function cancel() {
    clearTimeout(timer);
    controller.abort();
  }
  const timer = setTimeout(() => {
    cancel();
    if (!window.getSelection()?.toString()) open();
  }, 250);
  for (const type of ['pointerdown', 'keydown', 'scroll', 'blur']) {
    window.addEventListener(type, cancel, { capture: true, signal: controller.signal });
  }
  return cancel;
}

function Article({ block, path, form }: {
  block: Extract<BotBlock, { type: 'article' }>; path: string; form: BotForm;
}) {
  const { title, description, image, source, url, featured } = block;
  const host = linkHost(url);
  const start = useRef<{ x: number; y: number; top: number; mouse: boolean } | null>(null);
  const cancel = useRef<() => void>(undefined);
  useLayoutEffect(() => () => {
    start.current = null;
    cancel.current?.();
  }, [title, url, form.blocked]);
  const open = host && url ? () => void form.press(path, { type: 'link', label: title, url }) : undefined;
  const photo = image && <Picture raw={image} layout={featured ? 'lead' : 'thumb'} />;
  const picture = photo && (open ? <button type="button" role="link" className="bb-photo"
    aria-label={'Read article: ' + title + ' · ' + host} onClick={open} disabled={form.blocked}>{photo}</button> : photo);
  return <div className="bb-story">
    <div className={open ? 'bb-linked' : undefined}>
      {featured && picture}
      <div className="bb-story-row">
        <div className="bb-story-text">
          <div className="bb-source">
            {form.isNew(block.newSince) && <NewMark />}
            <span dir="auto" className="bb-byline">{source}</span>
          </div>
          <strong dir="auto" className={featured ? 'bb-headline' : 'bb-story-title'}
            role={open ? 'link' : undefined} tabIndex={open ? (form.blocked ? -1 : 0) : undefined}
            aria-description={open ? host : undefined} aria-disabled={open ? form.blocked : undefined}
            onPointerDown={event => {
              start.current = open && !form.blocked && event.button === 0
                ? { x: event.clientX, y: event.clientY, top: event.currentTarget.getBoundingClientRect().top,
                  mouse: event.pointerType === 'mouse' } : null;
            }}
            onPointerCancel={() => { start.current = null; }}
            onClick={event => {
              if (!open || form.blocked) return;
              // Preserve native range selection. Dragging, scrolling, or replacing
              // an item during the gesture must not launch an article.
              const press = start.current;
              start.current = null;
              if (event.detail && (event.detail > 1 || !press || window.getSelection()?.toString() ||
                Math.abs(event.currentTarget.getBoundingClientRect().top - press.top) > 4 ||
                Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5)) return;
              if (event.detail && press?.mouse) cancel.current = deferHeadline(open);
              else open();
            }}
            onKeyDown={event => {
              if (!open || (event.key !== 'Enter' && event.key !== ' ')) return;
              event.preventDefault();
              if (!event.repeat && !form.blocked) open();
            }}>{title}</strong>
          {description && <span dir="auto" className="bb-summary">{description}</span>}
          {open && <button type="button" role="link" className="bb-story-link" dir="ltr" onClick={open}
            disabled={form.blocked} aria-busy={form.busy === path}>
            Read article ↗ <span>· {host}</span>
          </button>}
        </div>
        {!featured && picture}
      </div>
    </div>
    {form.issue?.path === path && <div role="alert" className="bb-error">{form.issue.message}</div>}
  </div>;
}

function Section({ block, path, form }: { block: Extract<BotBlock, { type: 'section' }>; path: string; form: BotForm }) {
  const [open, setOpen] = useState(!block.collapsed);
  return <div className="bb-field">
    <button type="button" className="bb-section" aria-expanded={open} onClick={() => { form.cancel(); setOpen(!open); }}>
      {block.label}
    </button>
    {open && <div className="bb-stack">
      {block.blocks.map((child, i) => <Block key={itemKey(child, i)} block={child} path={path + '.' + i} form={form} />)}
    </div>}
  </div>;
}

function Chart({ block }: { block: Extract<BotBlock, { type: 'chart' }> }) {
  const { bars, baseline, captions, selected, select, setWidth, gap } = useBotChart(block);
  const plot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const resize = new ResizeObserver(entries => setWidth(entries[0].contentRect.width));
    resize.observe(plot.current!);
    return () => resize.disconnect();
  }, [setWidth]);

  return <div className="bb-panel" role="group" aria-label={block.label}>
    <div className="bb-axis bb-caption bb-chart-title">
      <span>{block.label}</span>
      <span>{bars[selected].title}</span>
    </div>
    <div ref={plot} className="bb-plot" style={{ gap }}>
      <span className="bb-baseline" style={{ top: 90 * (1 - baseline / 100) }} />
      {bars.map(({ height, bottom, title, caption }, i) => <button key={i} type="button" className="bb-column"
        title={title} aria-label={title} aria-pressed={i === selected} onClick={() => select(i)}>
        <span className="bb-bar">
          <span style={{ bottom: bottom + '%', height: height + '%',
            background: block.values[i] < 0 ? 'var(--muted)' : 'var(--primary)' }} />
        </span>
        {captions && caption}
      </button>)}
    </div>
    {!captions && !!block.labels && bars.length > 1 && <div className="bb-axis bb-caption">
      <span>{bars[0].caption}</span><span>{bars[bars.length - 1].caption}</span>
    </div>}
  </div>;
}
