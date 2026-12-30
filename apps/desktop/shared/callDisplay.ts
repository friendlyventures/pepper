import { callDuration as elapsed } from '../../mobile/callTimeline.ts';
export { callEventLabel as recordLabel } from '../../mobile/callTimeline.ts';
import { participantStatus, videoSetup, waitingForPicture, type CallActions, type LiveCall } from '../../mobile/calling.ts';
import { groupAuthor } from '../../mobile/groups.ts';
import type { Person } from '../../mobile/model';

export const callStripHeight = 52;

// Mute and End stay under the pointer as media controls appear and disappear.
// A 320pt window has 304pt available after the panel's 8pt side insets.
export const connectedCallBar = {
  width: '100%', maxWidth: 320, alignSelf: 'center', justifyContent: 'space-between',
} as const;

export function groupCallRoster(peer: Person | undefined, local: string, room?: LiveCall['room'],
  phase: LiveCall['phase'] = 'active') {
  if (!peer?.group) return [];
  const members = peer.group.members.filter(p => !p.deleted);
  if (members.length !== 3 || !members.some(p => p.id === local) ||
      new Set(members.map(p => p.id)).size !== 3 || members.some(p => p.bot)) return [];
  return members.map(person => {
    const name = person.id === local ? 'You' : groupAuthor(peer, person.id).name;
    const status = room ? participantStatus(room, person.id, phase) : '';
    return { person, name, status };
  });
}

// A connected microphone does not imply that a video path is ready.
// Always leave a way to cancel a pending picker or stop an existing source.
export function callVisual(call: LiveCall, calls: CallActions, hasRenderer: boolean) {
  const view = call.phase !== 'failed' && !call.room && calls.current?.id === call.id ? call.visual : undefined;
  const ready = hasRenderer && call.phase === 'active' && !!view?.ready &&
    (!call.route || call.route === 'direct');
  const canStart = ready && !view.pending && !view.pendingSource && !call.minimized;
  const selected = view?.pendingSource ?? view?.local;
  const cameraOn = view?.local === 'camera';
  const sharing = view?.local === 'screen';
  const cameraPending = selected === 'camera' && !cameraOn;
  const screenPending = selected === 'screen' && !sharing;
  return {
    setup: hasRenderer && calls.current?.id === call.id && videoSetup(call),
    remote: ready && view ? view.remote : 'off',
    preview: ready && cameraOn && !screenPending,
    cameraOn: selected === 'camera' && !!calls.camera,
    sharing: selected === 'screen' && !!calls.screen,
    stopCameraLabel: cameraPending ? 'Cancel camera' : 'Turn off camera',
    stopScreenLabel: screenPending ? 'Cancel sharing' : 'Stop sharing',
    sending: ready && view.cameraFailed && !view.pending ? 'Camera unavailable' : screenPending ? 'Preparing to share…' : cameraPending ? 'Starting camera…' :
      sharing ? 'Sharing your screen' : (ready ? waitingForPicture(view) : undefined) ?? (cameraOn ? 'Camera on' : undefined),
    flip: canStart && cameraOn && !!calls.flipCamera,
    startCamera: canStart && !cameraOn && !!view.camera && !!calls.camera,
    startScreen: canStart && !sharing && !!view?.screen && !!calls.screen && view.remote !== 'screen',
  };
}

export function callStatus(call: LiveCall, now: number, sending?: string) {
  switch (call.phase) {
    case 'failed': return call.failure || 'Call failed';
    case 'calling': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'incoming': return call.room ? 'Incoming group call' : call.kind === 'video' ? 'Incoming video call' : 'Incoming voice call';
    case 'active': {
      if (call.room && call.route && call.route !== 'direct') return 'Reconnecting…';
      const route = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via their node' }[call.route];
      // Stop/Cancel is always visible in the strip. Leave room for the clock.
      const detail = call.minimized && sending ? undefined : sending ?? route;
      return [detail ?? (call.connectedAt === undefined ? 'Connected' : ''), call.connectedAt === undefined ? '' : elapsed(now - call.connectedAt)]
        .filter(Boolean).join(' · ');
    }
  }
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export function callDate(ms: number) {
  return new Date(ms).toDateString() === new Date().toDateString() ? time.format(ms) : date.format(ms);
}

export const callEventHeight = 48;

export function callEventTime(ms: number) {
  const clock = time.format(ms);
  return new Date(ms).toDateString() === new Date().toDateString() ? clock : date.format(ms) + ' · ' + clock;
}
