import type { Message } from '../../../mobile/model';

export const initialUnread = { jo: 1, milo: 1 };
export const account = { id: 'me', name: 'Demo' };
export const contacts = [
  { id: 'river', name: 'River Park' },
  { id: 'jo', name: 'Jo Bennett' },
  { id: 'milo', name: 'Milo Rivera' },
  { id: 'sasha', name: 'Sasha Bell' },
  { id: 'dani', name: 'Dani Kim' },
];

export function history(now = Date.now()): Message[] {
  const rows: [string, number, string, boolean?][] = [
    ['dani', 1460, 'The posters came out beautifully!'],
    ['sasha', 270, 'I’ll bring the film camera.', true],
    ['milo', 132, 'Found a great spot by the water.'],
    ['jo', 52, 'Are we still meeting at the pier?'],
    ['river', 17, 'Have you seen the forecast for Saturday?'],
    ['river', 16, 'Clear skies for once ☀️'],
    ['river', 12, 'Perfect! Let’s take the ferry out to the island.', true],
    ['river', 10, 'There’s a morning sailing at 9:20.'],
    ['river', 8, 'That works for me. I can pack a picnic.', true],
    ['river', 8, 'Do you still have the blue blanket?', true],
    ['river', 2, 'Yep, I’ll bring it. See you at the pier!'],
  ];
  return rows.map(([peer, minutes, body, mine], idx) => ({
    id: 'sample-' + idx, sender: mine ? account.id : peer, recipient: mine ? peer : account.id,
    createdAt: now - minutes * 60000, body, status: mine ? 'read' : 'received',
    reactions: idx === 7 ? { mine: '👍' } : undefined,
  }));
}
