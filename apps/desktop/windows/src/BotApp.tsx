import { useChat } from '../../../mobile/chatContext';
import type { Person } from '../../../mobile/model';
import { useAppSettings } from '../../shared/useBotApp';
import { Bell, BellOff, ChevronDown, Keyboard, LockKeyhole } from 'lucide-react';
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { BotView } from '../../../mobile/botUi';
import { viewTitle } from '../../shared/botSurfaces';
import { useMarkView, type BotApp, type BotKeyboard } from '../../shared/useBotApp';
import { BotBlocks } from './BotBlocks';
import { openExternal } from './shell';
import './botApp.css';

type Props = { bot: BotApp };

export function Surface({ bot, view }: Props & { view: BotView }) {
  const app = bot.app!;
  const [error, setError] = useState('');
  return <>
    {view.private && <span className="bot-private"><LockKeyhole size={12}/>Only you</span>}
    {view.approved && <BotBlocks key={bot.key(view)} blocks={view.blocks}
      onLink={url => { void openExternal({ confirm: url }).catch(() => setError('Couldn’t open link.')); }}
      pending={app.pending === view.id} disabled={!!app.pending || !!(app.appOnly && app.loading)}
      onAction={(id, fields) => app.invoke(view, id, fields)} />}
    {error && <span role="alert">{error}</span>}
  </>;
}

