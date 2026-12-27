import { albumRows } from './albums';
import { canForward } from './forwarding';
import { inConversation } from './mediaGallery';
import { deletionMode, type ChatsProps, type DeleteScope, type Message, type Person } from './model';

type Choice = { label: string; scope: DeleteScope };
const mine: Choice = { label: 'Delete for Me', scope: 'me' };
const everyone: Choice = { label: 'Delete for Everyone', scope: 'everyone' };

function choices(peer: Person, local: string, selected: readonly Message[]): Choice[] {
  if (!selected.length) return [];
  if (peer.saved || peer.id === local) return [{ label: 'Delete from Saved Messages', scope: 'me' }];
  if (!peer.group) return [mine, everyone];
  // A single confirmation always has one scope, including across authors.
  return [selected.every(m => deletionMode(peer, m.sender, local) === 'everyone') ? everyone : mine];
}

// A selection belongs to one account and conversation. IDs alone can collide
// between two senders in that conversation. Never use the album's cover ID.
const key = (m: Message) => m.sender + ':' + m.id;
const empty: readonly Message[] = [];

function ordered(messages: Message[], sequence: WeakMap<Message, number>) {
  // createdAt orders committed rows. The mailbox sequence breaks ties for
  // same-millisecond sends. A carousel always follows its explicit slot order.
  messages.sort((a, b) => a.createdAt - b.createdAt || sequence.get(a)! - sequence.get(b)!);
  return albumRows(messages).flatMap(row => row.album ?? [row]);
}

// A live mailbox only exposes summaries in chat.messages. Resolve the exact
// committed rows, including offscreen selections, in transcript order. Read
// adjacent picks together instead of loading the entire conversation.
export function resolveSelection(chat: ChatsProps, peer: string, items: readonly Message[],
  sequence = new WeakMap<Message, number>()): readonly Message[] {
  if (!items.length) return empty;
  const wanted = new Map(items.map(m => [key(m), m]));
  const found: Message[] = [];
  function take(m: Message, position: number) {
    const old = wanted.get(key(m));
    if (!old || !canForward(old) || !canForward(m) || !inConversation(m, peer, chat.account.id) ||
      old.recipient !== m.recipient || old.editedAt !== m.editedAt || old.body !== m.body) return;
    wanted.delete(key(m));
    sequence.set(old, position);
    sequence.set(m, position);
    found.push(m);
  }
  if (chat.history) {
    for (const item of wanted.values()) {
      const anchor = chat.history.locate(peer, item);
      if (!anchor) continue;
      const { messages, positions } = chat.history.messageWindow(peer,
        { anchor, before: 0, after: Math.min(50, wanted.size) });
      messages.forEach((m, i) => take(m, positions[i].sequence));
    }
  } else {
    chat.messages.forEach(take);
  }
  const result = ordered(found, sequence);
  // The forwarder keys retry IDs by array identity. A receipt or reaction
  // refresh must not restart a partially completed forward.
  return result.length === items.length && result.every((m, i) => !('album' in items[i]) && key(m) === key(items[i]))
    ? items : result;
}

export function createMessageSelection(local: string | undefined, target: string) {
  const listeners = new Set<() => void>();
  const sequence = new WeakMap<Message, number>();
  let chat: ChatsProps | undefined;
  let peer: Person | undefined;
  let selected: readonly Message[] | undefined;
  let busy = false;
  let error: string | undefined;

  function allowed(m: Message) {
    return !!local && canForward(m) && inConversation(m, target, local);
  }

  function snapshot() {
    const messages = selected ?? empty;
    const keys = new Set(messages.map(key));
    const canDelete = !!chat?.deleteMessage && !!messages.length && !busy;
    return {
      active: !!selected, busy, error, messages,
      canForward: !!chat?.forward && !!messages.length && !busy,
      canDelete,
      deleteChoices: canDelete && peer && local ? choices(peer, local, messages) : [],
      has: (m: Message) => allowed(m) && keys.has(key(m)),
      start: (m: Message) => change([m], true),
      startAlbum: (album: readonly Message[]) => change(album, true),
      toggle: (m: Message) => change([m], false),
      toggleAlbum: (album: readonly Message[]) => change(album, false),
      cancel: () => { if (selected && !busy) publish(undefined); },
      // A native confirmation can outlive the original selection.
      remove: (scope: DeleteScope) => remove(messages, scope),
    };
  }
  let current = snapshot();

  function publish(next: readonly Message[] | undefined, problem?: string) {
    selected = next;
    error = problem;
    current = snapshot();
    listeners.forEach(notify => notify());
  }

  function change(rows: readonly Message[], start: boolean) {
    if (!chat || busy || (!selected && !start)) return;
    const items = rows.filter(allowed);
    if (!items.length) return;
    const picks = new Map((start ? [] : selected ?? []).map(m => [key(m), m]));
    // Removing a check costs no SQLite reads. Only fetch new candidates on
    // insertion. A fresh mailbox snapshot separately revalidates the set.
    const additions = items.filter(m => !picks.has(key(m)));
    if (!additions.length) {
      for (const m of items) picks.delete(key(m));
    } else {
      for (const m of resolveSelection(chat, target, additions, sequence)) picks.set(key(m), m);
    }
    const next = ordered([...picks.values()], sequence);
    if (!start || next.length) publish(next);
  }

  async function remove(messages: readonly Message[], scope: DeleteScope) {
    if (busy || !chat || !local || selected !== messages ||
        !current.deleteChoices.some(choice => choice.scope === scope)) return;
    busy = true;
    publish(messages);
    let done = 0;
    let changed: readonly Message[] | undefined;
    try {
      const fresh = resolveSelection(chat, target, messages, sequence);
      if (fresh !== messages) {
        changed = fresh;
        return;
      }
      for (const m of messages) {
        if (!chat?.deleteMessage || !peer || !selected) return;
        // Stop if the contact or its permissions changed during an earlier
        // request. Never turn a local deletion into a deletion for everyone.
        if ((scope === 'everyone' && deletionMode(peer, m.sender, local) === 'me') ||
          (done && !resolveSelection(chat, target, [m]).length)) {
          changed = resolveSelection(chat, target, messages.slice(done), sequence);
          break;
        }
        await chat.deleteMessage(m, scope);
        done++;
      }
    } catch {
      // Only acknowledged deletions leave the retry set.
    } finally {
      busy = false;
      if (!selected || !chat || done === messages.length) publish(undefined);
      else if (changed) publish(changed, 'The selection changed. Review it before deleting.');
      else publish(messages.slice(done), 'Couldn’t delete all selected messages. Try again.');
    }
  }

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    getSnapshot: () => current,
    update(next: ChatsProps | undefined, person: Person) {
      const previous = chat;
      const prior = peer;
      chat = next?.account.id === local && person.id === target && !person.deleted &&
        next?.connection !== 'revoked' ? next : undefined;
      peer = person;
      if (!selected) return;
      if (!chat) return publish(undefined);
      if (busy) return;
      if (previous?.history !== chat.history || previous?.messages !== chat.messages) {
        const fresh = resolveSelection(chat, target, selected, sequence);
        if (fresh !== selected) return publish(fresh, 'Some selected messages changed or were removed.');
      }
      if (!!previous?.forward !== !!chat.forward || !!previous?.deleteMessage !== !!chat.deleteMessage ||
        prior?.group?.creator !== person.group?.creator || prior?.saved !== person.saved) publish(selected, error);
    },
    detach() { chat = undefined; },
  };
}
