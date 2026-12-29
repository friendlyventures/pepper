import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import type { ChatsProps, Message } from '../../../../mobile/model';
import { Conversation } from '../../src/Conversation';
import { makeChat } from './fixtures';

type Scenario = 'long' | 'short' | 'return' | 'search' | 'restore' | 'sync' | 'wheel' | 'hidden';
const peer = { id: 'river', name: 'River Park' };

function fixture(scenario: Scenario) {
  const messages: Message[] = Array.from({ length: 150 }, (_, i) => ({
    id: String(i), sender: peer.id, recipient: 'me', status: 'received',
    createdAt: Date.now() - (150 - i) * 1000, body: 'Message ' + i,
  }));
  const start = scenario === 'restore' ? 150 : scenario === 'short' || scenario === 'return' ? 147 : 33;
  const pending = new Set(messages.slice(start).map(m => m.id));
  const seen = new Set<string>();
  const history: ChatsProps['history'] = {
    firstUnread: () => messages.find(m => pending.has(m.id)),
    locate: (_, ref) => ({ stamp: messages[Number(ref.id)].createdAt, sequence: Number(ref.id) }),
    messageWindow(_, { anchor, before, after }) {
      const pivot = anchor?.sequence ?? messages.length;
      const left = Math.max(0, pivot - before);
      const right = Math.min(messages.length, pivot + after);
      const rows = messages.slice(left, right);
      return { messages: rows, positions: rows.map(m => ({ stamp: m.createdAt, sequence: Number(m.id) })),
        hasOlder: left > 0, hasNewer: right < messages.length, before: messages[left - 1], after: messages[right],
        siblings: [], quotes: [] };
    },
    pendingReadIds: (_, ids) => new Set(ids.filter(id => pending.has(id))),
    gallery: () => [],
    sharedCounts() { throw Error('Unexpected shared counts'); },
    sharedPage() { throw Error('Unexpected shared page'); },
    searchPage() { throw Error('Unexpected search'); },
  };
  const position = { id: '125', sender: peer.id, offset: 72 };
  return { chat: makeChat({ history }), pending, seen, positions: new Map([[peer.id, position]]), drafts: new Map(), messages };
}

function screen(scenario: Scenario) {
  return function Unread() {
    const [{ chat, pending, seen, positions, drafts, messages }] = useState(() => fixture(scenario));
    const [count, setCount] = useState(pending.size);
    const markRead = useCallback((_: string, ids: string[]) => {
      for (const id of ids) {
        seen.add(id);
        pending.delete(id);
      }
      setCount(pending.size);
    }, [pending, seen]);
    const [ready, resume] = useState(false);
    const [target, setTarget] = useState(scenario === 'search' ? messages[100] : undefined);
    useEffect(() => {
      const timer = setTimeout(() => {
        if (scenario === 'return' && seen.size) throw Error('Read behind overlay');
        if (scenario === 'wheel') {
          const view = document.querySelector<HTMLElement>('.chat-scroll')!;
          view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -140 }));
          view.scrollTop -= 140;
        }
        resume(true);
      }, scenario === 'return' ? 335 : 140);
      const verify = setTimeout(() => {
        const view = document.querySelector<HTMLElement>('.chat-scroll')!;
        const divider = view.querySelector('.chat-unread');
        const y = (element: Element) => element.getBoundingClientRect().top - view.getBoundingClientRect().top;
        const row = (id: number) => view.querySelector('[data-key="me:river:' + id + '"]')!;
        if (scenario === 'search' || scenario === 'restore' || scenario === 'wheel') {
          if (divider) throw Error('Unread jump overrode explicit navigation');
          if (scenario === 'restore' && Math.abs(y(row(125)) - 72) > 1) throw Error('Lost saved position');
          if (scenario === 'wheel' && Math.abs(y(row(125)) - 212) > 1) throw Error('Lost user scroll');
          if (scenario === 'search' && Math.abs(y(row(100)) - view.clientHeight / 2) > 35) throw Error('Lost search result');
        } else if (scenario === 'long' || scenario === 'sync' || scenario === 'hidden') {
          if (!divider || Math.abs(y(divider) - 50) > 1 || y(row(33)) < 50 || !seen.has('33')
            || [...seen].some(id => !row(Number(id)) || y(row(Number(id))) >= view.clientHeight - 50)) {
            throw Error('Incorrect unread boundary or offscreen read: ' + [...seen]);
          }
        } else if (!divider || view.scrollHeight - view.scrollTop - view.clientHeight > 1
          || [...seen].join() !== '147,148,149') throw Error('Three visible messages not acknowledged: ' + [...seen]);
      }, 730);
      return () => { clearTimeout(timer); clearTimeout(verify); };
    }, [seen]);
    const active = scenario !== 'return' || ready;
    const waiting = (scenario === 'sync' || scenario === 'wheel') && !ready;
    const history = waiting ? { ...chat.history!, firstUnread: () => undefined } : chat.history;
    // An activation can precede the first nonzero layout of a minimized window.
    return <ChatContext.Provider value={{ ...chat, history, markRead, unreadByPeer: { river: count } }}>
      {scenario === 'hidden' && !ready && <style>{'.chat-scroll { display: none !important; }'}</style>}
      <Conversation focused={active} covered={!active} peer={peer} drafts={drafts} positions={positions}
        find={() => {}} target={target} handled={() => setTarget(undefined)} inlineSearch={false}/>
    </ChatContext.Provider>;
  };
}