export function BotCard({ bot, view, visible }: Props & { view: BotView; visible: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const [inside, setInside] = useState(false);
  useLayoutEffect(() => {
    if (bot.app?.appOnly || !view.unread || !visible) return;
    const node = ref.current!;
    const root = node.closest<HTMLElement>('.chat-scroll')!;
    let observer: IntersectionObserver;
    const size = new ResizeObserver(() => {
      observer?.disconnect();
      const css = getComputedStyle(root);
      const height = root.clientHeight - parseFloat(css.scrollPaddingTop) - parseFloat(css.scrollPaddingBottom);
      const threshold = Math.max(0, Math.min(.99, height * .6 / Math.max(1, node.offsetHeight)));
      observer = new IntersectionObserver(([entry]) => setInside(height > 0 && entry.isIntersecting && entry.intersectionRatio >= threshold), {
        root, threshold, rootMargin: '-' + css.scrollPaddingTop + ' 0px -' + css.scrollPaddingBottom + ' 0px',
      });
      observer.observe(node);
    });
    size.observe(root);
    size.observe(node);
    const footer = root.parentElement?.querySelector('.chat-foot');
    if (footer) size.observe(footer);
    return () => { observer?.disconnect(); size.disconnect(); setInside(false); };
  }, [bot.app?.appOnly, visible, view.unread]);
  useMarkView(bot.app, view, visible && inside);
  return <article className="bot-card" ref={ref} inert={!visible}>
    <div className="bot-heading"><strong>{view.botName}</strong>
      <time>{new Date(view.created * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
    </div>
    {view.title && <b>{view.title}</b>}
    <Surface bot={bot} view={view} />
  </article>;
}

export function BotPanel({ bot, hidden }: Props & { hidden: boolean }) {
  const { app, panel } = bot;
  const active = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState(false);
  useLayoutEffect(() => {
    setConfirm(false);
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [panel?.id]);
  if (!bot.tabs || !app) return null;
  const approve = () => {
    if (!panel) return;
    if (panel.approved && !confirm) return setConfirm(true);
    void app.approve(panel, !panel.approved).catch(() => {});
  };
  return <div className="bot-app" inert={hidden}>
    <div className="bot-tabbar"><nav className="bot-tabs" aria-label="Conversation views">
      <button aria-pressed={!panel} disabled={!!app.pending}
        onClick={() => bot.choose()}>Chat</button>
      <div className="bot-tabs-scroll">
      {[...app.tabs, ...app.approvals].map(tab => {
        const selected = panel?.id === tab.id;
        const title = viewTitle(tab, bot.group);
        return <button key={tab.id} ref={selected ? active : undefined} aria-pressed={selected}
          title={title} disabled={!!app.pending} onClick={() => bot.choose(tab)}>
          <span>{title}</span>{!tab.approved ? 'Review' : tab.unread && <i aria-label="Unread"/>}
        </button>;
      })}
      </div>
    </nav>
    {panel?.approved && <button className="bot-bell" disabled={!!app.pending} aria-pressed={panel.alerts}
            aria-label="Tab notifications" title={panel.alerts ? 'Mute notifications' : 'Enable notifications'}
            onClick={() => app.alerts(panel, !panel.alerts)}>
            {panel.alerts ? <Bell size={16}/> : <BellOff size={16}/>}
          </button>}</div>
    {panel && <div key={panel.id} className="bot-page" role="region" aria-label={panel.title} tabIndex={0}>
      <div className="bot-content">
        {!panel.approved && <p>Allow {panel.botName} to add “{panel.title}” to this conversation?</p>}
        <Surface bot={bot} view={panel} />
        {panel.canApprove && <div className="bot-allow">
          {confirm && <button onClick={() => setConfirm(false)}>Cancel</button>}
          <button disabled={!!app.pending} onClick={approve}>
            {!panel.approved ? 'Allow tab' : confirm ? 'Confirm removal' : 'Remove tab'}
          </button>
        </div>}
      </div>
    </div>}
    {app.error && <div role="alert" className="bot-alert">{app.error}</div>}
  </div>;
}

export function KeyboardButton({ keys, close }: { keys: BotKeyboard; close: () => void }) {
  if (!keys.available) return null;
  const label = keys.open ? 'Return to typing' : 'Open bot keyboard';
  return <button className="bot-trigger" aria-label={label} title={label}
    aria-expanded={keys.open} onClick={keys.open ? close : keys.toggle} disabled={keys.pending}>
    {keys.open ? 'ABC' : <Keyboard size={18}/>}
  </button>;
}

export function BotKeys({ bot, keys, close, focused }: Props & { keys: BotKeyboard; close: () => void; focused: boolean }) {
  useEffect(() => {
    if (!keys.open || !focused) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [keys.open, focused, close]);
  const view = keys.keyboard;
  if (!keys.open) return null;
  return <section className="bot-keys" aria-label="Bot keyboard">
    <header className="bot-heading"><strong>{view ? viewTitle(view, true) : 'Bot keyboards'}</strong>
      <button aria-label="Close keyboard" disabled={keys.pending} onClick={close}><ChevronDown size={18}/></button>
    </header>
    {view ? <Surface bot={bot} view={view}/> : bot.app!.keyboards.map(item =>
      <button className="bot-choice" key={item.id} onClick={() => keys.pick(item.id)}>{viewTitle(item, true)}</button>)}
  </section>;
}

export function AppSettings({ peer, active, ref }: { peer: Person; active?: boolean; ref?: Ref<(() => void) | undefined> }) {
  const { rows: choices, back } = useAppSettings(useChat(), peer, active);
  useImperativeHandle(ref, () => back, [back]);
  return <>{choices.map(choice => <section key={choice.key} className="bot-setting">
    <div className="bot-setting-body" data-review={choice.review || undefined}>
      <div>
        <strong dir="auto">{choice.title}</strong>
        {choice.publisher && <small dir="auto">{choice.publisher}</small>}
      </div>
      {choice.review && <p>{choice.message}</p>}
      <div className="win-buttons">
        {choice.review && <button className="win-action" onClick={choice.cancel}>Cancel</button>}
        <button className={choice.review ? 'win-action primary' : 'win-action'}
          disabled={choice.disabled} onKeyDown={event => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
          }} onClick={choice.submit}>{choice.label}</button>
      </div>
    </div>
    {choice.error && <p role="alert">{choice.error}</p>}
  </section>)}</>;
}
