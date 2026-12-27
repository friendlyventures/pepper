import { groupAuthor } from '../../mobile/groups';
import type { Message, Person } from '../../mobile/model';
import { sharedKinds, sharedLabel, type SharedCounts, type SharedKind } from '../../mobile/sharedMedia';

export function profilePage(peer: Person, kind?: SharedKind) {
  const members = peer.group?.members.length;
  return {
    groupOverview: !!peer.group && !kind,
    title: kind ? sharedLabel(kind) : peer.name,
    titleLines: kind ? 1 : 2,
    subtitle: kind ? peer.name : members === undefined ? undefined : members === 1 ? '1 member' : members + ' members',
    back: kind ? 'Back to profile' : 'Back to chat',
    portrait: !kind && !peer.group && !peer.saved && !peer.deleted ? peer.photo : undefined,
    bio: !kind && !peer.group && !peer.saved && !peer.deleted && !peer.bot ? peer.bio : undefined,
    grid: kind === 'photos' || kind === 'videos' || kind === 'gifs',
    empty: kind ? 'No ' + sharedLabel(kind).toLowerCase() + ' yet.' :
      peer.saved ? 'Media, files and links you save will appear here.' : 'No shared media or links yet.',
  };
}

export function profileCategories(counts: SharedCounts) {
  return sharedKinds.filter(kind => counts[kind]).map(kind => ({ kind, label: sharedLabel(kind, counts[kind]) }));
}

export const posted = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function fileAuthor(peer: Person, account: string, message: Message) {
  if (peer.group) return message.sender === account ? 'You' : groupAuthor(peer, message.sender).name;
}

export const mentionCard = {
  radius: 22, avatar: 88,
  frame: { width: 244, maxWidth: '100%', alignItems: 'center', gap: 5, padding: 24 },
  name: { marginTop: 8, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  close: { position: 'absolute', top: 8, right: 8, width: 30, height: 30, borderRadius: 15 },
} as const;

export const profilePreviewActions = [
  { id: 'profile', label: 'Open Profile' },
  { id: 'search', label: 'Search' },
] as const;

// Fit both actions below the photo, even in a short desktop window.
export function profilePreviewLayout(width: number, height: number) {
  const gap = 8, rowHeight = 34;
  const available = Math.max(0, width - 32);
  const size = Math.max(0, Math.floor(Math.min(286, available, height - 48 - gap - rowHeight * profilePreviewActions.length)));
  return { size, radius: Math.round(size * 0.09), menuWidth: Math.min(available, 208), gap, rowHeight };
}
