import { useEffect, useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import { Conversation } from '../../src/Conversation';
import { makeChat } from './fixtures';

const peer = { id: 'river', name: 'River Park' };
function fixture() {
  const chat = makeChat({ messages: [{
    id: '1', sender: peer.id, recipient: 'me', status: 'received', createdAt: Date.now(),
    body: 'Try this link https://peppermessenger.com/notes/saturday/meet-at-the-pier/after-lunch/bring-a-picnic',
  }] });
  return { chat, drafts: new Map(), positions: new Map() };
}

function TranscriptCursor() {
  const [{ chat, drafts, positions }] = useState(fixture);
  useEffect(() => {
    const link = document.querySelector('.chat-text a')!;
    const plain = link.previousSibling!;
    const url = link.firstChild!;
    function hover(node: Node, index: number, expected: string) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const rect = range.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const target = document.elementFromPoint(x, y)!;
      target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
      const cursor = getComputedStyle(target).cursor;
      if (cursor !== expected) throw Error('Expected ' + expected + ' over ' + range + ', got ' + cursor);
    }
    hover(plain, 1, 'default');
    hover(url, 1, 'pointer');
    hover(url, url.textContent!.length - 2, 'pointer');
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(plain, 5, url, 8);
    hover(plain, 1, 'default');
    hover(plain, 8, 'text');
    hover(url, 1, 'text');
    hover(url, 12, 'pointer');
    selection.removeAllRanges();
    hover(plain, 8, 'default');
  }, []);
  return <ChatContext.Provider value={chat}>
    <Conversation focused covered={false} peer={peer} drafts={drafts} positions={positions}
      find={() => {}} handled={() => {}} inlineSearch={false}/>
  </ChatContext.Provider>;
}

export const cases = { 'cursor-375': TranscriptCursor, 'cursor-wide': TranscriptCursor };
