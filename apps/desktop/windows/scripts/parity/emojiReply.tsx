import { useEffect, useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import { emojiReplyLayout } from '../../../../mobile/largeEmoji';
import type { Message } from '../../../../mobile/model';
import { Conversation } from '../../src/Conversation';
import { makeChat } from './fixtures';

const peer = { id: 'river', name: 'River Park' };
function fixture() {
  const now = Date.now();
  const original: Message = { id: '1', sender: peer.id, recipient: 'me', status: 'received',
    body: 'I packed a picnic for Saturday. Guess what’s for dessert?', createdAt: now - 5000 };
  const answer: Message = { id: '2', sender: 'me', recipient: peer.id, status: 'read',
    body: 'Lemon tart?', createdAt: now - 4000 };
  const messages: Message[] = [original, answer,
    { ...original, id: '3', body: '🤭', replyTo: answer, createdAt: now - 3000 },
    { ...answer, id: '4', body: '🥹', replyTo: original, createdAt: now - 2000 },
    { ...answer, id: '5', body: 'I knew it!', replyTo: original, createdAt: now - 1000 },
  ];
  return { chat: makeChat({ messages }), drafts: new Map(), positions: new Map() };
}

function EmojiReplies() {
  const [{ chat, drafts, positions }] = useState(fixture);
  useEffect(() => {
    const rows = document.querySelectorAll('.chat-emoji-reply');
    if (rows.length !== 2 || document.querySelectorAll('button.chat-ref').length !== 3) {
      throw Error('Missing emoji or plain text reply');
    }
    for (const row of rows) {
      const quote = row.querySelector('.chat-ref')!.getBoundingClientRect();
      const glyph = row.querySelector('.chat-large-emoji')!.getBoundingClientRect();
      const mine = row.closest('[data-mine="true"]');
      const { side, width, gap } = emojiReplyLayout(row.closest('.chat-group')!.clientWidth, glyph.width);
      const space = side ? (mine ? glyph.left - quote.right : quote.left - glyph.right) : glyph.top - quote.bottom;
      if (Math.abs(space - gap) > 1 || !glyph.height || Math.abs(quote.width - width) > 1) {
        throw Error('Misplaced emoji reply');
      }
    }
  }, []);
  return <ChatContext.Provider value={chat}>
    <Conversation focused covered={false} peer={peer} drafts={drafts} positions={positions}
      find={() => {}} handled={() => {}} inlineSearch={false}/>
  </ChatContext.Provider>;
}

export const cases = {
  'emoji-reply-375': EmojiReplies,
  'emoji-reply-dark': EmojiReplies,
  'emoji-reply-stacked': () => <div style={{ width: 280, display: 'flex', height: '100%' }}><EmojiReplies/></div>,
};
