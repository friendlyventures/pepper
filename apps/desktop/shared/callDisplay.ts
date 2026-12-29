import type { CallRecord, LiveCall } from '../../mobile/calling';

export const callStripHeight = 52;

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
    case 'incoming': return call.kind === 'video' ? 'Incoming video call' : 'Incoming voice call';
    case 'active': {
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
  return outcome + (row.kind === 'voice' ? ' voice call' : ' video call') + duration;
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
export function callDate(ms: number) {
  return new Date(ms).toDateString() === new Date().toDateString() ? time.format(ms) : date.format(ms);
}