// Check the committed DOM before the next paint, then keep the exact same
// divider and tail position through activation and receipt acknowledgement.
function arrivals(batch: number, mode?: 'elsewhere' | 'hint') {
  const elsewhere = mode === 'elsewhere';
  return function Arrival() {
    const [book] = useState(() => {
      const book = fixture('restore');
      book.positions.clear();
      return book;
    });
    const { chat, pending, seen, positions, drafts, messages } = book;
    const [step, advance] = useState(0);
    const [count, setCount] = useState(0);
    const active = !batch || step === 0 || step >= 4;
    const waiting = mode === 'hint' && step >= 2 && step <= 4;
    const marker = useRef<Element | null>(null);
    const offset = useRef(0);
    const markRead = useCallback((_: string, ids: string[]) => {
      if (!active) throw Error('Read while inactive');
      for (const id of ids) {
        seen.add(id);
        pending.delete(id);
      }
      setCount(pending.size);
    }, [active, pending, seen]);
    useLayoutEffect(() => {
      const pane = document.querySelector<HTMLElement>('.chat-scroll')!;
      const line = pane.querySelector('.chat-unread');
      if (step === 2 || step === 3) {
        if (batch) {
          if (!line || !line.nextElementSibling?.querySelector('[data-key="me:river:150"]')) {
            throw Error('Missing first divider on arrival');
          }
          if (step === 2) marker.current = line;
          if (line !== marker.current || seen.size) throw Error('Divider moved or read while inactive');
        } else if (line) throw Error('Divider inserted during focused live chat');
      }
      if (step >= 4) {
        if (batch && !elsewhere) {
          if (line !== marker.current || Math.abs(pane.scrollTop - offset.current) > 1) throw Error('Focus disturbed unread position');
        } else if (line) throw Error('Unexpected divider on return');
        if (waiting) {
          const timer = setTimeout(() => {
            if (seen.size) throw Error('Read before unread reconciliation');
            advance(5);
          }, 340);
          return () => clearTimeout(timer);
        }
        const verify = setTimeout(() => {
          if (seen.size !== (elsewhere ? 0 : batch || 1)) throw Error('Incorrect read after focus');
          if (line && pane.querySelector('.chat-unread') !== line) throw Error('Divider lost on read');
        }, 355);
        return () => clearTimeout(verify);
      }
      const timer = setTimeout(() => {
        if (step === 1 || (step === 2 && batch > 1)) {
          const total = step === 1 ? 1 : batch - 1;
          for (let i = 0; i < total; i++) {
            const id = String(messages.length);
            messages.push({ ...messages.at(-1)!, id, createdAt: Date.now(), body: 'New ' + id });
            pending.add(id);
          }
          setCount(pending.size);
        }
        if (step === 3) {
          offset.current = pane.scrollTop;
          if (elsewhere) { pending.clear(); setCount(0); }
        }
        advance(step + 1);
      }, mode === 'hint' ? 15 : 40);
      return () => clearTimeout(timer);
    }, [step]);
    const history = { ...chat.history! };
    if (waiting) history.firstUnread = () => undefined;
    return <ChatContext.Provider value={{ ...chat, history, markRead, unreadByPeer: { river: waiting ? 0 : count },
      arrivingUnread: waiting ? { river: messages[150] } : undefined }}>
      <Conversation focused={active} covered={false} visit={batch > 1 && active && step ? 1 : 0}
        peer={peer} drafts={drafts} positions={positions} find={() => {}} handled={() => {}} inlineSearch={false}/>
    </ChatContext.Provider>;
  };
}

