import { canShareLiveLocation, canShareLocation, encodeLocation, messageLocation, type LocationFix } from './location';
import type { ChatsProps, Message } from './model';

export type ActiveLocation = { peer: string; fix: LocationFix; expiresAt: number };
type Book = Pick<ChatsProps, 'contacts' | 'connection' | 'account' | 'send' | 'editMessage' | 'checkingConnection'>;
type Dependencies = {
  book: () => Book;
  identify: () => string;
  begin: (id: string, deadline: number) => Promise<void>;
  end: (id: string) => Promise<void>;
  initial: (peer: string, body: string, deadline: number) => Message;
  lookup: (draft: Message, id?: string) => Message | undefined;
  cancel: (draft: Message) => void;
  edit: (message: Message, body: string) => Promise<void>;
  display: (share?: ActiveLocation) => void;
  warn: (message: string) => void;
};

type Session = ActiveLocation & {
  id: string;
  account: string;
  activationDeadline: number;
  draft?: Message;
  messageId?: string;
  confirmed?: string;
  attempted?: string;
  stopping?: number;
  busy: boolean;
  nextEdit: number;
};

const cadence = 15_000;
const activationWindow = 45_000;
const stale = 60_000;
const failedStart = 'Couldn’t start live sharing. The initial pin may still arrive as a single location.';
const failedStop = 'Tracking stopped here. Your last location may still appear live until the timer ends.';

function recent(fix: LocationFix) {
  const age = Date.now() - fix.timestamp;
  return Number.isSafeInteger(fix.timestamp) && age >= -5000 && age <= stale &&
    fix.accuracy > 0 && fix.accuracy <= 1_000_000 &&
    Math.abs(fix.latitude) <= 90 && Math.abs(fix.longitude) <= 180;
}

function snapshot({ latitude, longitude, accuracy, timestamp }: LocationFix) {
  return { latitude, longitude, accuracy, timestamp };
}

