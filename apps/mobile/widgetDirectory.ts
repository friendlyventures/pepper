import type { ChatsProps, Device, Person } from './model';

type Book = Pick<ChatsProps, 'account' | 'contacts' | 'pinned' | 'connection'>;
type Hash = (input: string) => Promise<string>;

export function widgetTarget(url: string) {
  return /^pepper:\/\/widget\/(compose|saved|chats|contacts|[a-f0-9]{64})$/.exec(url)?.[1];
}

function visiblePins(book: Book) {
  const byId = new Map(book.contacts.map(person => [person.id, person]));
  const result: Person[] = [];
  for (const id of book.pinned ?? []) {
    const person = byId.get(id);
    if (!person || person.deleted || person.bot?.blocked || person.bot?.status === 'removed') continue;
    result.push(person);
    byId.delete(id);
    if (result.length === 4) break;
  }
  return result;
}

// Links are opaque and tied to this pairing. A slot number could open
// somebody else's chat after a reorder or a stale system snapshot.
function pinKey(device: Device, person: Person, hash: Hash) {
  return hash(JSON.stringify(['pepper-widget-v1', device.token, device.account.id, person.id]));
}

export async function widgetDestination(target: string, device: Device, book: Book, hash: Hash) {
  if (device.account.id !== book.account.id || book.connection === 'revoked' || book.connection === 'demo') return;
  if (target === 'chats' || target === 'contacts' || target === 'compose') return target;
  if (target === 'saved') {
    return book.contacts.some(p => p.saved && !p.deleted && p.id === book.account.id)
      ? { peer: book.account.id } : undefined;
  }
  const visible = visiblePins(book);
  const keys = await Promise.all(visible.map(person => pinKey(device, person, hash)));
  const person = visible[keys.indexOf(target)];
  if (person) return { peer: person.id };
}

// A pin can disappear while the local digest is being computed.
export function stillVisible(target: string, peer: string, book: Book) {
  if (target === 'saved') return book.contacts.some(p => p.id === peer && p.saved && !p.deleted);
  return visiblePins(book).some(person => person.id === peer);
}

// Only the small subset that can be shown crosses the native bridge.
// Native code downsamples photos before writing the protected snapshot.
function portrait(person: Person) {
  const words = person.name.trim().split(/\s+/);
  const name = person.saved ? 'Saved' : person.group ? person.name.trim() : words[0];
  const initials = words.slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const color = parseInt(person.id.slice(0, 2), 16) % 4 || 0;
  const photo = person.photo && person.photo.length <= 1024 * 1024 ? person.photo : undefined;
  return { name, initials, color, photo };
}

export function widgetDirectory(hash: Hash, update: (json: string) => Promise<void>) {
  let sent: { device: Device; people: Person[] } | undefined;
  let writes = Promise.resolve();
  const closed = new WeakSet<Device>();
  return {
    sync(device: Device, book: Book) {
      if (closed.has(device) || device.account.id !== book.account.id || book.connection === 'demo' ||
          book.connection === 'revoked') return;
      const people = visiblePins(book);
      const previous = sent?.people;
      if (sent?.device === device && previous?.length === people.length && people.every((p, i) =>
        previous[i].id === p.id && previous[i].name === p.name && previous[i].photo === p.photo)) return;
      const next = { device, people };
      sent = next;
      writes = writes.then(async () => {
        if (sent !== next) return;
        const pins = await Promise.all(people.map(async person =>
          ({ ...portrait(person), key: await pinKey(device, person, hash) })));
        if (sent === next) await update(JSON.stringify({ pins }));
      }).catch(() => { if (sent === next) sent = undefined; });
      return writes;
    },
    clear(device?: Device) {
      if (device) closed.add(device);
      sent = undefined;
      // Wait for any native write already in flight. Account teardown must
      // see a failed removal and offer its normal retry.
      const clearing = writes.then(() => update(''));
      writes = clearing.catch(() => {});
      return clearing;
    },
  };
}