function latest(near: boolean) {
  return function Latest() {
    const [{ chat, positions, drafts }] = useState(() => {
      const book = fixture('restore');
      book.drafts.set(peer.id, { text: 'Unfinished draft' });
      book.messages.forEach((message, i) => {
        if (i % 3 === 0) message.body = 'An example of a longer note. '.repeat(8);
        if (i % 8 === 0) message.body = '☀️';
      });
      return book;
    });
    useEffect(() => {
      const pane = document.querySelector<HTMLElement>('.chat-scroll')!;
      const foot = document.querySelector<HTMLElement>('.chat-foot')!;
      const remaining = () => pane.scrollHeight - pane.scrollTop - pane.clientHeight;
      if (near) pane.scrollTop = pane.scrollHeight - pane.clientHeight - 320;
      const click = setTimeout(() => {
        const button = foot.querySelector<HTMLButtonElement>('.chat-jump');
        if (!button || !near && remaining() < pane.clientHeight) throw Error('Missing scroll-back position');
        button.click();
        if (!near && remaining() > 1) throw Error('Animated through distant history');
      }, 100);
      // Simulate an attachment expanding the composer during the jump.
      const grow = setTimeout(() => { foot.style.minHeight = '164px'; }, 180);
      const check = setTimeout(() => {
        const last = pane.querySelector('[data-key="me:river:149"]');
        if (!last || remaining() > 1 || last.getBoundingClientRect().bottom > foot.getBoundingClientRect().top ||
            foot.querySelector('.chat-jump') || foot.querySelector('textarea')?.value !== 'Unfinished draft') {
          throw Error('Jump missed the latest row or disturbed the draft');
        }
      }, 670);
      return () => { clearTimeout(click); clearTimeout(grow); clearTimeout(check); };
    }, []);
    return <ChatContext.Provider value={chat}>
      <Conversation focused covered={false} peer={peer} drafts={drafts} positions={positions}
        find={() => {}} handled={() => {}} inlineSearch={false}/>
    </ChatContext.Provider>;
  };
}

function scrollUp(paging: boolean) {
  return function ReadingBack() {
    const [{ chat, positions, drafts }] = useState(() => {
      const book = fixture('restore');
      book.positions.clear();
      book.drafts.set(peer.id, { text: 'Unfinished draft' });
      return book;
    });
    useEffect(() => {
      const view = document.querySelector<HTMLElement>('.chat-scroll')!;
      const row = view.querySelector(paging ? '[data-key="me:river:104"]' : '[data-key="me:river:144"]')!;
      const y = () => row.getBoundingClientRect().top;
      let check: number;
      const frame = requestAnimationFrame(() => {
        view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -160 }));
        if (paging) {
          // The compositor keeps moving after the first scroll requests a page.
          view.scrollTop = 210;
          view.dispatchEvent(new Event('scroll'));
          view.scrollTop = 0;
        } else {
          // A resize can be observed before Chromium delivers the scroll event.
          view.scrollTop -= 160;
          document.querySelector<HTMLElement>('.chat-compose')!.style.minHeight = '130px';
        }
        const before = y();
        check = window.setTimeout(() => {
          if (paging && !view.querySelector('[data-key="me:river:75"]')) throw Error('Missing older page');
          if (!row.isConnected || Math.abs(y() - before) > 1 ||
              document.querySelector('textarea')?.value !== 'Unfinished draft') {
            throw Error('Lost manual scroll or draft. Row displacement: ' + (y() - before));
          }
        }, 400);
      });
      return () => { cancelAnimationFrame(frame); clearTimeout(check); };
    }, []);
    return <ChatContext.Provider value={chat}>
      <Conversation focused covered={false} peer={peer} drafts={drafts} positions={positions}
        find={() => {}} handled={() => {}} inlineSearch={false}/>
    </ChatContext.Provider>;
  };
}

export const cases = {
  'scroll-resize-375': scrollUp(false), 'scroll-page': scrollUp(true),
  'jump-latest-375': latest(false), 'jump-near': latest(true),
  'unread-arrival-375': arrivals(1), 'unread-batch': arrivals(3), 'unread-live': arrivals(0), 'unread-other': arrivals(1, 'elsewhere'),
  'unread-hint-375': arrivals(3, 'hint'),
  'unread-long-375': screen('long'), 'unread-short': screen('short'), 'unread-resume-375': screen('return'),
  'unread-search': screen('search'), 'unread-restore': screen('restore'), 'unread-sync': screen('sync'),
  'unread-wheel-375': screen('wheel'),
  'unread-hidden-375': screen('hidden'),
};