// A session exists only in memory on the initiating device. Reading a message,
// pairing another device, or restoring an outbox can never restart the sensor.
export function createLocationSession(io: Dependencies) {
  let current: Session | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function allowed(peer: string, live: boolean) {
    const book = io.book();
    const person = book.contacts.find(c => c.id === peer);
    return person && book.connection !== 'revoked' && book.connection !== 'demo' &&
      (live ? book.editMessage && peer !== book.account.id && canShareLiveLocation(person) : canShareLocation(person));
  }

  function finish(s: Session, warning?: string) {
    if (current !== s) return;
    current = undefined;
    clearTimeout(timer);
    if (!s.stopping) {
      void io.end(s.id).catch(() => io.warn('Check your device’s location indicator. Tracking may continue until the timer ends.'));
      io.display();
    }
    if (s.draft && !s.messageId) io.cancel(s.draft);
    if (warning) io.warn(warning);
  }

  function schedule(at: number) {
    clearTimeout(timer);
    timer = setTimeout(advance, Math.max(1, at - Date.now()));
  }

  function stop() {
    const s = current;
    if (!s || s.stopping) return;
    if (!s.attempted && !s.confirmed) return finish(s);
    s.stopping = Date.now();
    // Do not wait on a network operation or dispatch another fix. Only
    // the last accepted point can be used for the final stopped revision.
    void io.end(s.id).catch(() => io.warn('Check your device’s location indicator. Tracking may continue until the timer ends.'));
    io.display();
    s.nextEdit = 0;
    advance();
  }

  function advance() {
    const s = current;
    if (!s) return;
    const now = Date.now();
    if (now >= s.expiresAt || io.book().account.id !== s.account || !allowed(s.peer, true)) return finish(s);
    if (s.stopping && now >= s.stopping + 30_000) return finish(s, failedStop);
    if (!s.stopping && !s.confirmed && now >= s.activationDeadline) return finish(s, failedStart);
    const deadline = Math.min(s.expiresAt, s.stopping ? s.stopping + 30_000 : s.confirmed ? Infinity : s.activationDeadline);
    schedule(deadline);
    if (!s.draft) return;
    const message = io.lookup(s.draft, s.messageId);
    if (!message || message.status === 'failed' || message.status === 'received' ||
        message.sender !== s.account || message.recipient !== s.peer ||
        message.submissionId !== s.draft.submissionId || (s.messageId && message.id !== s.messageId)) {
      return finish(s, !s.messageId ? failedStart : undefined);
    }
    if (message.status === 'queued') return;
    s.messageId = message.id;
    const pin = messageLocation(message);
    if (!pin || pin.stoppedAt) return finish(s);
    // Edits from elsewhere, even to a location in the same chat, revoke
    // this session. A sync may acknowledge a lost response before a retry.
    if (message.body === s.attempted) s.confirmed = message.body;
    if (message.body !== (s.confirmed ?? s.draft.body)) return finish(s);
    if (s.busy) return;
    if (s.nextEdit > now) return schedule(Math.min(deadline, s.nextEdit));
    let body: string;
    if (s.stopping) {
      if (!pin.expiresAt) {
        // A lost activation acknowledgement might still be reconciled.
        if (s.attempted) return;
        return finish(s);
      }
      body = encodeLocation({ ...pin, stoppedAt: Math.max(pin.timestamp, s.stopping) });
    } else {
      if (!recent(s.fix) || (pin.expiresAt && pin.timestamp >= s.fix.timestamp)) return;
      body = encodeLocation({ ...s.fix, expiresAt: s.expiresAt });
      s.attempted = body;
    }
    s.busy = true;
    const stopping = !!s.stopping;
    void io.edit(message, body).then(() => {
      if (current !== s) return;
      if (stopping) return finish(s);
      s.confirmed = body;
      s.nextEdit = s.stopping ? 0 : Date.now() + cadence;
    }, error => {
      if (current !== s) return;
      if ([400, 401, 403, 404, 410, 422].includes(error?.status)) {
        return finish(s, stopping ? failedStop : 'Live sharing stopped. Your node couldn’t update this location.');
      }
      // Sync reconciles a conflict or lost response. No queue of old fixes.
      s.nextEdit = Date.now() + (s.stopping ? 3000 : cadence);
    }).finally(() => {
      s.busy = false;
      if (current === s) advance();
    });
  }

  return {
    advance, stop,
    dispose() {
      if (current) finish(current);
    },
    sendLocation(peer: string, fix: LocationFix) {
      if (!allowed(peer, false)) throw new Error('Location sharing is unavailable here.');
      io.book().send(peer, encodeLocation(snapshot(fix)));
    },
    async start(peer: string, fix: LocationFix, minutes: 15 | 60 | 480) {
      if (current) throw new Error('Finish your current live location first.');
      const { connection, account, checkingConnection } = io.book();
      if (!allowed(peer, true) || connection !== 'online' || checkingConnection) {
        throw new Error('Connect to your node to share live location.');
      }
      if (![15, 60, 480].includes(minutes) || !recent(fix)) throw new Error('Refresh your current location and try again.');
      const expiresAt = Math.min(Date.now(), fix.timestamp) + minutes * 60_000;
      const body = encodeLocation(snapshot(fix));
      const s: Session = {
        account: account.id, id: io.identify(), peer, expiresAt, fix: snapshot(fix),
        activationDeadline: Date.now() + activationWindow, nextEdit: 0, busy: false,
      };
      current = s;
      schedule(s.activationDeadline);
      try {
        await io.begin(s.id, expiresAt);
        if (current !== s) {
          await io.end(s.id);
          return;
        }
        if (Date.now() >= s.activationDeadline || !allowed(peer, true) || io.book().connection !== 'online' ||
            io.book().account.id !== s.account) throw new Error('Reconnect to start live sharing.');
        s.draft = io.initial(peer, body, s.activationDeadline);
        if (!s.draft.submissionId) throw new Error(failedStart);
        io.display({ peer, expiresAt, fix: s.fix });
        advance();
      } catch (error) {
        finish(s);
        throw error;
      }
    },
    onFix(id: string, fix: LocationFix) {
      const s = current;
      if (!s || s.id !== id || s.stopping || !recent(fix) || fix.timestamp <= s.fix.timestamp ||
          fix.timestamp >= s.expiresAt) return;
      s.fix = snapshot(fix);
      advance();
    },
    onStop(id: string) {
      if (current?.id === id) stop();
    },
  };
}
