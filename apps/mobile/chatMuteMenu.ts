import type { ChatsProps, Person } from './model';

const hour = 60 * 60 * 1000;
const periods = [['1 hour', hour], ['8 hours', 8 * hour], ['1 day', 24 * hour], ['1 week', 7 * 24 * hour]] as const;
// A week from now has the same weekday. Show the actual end date.
const expires = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function chatMuteMenu({ mutedUntil, setMutedUntil }: Pick<ChatsProps, 'mutedUntil' | 'setMutedUntil'>, peer: Person) {
  if (!setMutedUntil || !peer.id || peer.saved || peer.deleted ||
      peer.bot && (!peer.bot.assigned || peer.bot.blocked || peer.bot.status === 'removed')) return;

  const until = mutedUntil?.[peer.id] ?? 0;
  const muted = until === -1 || until > Date.now();
  const status = !muted ? 'On' : until === -1 ? 'Muted forever' : 'Muted until ' + expires.format(until);

  // Start a timed mute at selection, even if the menu has been open for a while.
  const choices = muted ? [{ label: 'Unmute', run: () => setMutedUntil(peer.id, 0) }] : [
    ...periods.map(([name, duration]) => ({
      label: 'Mute for ' + name, run: () => setMutedUntil(peer.id, Date.now() + duration),
    })),
    { label: 'Mute forever', run: () => setMutedUntil(peer.id, -1) },
  ];
  return { muted, status, choices };
}

export type ChatMuteMenu = NonNullable<ReturnType<typeof chatMuteMenu>>;
