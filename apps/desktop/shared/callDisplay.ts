import type { CallActions, CallRecord, LiveCall } from '../../mobile/calling';
import { groupAuthor, isGroupId } from '../../mobile/groups.ts';
import type { Person } from '../../mobile/model';

export const callStripHeight = 52;

export function privacyAction(privacy: NonNullable<CallActions['privacy']>) {
  if (!privacy.incoming) return 'Call';
  return isGroupId(privacy.peer) ? 'Join' : 'Answer';
}

export function groupCallRoster(peer: Person | undefined, local: string, room?: LiveCall['room']) {
  if (!peer?.group) return [];
  const members = peer.group.members.filter(p => !p.deleted);
  if (members.length !== 3 || !members.some(p => p.id === local) ||
      new Set(members.map(p => p.id)).size !== 3 || members.some(p => p.bot)) return [];
  return members.map(person => {
    const name = person.id === local ? 'You' : groupAuthor(peer, person.id).name;
    const status = !room ? '' : room.starter === person.id ? 'Started call'
      : room.members.includes(person.id) ? 'In call' : room.joining.includes(person.id) ? 'Joining…' : 'Invited';
    return { person, name, status };
  });
}

// A connected microphone does not imply that a video path is ready.
// Always leave a way to cancel a pending picker or stop an existing source.
export function callVisual(call: LiveCall, calls: CallActions, hasRenderer: boolean) {
  const view = !call.room && calls.current?.id === call.id ? call.visual : undefined;
  const ready = hasRenderer && !calls.privacy && call.phase === 'active' && !!view?.ready &&
    (!call.route || call.route === 'direct');
  const idle = ready && !view.pending && !view.pendingSource && view.local === 'off' && !call.minimized;
  const cameraOn = view?.local === 'camera';
  const sharing = view?.local === 'screen';
  const cameraPending = !!view?.pending && view.pendingSource === 'camera';
  const screenPending = !!view?.pending && view.pendingSource === 'screen';
  return {
    remote: ready && view ? view.remote : 'off',
    preview: ready && cameraOn,
    cameraOn: (cameraOn || cameraPending) && !!calls.camera,
    sharing: (sharing || screenPending) && !!calls.screen,
    stopCameraLabel: cameraPending && !cameraOn ? 'Cancel camera' : 'Turn off camera',
    stopScreenLabel: screenPending && !sharing ? 'Cancel sharing' : 'Stop sharing',
    sending: sharing ? 'Sharing your screen' : cameraOn ? 'Camera on' :
      screenPending ? 'Preparing to share…' : cameraPending ? 'Starting camera…' : undefined,
    flip: ready && cameraOn && !view.pending && !call.minimized && !!calls.flipCamera,
    startCamera: idle && !!view?.camera && !!calls.camera,
    startScreen: idle && !!view?.screen && !!calls.screen && view.remote !== 'screen',
  };
}

function elapsed(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' + pad(Math.floor(seconds / 60) % 60) : Math.floor(seconds / 60)) +
    ':' + pad(seconds % 60);
}

export function callStatus(call: LiveCall, now: number) {
  switch (call.phase) {
    case 'calling': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'incoming': return call.room ? 'Incoming group call' : call.kind === 'video' ? 'Incoming video call' : 'Incoming voice call';
    case 'active': {
      if (call.room && call.route && call.route !== 'direct') return 'Reconnecting…';
      const route = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via their node' }[call.route];
      return [route ?? 'Connected', call.connectedAt === undefined ? '' : elapsed(now - call.connectedAt)]
        .filter(Boolean).join(' · ');
    }
  }
}

export function recordLabel(row: CallRecord) {
  const direction = row.incoming ? 'Incoming' : 'Outgoing';
  const outcome = { missed: 'Missed', declined: 'Declined', failed: 'Failed', cancelled: 'Cancelled', completed: direction }[row.outcome];
  const duration = row.outcome === 'completed' && row.durationMs > 0 ? ' · ' + elapsed(row.durationMs) : '';
  return outcome + (isGroupId(row.peer) ? ' group call' : row.kind === 'voice' ? ' voice call' : ' video call') + duration;
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export function callDate(ms: number) {
  return new Date(ms).toDateString() === new Date().toDateString() ? time.format(ms) : date.format(ms);
}
