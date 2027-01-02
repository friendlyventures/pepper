import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChatContext } from '../../../../mobile/chatContext';
import { createBotUI } from '../../../../mobile/botUiSession';
import type { BotBlock, BotUI, BotView } from '../../../../mobile/botUi';
import type { Person } from '../../../../mobile/model';
import { Conversation } from '../../src/Conversation';
import { makeChat } from './fixtures';

const peer: Person = { id: 'picnic', name: 'Picnic', bot: {
  operator: 'Demo', description: 'Plan a picnic', status: 'connected', assigned: true, accessRevision: '1',
} };
const chat = makeChat({ contacts: [peer] });

const packed = '{"version":1,"rows":[{"id":"fruit","label":"Apples"}],"policy":{"units":["kg"]}}';
const digest = '0bfb7797afc11c43e892e419ab893c70a48d5965ab068896dc60d949b7ff59c4';

function board(revision: number, described: boolean): BotView {
  const restored = revision >= 3;
  const amount = revision === 4 ? '3' : '1';
  const bread: BotBlock = {
    type: 'button', label: 'Bread', style: restored ? 'primary' : 'secondary',
    actionId: restored ? 'complete.bread' : 'restore.bread',
    tile: { move: restored ? 'secondary' : 'primary', icon: 'B', detail: amount, edit: { actionId: 'edit.bread',
      prompt: { title: 'Edit Bread', label: 'Quantity', field: 'quantity', value: amount, submit: 'Save' } } },
  };
  const blocks: BotBlock[] = [{ type: 'quickAdd', id: 'picnic', collection: { quantity: 'quantity', moves: true, descriptions: true, pack: digest }, actionId: 'pack',
    field: 'item', allowCustom: true, placeholder: 'Pack an item', options: [], recent: [] }];
  const items: BotBlock[] = [{ type: 'button', label: 'Milk', style: 'primary', actionId: 'complete.milk', tile: { move: 'secondary', icon: 'M' } }];
  if (revision >= 2) items.push({ type: 'button', label: 'Apples', style: 'primary',
    actionId: 'complete.apples', tile: { move: 'secondary', icon: 'A', detail: described ? '2 kg · ripe' : '2 kg' } });
  if (restored) items.push(bread);
  blocks.push({ type: 'grid', blocks: items });
  if (!restored) blocks.push({ type: 'text', style: 'caption', text: 'Recently packed' }, { type: 'grid', blocks: [bread] });
  return { id: 'basket', viewId: 'basket', botId: peer.id, botName: peer.name, title: 'Basket', surface: 'tab',
    fallback: 'Picnic basket', revision, created: 1, approved: true, canApprove: false, private: false,
    open: false, notify: false, unread: false, alerts: false, blocks };
}

function collection(stop: 'added' | 'restored' | 'edited' | 'described') {
  return function Collection() {
    const [ui, publish] = useState<BotUI>();
    const tab = ui?.forPeer(peer.id)?.selected;
    const revision = tab?.packs?.has(digest) && tab.revision;
    useEffect(() => {
      const actions: string[] = [];
      const session = createBotUI({
        account: chat.account.id, directory: [peer], publish, current: () => true, active: () => true,
        store: { read: () => new Map(), save() {}, packs: {
          read: () => packed, retain() {}, write() {},
          async digest(text) {
            const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
            return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
          },
        } }, uuid: () => crypto.randomUUID(),
        async request(command) {
          if (command.action === 'invoke') actions.push(command.actionId + JSON.stringify(command.fields));
          const view = board(actions.length + 1, stop === 'described');
          return { ok: true, ack: 0, revision: view.revision, selected: view.id, views: [view] };
        },
      });
      session.sync(1, [peer]);
      const check = setTimeout(() => {
        const count = (stop === 'added' || stop === 'described') ? 1 : stop === 'restored' ? 2 : 3;
        const expected = stop === 'described' ? ['pack{"item":"2 kg Apples: ripe"}'] : ['pack{"item":"2 kg Apples"}', 'restore.bread{}', 'edit.bread{"quantity":"3"}'];
        if (actions.join() !== expected.slice(0, count).join()) throw Error('Unexpected collection actions ' + actions);
        const input = document.querySelector('.bot-entry input');
        const open = (stop === 'added' || stop === 'described');
        if (!input || (document.activeElement === input) !== open || !!document.querySelector('.bot-entry-backdrop') !== open) {
          throw Error('Unexpected collection search or focus');
        }
        if (stop === 'restored' && !document.querySelector('.bot-restored [aria-label="Set Bread to 1"][aria-pressed=true]:disabled')) {
          throw Error('Missing current quantity on restore');
        }
        const bread = [...document.querySelectorAll('.bb-tile-text')].find(tile => tile.querySelector('.bb-tile-name')?.textContent === 'Bread');
        if (stop === 'edited' && bread?.querySelector('.bb-caption')?.textContent !== '3') throw Error('Missing confirmed quantity');
      }, 650);
      return () => clearTimeout(check);
    }, []);

    useEffect(() => {
      if (!revision) return;
      const timer = setTimeout(() => {
        const field = document.querySelector<HTMLInputElement>('.bot-entry input')!;
        const key = (key: string) => flushSync(() => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        if (revision === 1) {
          field.focus();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, stop === 'described' ? '2 kg ripe apples' : '2 kg app');
          flushSync(() => field.dispatchEvent(new Event('input', { bubbles: true })));
          if (stop === 'described') key('Enter');
          else ['ArrowDown', 'ArrowDown', 'ArrowUp', 'Enter'].forEach(key);
        } else if (revision === 2 && stop !== 'added' && stop !== 'described') {
          key('Escape');
          document.querySelector<HTMLButtonElement>('.bb-tile[data-style=secondary]')!.click();
        } else if (revision === 3 && stop === 'edited') {
          document.querySelector<HTMLButtonElement>('.bot-restored [aria-label="Set Bread to 3"]')!.click();
        }
      });
      return () => clearTimeout(timer);
    }, [revision]);

    return <ChatContext.Provider value={{ ...chat, botUI: ui }}>
      <Conversation focused covered={false} peer={peer} drafts={new Map()} positions={new Map()}
        find={() => {}} handled={() => {}} inlineSearch={false}/>
    </ChatContext.Provider>;
  };
}

export const cases = {
  'collections-described-375': collection('described'),
  'collections-add-375': collection('added'),
  'collections-restore-dark': collection('restored'),
  'collections-edit-375': collection('edited'),
};
