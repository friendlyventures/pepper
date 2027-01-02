import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, before, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';
import { typingHeads } from '../typingHeads.ts';
import { clip } from './motionPhotoFixture.mjs';
import { videoReplayKey, registerVideoEviction, videoVictims } from '../videoReplay.ts';
import { contactOnline, contactTyping, deletionMode, editBody, GroupAttachmentError, GroupCreationError } from '../model.ts';
import { botDelivery, botSendError, canAddBot, canReactToMessage, groupAppSetup, groupBotPhotos, groupBotPosting } from '../bots.ts';
import { chatActivityAt, chatRecents, draftGroupAvatar, groupAvatarInitials, groupAvatarTiles, inboxActivityAt, listChats, reactionPills } from '../groups.ts';
import { galleryItems, galleryKey, galleryWindow } from '../mediaGallery.ts';
import { readWindow } from '../readWindow.ts';
import { readPendingMessages, withPushPreviews } from '../pushInbox.ts';

// Exercise the production mailbox SQL against a real SQLite database.
const db = new DatabaseSync(':memory:');
let databaseForOpen = db;
export function openDatabaseSync() {
  const db = databaseForOpen;
  return {
    execSync: sql => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
    withTransactionSync(fn) {
      db.exec('BEGIN');
      try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}
export const setItemAsync = async () => {};
let restoredToken;
export const getItemAsync = async () => restoredToken ?? null;
export const deleteItemAsync = async () => {};

// Mount one sync loop with real SQLite and the production device requests.
let largeFiles, api, mail, prepareAttachments, useMailbox, useConversationHistory, inboxReceipt, receiptFor, unmount, respond, selection, capabilities, sendNotificationReply;
const published = [];
let albums, shareTargets, shareScope, routeShare, finishShare, demoSharedMedia, exportSelection, createMessageSelection;
let pinnedPreview, splitPinned;
let nativeTransfer, activeChat, useUpload, useDownload, setDebugMode, foregroundLease, useDesktopPresence;
let indicator, attachCameraQuality, cameraQualitySettings;
export const createContext = () => ({}), useContext = () => activeChat;
export const useSyncExternalStore = (_, snapshot) => snapshot();
let observeSync, useArrivalDivider, renderBotInvite;
export const useCallback = fn => fn, useRef = current => ({ current });
export const useMemo = fn => fn(), useLayoutEffect = fn => fn();
export function useState(initial) {
  if (selection) return [selection.value, next => { selection.value = next; }];
  if (capabilities && initial === false) return [true, () => {}];
  let current = typeof initial === 'function' ? initial() : initial;
  return [current, value => {
    if (initial === mail.snapshot && typeof value !== 'function') published.push(value.messages.at(-1)?.id);
    if (observeSync) {
      const previous = current;
      current = typeof value === 'function' ? value(current) : value;
      observeSync(current, previous);
    }
  }];
}
export const useEffect = mount => { unmount = mount(); };
export const Platform = { OS: 'ios' }, Alert = { alert: assert.fail };
export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
let connected;
export function subscribeReconnect(callback) {
  connected = callback;
  return () => { connected = undefined; };
}
let voiceEngine;
export const requireOptionalNativeModule = name => name === 'PepperIroh' ? voiceEngine : null;
export const requireNativeModule = () => ({
  request: async (_, frame) => JSON.stringify(await respond(JSON.parse(frame))),
  ...nativeTransfer,
});
function installMocks() {
  return registerHooks({
    resolve(name, context, next) {
      if (name === 'expo-crypto') return next('node:crypto', context);
      if (['expo', 'expo-sqlite', 'expo-secure-store', 'react', 'react-native', './subscribeReconnect'].includes(name)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      if ((name.startsWith('./') || name.startsWith('../')) && !extname(name)) return next(name + '.ts', context);
      return next(name, context);
    },
    load(url, context, next) {
      // Node's TypeScript stripping cannot handle constructor parameter properties.
      if (!url.endsWith('/nodeApi.ts') && !url.endsWith('/passkeys.ts')) return next(url, context);
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
      });
      return { shortCircuit: true, format: 'module', source: outputText };
    },
  });
}
before(async () => {
  const hooks = installMocks();
  try {
    mail = await import('../mailbox.ts');
    ({ attachCameraQuality } = await import('../cameraQuality.ts'));
    ({ cameraQualitySettings } = await import('../mediaQualitySettings.ts'));
    ({ pinnedPreview, splitPinned } = await import('../pins.ts'));
    largeFiles = await import('../largeFiles.ts');
    api = await import('../nodeApi.ts');
    albums = await import('../albums.ts');
    ({ exportSelection } = await import('../selectionExport.ts'));
    ({ createMessageSelection } = await import('../messageSelection.ts'));
    ({ demoSharedMedia } = await import('../sharedMedia.ts'));
    ({ shareTargets, shareScope, routeShare, finishShare } = await import('../shares.ts'));
    ({ sendNotificationReply } = await import('../notificationReply.ts'));
    ({ prepareAttachments } = await import('../draftMedia.ts'));
    ({ inboxReceipt, receiptFor } = await import('../receipt.ts'));
    ({ useMailbox, foregroundLease } = await import('../useMailbox.ts'));
    ({ useBotInvite: renderBotInvite } = await import('../useBotInvite.ts'));
    ({ useDesktopPresence } = await import('../desktopPresence.ts'));
    ({ useUpload, useDownload } = await import('../useUpload.ts'));
    ({ setDebugMode } = await import('../debugMode.ts'));
    indicator = await import('../nodeIndicator.ts');
    ({ useConversationHistory } = await import('../useConversationHistory.ts'));
    ({ useArrivalDivider } = await import('../useArrivalDivider.ts'));
  } finally { hooks.deregister(); }
});

const account = { id: 'me', name: 'Me' };
const device = { account, url: 'iroh://' + 'a'.repeat(64), token: 'test' };
const peer = { id: 'peer', name: 'Peer' };
const received = { sender: peer.id, id: '1', recipient: account.id, body: 'Hey', createdAt: 1, status: 'received' };
const page = { account, contacts: [peer], canReact: true, canReply: true, cursor: 1, messages: [received] };

const thread = () => mail.messageWindow(peer.id, { before: 50, after: 0 }).messages;

beforeEach(async () => {
  await mail.remember(device);
  mail.applyPage(device, page);
});
afterEach(() => {
  restoredToken = undefined;
  activeChat = nativeTransfer = undefined;
  observeSync = undefined;
  selection = undefined;
  capabilities = false;
  unmount?.();
  unmount = undefined;
  published.length = 0;
  return mail.forget();
});

test('camera quality applies locally on launch and only saves accepted changes', async t => {
  t.after(() => mail.writeCameraQuality('auto'));
  let control;
  const modes = [];
  const engine = {
    async voiceCameraQuality(mode) { modes.push(mode); return mode !== 'hd'; },
    voiceCamera: assert.fail, voicePermission: assert.fail,
  };
  const publish = value => { control = value; };
  const options = () => cameraQualitySettings({ cameraQuality: control })?.groups[0].choices;
  attachCameraQuality({}, publish);
  assert.equal(options(), undefined);
  const detach = attachCameraQuality(engine, publish);
  await setImmediate();
  assert.equal(options().find(choice => choice.selected).id, 'auto');
  await options().find(choice => choice.id === 'save').choose();
  await options().find(choice => choice.id === 'hd').choose();
  assert.equal(control.failed, true);
  assert.equal(control.value, 'save');
  assert.equal(mail.nextMediaQualityChange(), undefined);
  detach();
  await mail.forget();
  const close = attachCameraQuality(engine, publish);
  await setImmediate();
  assert.deepEqual(modes, ['auto', 'save', 'hd', 'save']);
  await control.change('auto');
  assert.equal(mail.readCameraQuality(), 'auto');
  close();
});

test('conserving mobile data is opt-in and stays with the device across accounts', async t => {
  t.after(() => mail.writeConserveMobileData(false));
  assert.equal(mail.readConserveMobileData(), false);
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(chat.conservePrefetch, false);
  chat.setConserveMobileData(true);
  unmount?.();
  unmount = undefined;
  await mail.forget();
  assert.equal(mail.readConserveMobileData(), true);
  await mail.remember(device);
  const reopened = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(reopened.conservePrefetch, true); // Unknown network until the initial path report.
  reopened.setConserveMobileData(false);
  assert.equal(mail.readConserveMobileData(), false);
});

test('web links default to Pepper and respect a device opt-out before sign-in and after restart', async t => {
  const hooks = installMocks();
  t.after(() => { hooks.deregister(); mail.writeInAppBrowser(true); });
  await mail.forget();
  const before = await import('../browserPreference.ts');
  assert.equal(before.inAppBrowserEnabled(), true);
  before.useBrowserPreference().onValueChange(false);
  assert.equal(before.inAppBrowserEnabled(), false);
  await mail.remember(device);
  await mail.forget();
  const after = await import('../browserPreference.ts?restart');
  assert.equal(after.inAppBrowserEnabled(), false);
  assert.equal(after.useBrowserPreference().value, false);
  after.useBrowserPreference().onValueChange(true);
  assert.equal(after.inAppBrowserEnabled(), true);
  assert.equal(mail.readInAppBrowser(), true);
});

test('the device route indicator is opt-in, independent of transfer debug and only shows a current route', async t => {
  const { useNodeIndicator, setNodeIndicator, nodeIndicatorState: state } = indicator;
  t.after(() => { setDebugMode(false); setNodeIndicator(false); });
  setDebugMode(true);
  assert.equal(useNodeIndicator(), false);
  setNodeIndicator(true);
  setDebugMode(false);
  assert.equal(useNodeIndicator(), true);
  assert.equal(mail.readDebugMode(), false);
  await mail.forget();
  assert.equal(mail.readNodeIndicator(), true);
  setNodeIndicator(false);
  assert.equal(mail.readNodeIndicator(), false);

  assert.equal(state('online', 'direct').kind, 'direct');
  assert.equal(state('online', 'relay').kind, 'relay');
  assert.equal(state('online').kind, 'unknown');
  assert.equal(state('connecting', 'direct').kind, 'unknown');
  assert.equal(state('offline', 'direct').kind, 'offline');
  assert.equal(state('revoked', 'relay').kind, 'offline');
  assert.equal(state('demo', 'direct'), undefined);
});

test('a guest recovers via the verified host even though their mailbox uses a separate endpoint', async () => {
  await mail.forget();
  restoredToken = device.token;
  const guest = { ...device, nodeId: 'b'.repeat(64) };
  await mail.remember(guest);
  assert.deepEqual(await mail.restore(), guest);
  await mail.forget();
  await mail.remember(device);
  assert.equal((await mail.restore()).nodeId, undefined);
});

test('only active sends block automatic restart, including after sync recovers a lost acknowledgement', () => {
  mail.saveComposerDraft(peer.id, { body: 'Sending' });
  assert.equal(mail.hasPendingDraft(), false);
  const sent = mail.enqueue(device, peer.id, 'Sending');
  mail.saveComposerDraft(peer.id, { body: '' });
  assert.equal(mail.hasPendingDraft(), true);
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...sent, id: 'accepted', status: 'sent' }] });
  assert.equal(mail.nextComposerSync(0).changes[0].body, '');
  assert.equal(mail.hasPendingDraft(), false);

  const retry = mail.enqueue(device, peer.id, 'Retry');
  mail.markFailed(retry.id, true);
  assert.equal(mail.hasPendingDraft(), false);
  mail.markFailed(retry.id, false);
  assert.equal(mail.hasPendingDraft(), true);
  mail.accepted(device, { ...retry, id: 'delivered', status: 'delivered' });
  assert.equal(mail.hasPendingDraft(), false);
});

test('only the accepted location submission can go live and expired starts leave the draft and other pins intact', () => {
  const body = '📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000';
  mail.saveComposerDraft(peer.id, { body: 'Keep writing' });
  mail.enqueue(device, peer.id, body, undefined, undefined, undefined, 'expired', Date.now() - 1);
  const pending = mail.enqueue(device, peer.id, body, undefined, undefined, undefined, 'active', Date.now() + 45000);
  const pin = mail.enqueue(device, peer.id, body + '\nLive until: 1798144700000');
  assert.equal(mail.nextDraft().id, pending.id);
  assert.equal(mail.locationSubmission(pending).status, 'queued');
  assert.equal(mail.pendingDraft('expired'), false);
  mail.accepted(device, { ...pending, id: 'accepted', status: 'saved' });
  assert.equal(mail.locationSubmission(pending).id, 'accepted');
  assert.equal(mail.cancelLocationDraft(pending), false);
  assert.equal(mail.nextDraft().id, pin.id);
  assert.equal(mail.nextDraft().body, body);
  assert.equal(mail.snapshot().composerDrafts[peer.id].body, 'Keep writing');
});

test('relaunch drops even an unexpired pending live start and preserves a normal location pin', async () => {
  restoredToken = device.token;
  const body = '📍 Location\ngeo:51.500000,-0.125000;u=12\nTime: 1798143800000';
  mail.enqueue(device, peer.id, body, undefined, undefined, undefined, 'starting', Date.now() + 45000);
  const normal = mail.enqueue(device, peer.id, body);
  assert.equal(mail.nextDraft().id, 'starting');
  await mail.restore();
  assert.equal(mail.nextDraft().id, normal.id);
});

test('chat suggestions count synced sends beyond the latest summary and forget deleted messages', async () => {
  const send = { ...received, sender: account.id, recipient: peer.id, status: 'delivered' };
  const note = { ...send, recipient: account.id, id: 'note', createdAt: 2, status: 'saved' };
  const latest = { ...send, id: 'latest', createdAt: 3 };
  const sync = { ...page, cursor: 2, canSaveMessages: true, messages: [latest, send, note] };
  mail.applyPage(device, sync);
  mail.enqueue(device, peer.id, 'unsent');
  const { recentRecipients } = mail.snapshot().history;
  assert.deepEqual(recentRecipients(account.id), [peer.id, account.id, peer.id]);
  assert.deepEqual(recentRecipients(peer.id), []);
  mail.applyPage(device, { ...sync, cursor: 3, messages: [], deletions: [{ sender: account.id, id: latest.id }] });
  assert.deepEqual(recentRecipients(account.id), [account.id, peer.id]);
  await mail.forget();
  await mail.remember({ ...device, account: peer });
  assert.deepEqual(recentRecipients(account.id), []);
});

test('quick reactions follow the node without a cursor change and stay with the paired account', async () => {
  const defaults = ['❤️', '👍', '😁', '🎉', '🤯', '👎', '💯'];
  const quickReactions = ['🙏🏽', '🫍', '👩‍💻', '🇨🇦', '1️⃣', '❤️', '🎉'];
  const sync = { ...page, messages: [], quickReactions };
  assert.deepEqual(mail.snapshot().quickReactions, defaults);
  assert.equal(mail.applyPage(device, sync), true);
  assert.equal(mail.applyPage(device, sync), false);
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?favorites');
    assert.deepEqual(offline.snapshot().quickReactions, quickReactions);
  } finally { hooks.deregister(); }

  for (const invalid of [undefined, ['🙏'], ['delete', ...defaults.slice(1)], ['❤', ...defaults.slice(0, 6)]]) {
    mail.applyPage(device, { ...sync, quickReactions: invalid });
    assert.deepEqual(mail.snapshot().quickReactions, defaults);
  }
  mail.applyPage(device, sync);
  await mail.forget();
  await mail.remember({ ...device, account: peer });
  assert.throws(() => mail.applyPage(device, sync));
  assert.deepEqual(mail.snapshot().quickReactions, defaults);
});

test('upgrade replaces projected lengths and cached stills without a history replay', async () => {
  const image = { width: 32, height: 24, size: 200, pairedSize: 2000, motionSize: 1000 };
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...received, image }] });
  db.prepare('INSERT INTO message_images VALUES (?,?,?)').run(received.sender, received.id, 'base');
  db.exec('ALTER TABLE device DROP COLUMN canSendMotionPhotos');
  const hooks = installMocks();
  let reopened;
  try { reopened = await import('../mailbox.ts?motion'); } finally { hooks.deregister(); }
  const state = reopened.snapshot();
  assert.equal(state.history.directCursor, 2);
  assert.deepEqual(state.messages[0].image, { width: 32, height: 24, size: 2000, motionSize: 1000 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM message_images').get().n, 0);
});

test('Saved Messages is available only on supported nodes and appears in Chats when pinned or used', async () => {
  const inChats = ({ contacts, messages, pinned }) => listChats(contacts, messages, pinned).some(p => p.saved);
  assert.equal(mail.snapshot().contacts.some(p => p.saved), false);
  assert.throws(() => mail.enqueue(device, account.id, 'note'), /Update/);
  const sync = { ...page, messages: [], canSaveMessages: true };
  assert.equal(mail.applyPage(device, sync), true);
  mail.savePhoto(account.id, { version: 2, photo: 'avatar' });
  mail.saveName(device, 'Renamed');
  const book = mail.snapshot();
  const saved = book.contacts.find(p => p.saved);
  assert.deepEqual(saved, { id: account.id, name: 'Saved Messages', saved: true });
  assert.deepEqual(book.account, { ...account, name: 'Renamed', photo: 'avatar' });
  assert.equal(inChats(book), false);
  assert.equal(deletionMode(saved, account.id, account.id), 'me');
  assert.throws(() => mail.enqueueNotificationReply(device, {
    id: 'notification-12345', peer: account.id, text: 'unexpected',
  }), /unavailable/);
  mail.setPinned(account.id, true);
  assert.equal(inChats(mail.snapshot()), true);
  mail.setPinned(account.id, false);
  assert.equal(inChats(mail.snapshot()), false);
  const note = mail.enqueue(device, account.id, 'https://example.com/private');
  const hooks = installMocks();
  let reopened;
  try { reopened = await import('../mailbox.ts?saved'); } finally { hooks.deregister(); }
  assert.equal(inChats(reopened.snapshot()), true);
  assert.equal(reopened.nextDraft().submissionId, note.id);
  const stored = { ...note, id: 'note', status: 'delivered' };
  reopened.applyPage(device, { ...sync, canLinkPreview: true, cursor: 2, messages: [stored] });
  assert.equal(reopened.nextDraft(), undefined);
  assert.equal(reopened.nextPreviewFetch(), null);
  assert.equal(reopened.nextReceipts().some(r => r.peer === account.id), false);
  assert.equal(reopened.sharedCounts(account.id).links, 1);
  assert.equal(reopened.searchPage('private', 'links', account.id).messages[0].id, stored.id);
  assert.equal(reopened.searchPage('Hey', 'all', account.id).messages.length, 0);
  reopened.applyPage(device, { ...sync, cursor: 3, deletions: [{ sender: account.id, id: stored.id }] });
  assert.equal(inChats(reopened.snapshot()), false);
  assert.equal(reopened.sharedCounts(account.id).links, 0);
  assert.deepEqual(thread(), [received]);
});

test('saved media stays separate from incoming DMs and can be edited, reacted to and replied to', () => {
  const incoming = { ...received, image: { width: 3, height: 4 } };
  const note = { ...incoming, sender: account.id, status: 'delivered', body: 'Private caption' };
  const messages = [incoming, note];
  mail.applyPage(device, { ...page, cursor: 2, canSaveMessages: true, messages });
  assert.deepEqual(mail.gallery(account.id), [note]);
  assert.deepEqual(galleryItems(messages, account.id, account.id), [note]);
  assert.equal(mail.sharedCounts(account.id).photos, 1);
  assert.equal(demoSharedMedia(messages, account.id).counts.photos, 1);
  assert.throws(() => mail.enqueue(device, account.id, 'Oops', received), /unavailable/);
  mail.applyEdit(device, note, 'Edited', { ...note, body: 'Edited', editedAt: 2 });
  mail.queueReaction(device, account.id, note, '❤️');
  const [saved] = mail.messageWindow(account.id, { before: 50, after: 0 }).messages;
  assert.equal(saved.body, 'Edited');
  assert.equal(saved.reactions.mine, '❤️');
  const reply = mail.enqueue(device, account.id, 'Later', note);
  assert.deepEqual(reply.replyTo, { sender: account.id, id: note.id });
  assert.deepEqual(thread(), [incoming]);
});

test('a signup portrait retries after reconnect, then syncs without a new message', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  await mail.forget();
  await mail.remember(device, 'portrait');
  assert.equal(mail.snapshot().account.photo, 'portrait');
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/profile') {
      writes.push(body);
      if (writes.length === 1) throw new Error('offline');
      return { status: 200, body: { ok: true } };
    }
    if (path === '/v1/photo') return { status: 200, body: { version: 1, photo: 'portrait' } };
    return { status: 200, body: { ...page, cursor: 0, messages: [], photos: writes.length > 1 ? { me: 1 } : {} } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(writes, [{ photo: 'portrait', initial: true }]);
  unmount();
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(writes.length, 2);
  assert.equal(mail.missingPortraits({ [account.id]: 1 }).length, 0);
  assert.equal(mail.snapshot().account.photo, 'portrait');
});

test('a paired device’s removal supersedes an unacknowledged signup photo', async () => {
  await mail.forget();
  await mail.remember(device, 'portrait');
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/profile') writes.push(body);
    if (path === '/v1/photo') return { status: 200, body: { version: 2, photo: null } };
    return { status: 200, body: { ...page, cursor: 0, messages: [], photos: { me: 2 } } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(writes, []);
  assert.equal(mail.snapshot().account.photo, undefined);
});

test('editing during a signup photo upload takes precedence over retries and is scoped to that enrollment', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  await mail.forget();
  await mail.remember(device, 'portrait');
  const { key } = mail.pendingProfilePhoto(device);
  const first = Promise.withResolvers();
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/profile') {
      writes.push(body);
      return writes.length === 1 ? first.promise : { status: 200, body: { ok: true } };
    }
    return { status: 200, body: { ...page, cursor: 0, messages: [], photos: {} } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  const edit = chat.updatePhoto('new');
  first.resolve({ status: 503 });
  await edit;
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.deepEqual(writes, [{ photo: 'portrait', initial: true }, { photo: 'new' }]);
  assert.equal(mail.snapshot().account.photo, 'new');
  unmount();
  unmount = undefined;
  await mail.forget();
  await mail.remember(device, 'fresh');
  mail.finishProfilePhoto(account.id, key, 'late response');
  assert.equal(mail.snapshot().account.photo, 'fresh');
  await mail.forget();
  await mail.remember(device);
  assert.equal(mail.snapshot().account.photo, undefined);
});

test('a confirmed name change survives a late sync page and keeps the account photo', async () => {
  const stale = Promise.withResolvers();
  const next = Promise.withResolvers();
  let reads = 0;
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/profile') {
      writes.push(body);
      if (body.name === 'Taken') return { status: 409 };
      return { status: 200, body: { ok: true, name: body.name } };
    }
    if (path === '/v1/activity') return { status: 200 };
    return ++reads === 1 ? stale.promise : next.promise;
  };
  mail.savePhoto(account.id, { version: 2, photo: 'avatar' });
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  await assert.rejects(chat.updateName('   '), /valid display name/);
  await assert.rejects(chat.updateName('Taken'), /already in use/);
  assert.equal(mail.snapshot().account.name, account.name);
  await chat.updateName('  微笑 😀  ');
  assert.deepEqual(writes, [{ name: 'Taken' }, { name: '微笑 😀' }]);
  stale.resolve({ status: 200, body: { ...page, messages: [], canEditName: true } });
  await setImmediate();
  assert.equal(reads, 2);
  assert.deepEqual(mail.snapshot().account, { ...account, name: '微笑 😀', photo: 'avatar' });
  next.resolve({ status: 200, body: { ...page, messages: [], account: { ...account, name: 'Newer' } } });
  await setImmediate();
  assert.equal(mail.snapshot().account.name, 'Newer');
  await assert.rejects(chat.updateName('Old node'), /Update your node/);
  assert.equal(writes.length, 2);
});

test('renamed contacts refresh author labels and share targets without any new messages', () => {
  const group = { id: 'group:me:trip', name: 'Trip', group: { creator: account.id, members: [account, peer] } };
  mail.applyGroupPage(device, { groups: [group], invitations: [], unreadByPeer: {}, messages: [], cursor: 0 });
  const change = { ...page, messages: [], contacts: [{ ...peer, name: 'River' }] };
  assert.equal(mail.applyPage(device, change), true);
  const snapshot = mail.snapshot();
  assert.equal(snapshot.contacts[1].group.members[1].name, 'River');
  assert.equal(shareTargets(snapshot, Date.now()).find(p => p.id === peer.id).name, 'River');
  assert.equal(mail.applyPage(device, change), false);
});

test('catch-up coalesces snapshots and publishes committed pages on interruption and completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cursors = [], receipts = [];
  let interrupted = false;
  respond = ({ path, body }) => {
    if (path === '/v1/activity') {
      receipts.push(...body.receipts);
      return { status: 200 };
    }
    const after = Number(path.split('after=')[1]);
    cursors.push(after);
    if (after === 8 && !interrupted) {
      interrupted = true;
      throw new Error('Connection lost');
    }
    const cursor = after + 1;
    return { status: 200, body: { ...page, cursor, more: cursor < 11, messages: [{ ...received, id: String(cursor) }] } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(published[0], '2'); // First updated chat preview.
  assert.equal(published.at(-1), '8');
  assert.ok(published.length < 7);
  assert.equal(mail.cursor(), 8);
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(cursors, [1, 2, 3, 4, 5, 6, 7, 8, 8, 9, 10]);
  assert.equal(published.at(-1), '11');
  assert.equal(receipts.length, 11);
  assert.equal(new Set(receipts.map(r => r.id)).size, 11);
});

test('full outbox still syncs incoming messages and receipts, then retries in order with the original IDs', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const submissions = [], receipts = [];
  const next = { ...received, id: '2', body: 'Still here' };
  let full = true;
  respond = ({ path, body }) => {
    if (path === '/v1/messages') {
      submissions.push(body.submissionId);
      if (full) return { status: 429 };
      return { status: 200, body: { message: { ...mail.nextDraft(), id: 'sent-' + body.submissionId, status: 'sent' } } };
    }
    if (path === '/v1/activity') {
      if (body.reaction && full) return { status: 503 };
      if (body.receipts) receipts.push(...body.receipts);
      return { status: 200 };
    }
    return { status: 200, body: { ...page, cursor: 2, messages: path === '/v1/sync?after=1' ? [next] : [] } };
  };
  const first = mail.enqueue(device, peer.id, 'One');
  mail.queueReaction(device, peer.id, received, '❤️');
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.ok(thread().some(m => m.id === next.id));
  assert.ok(receipts.some(r => r.id === next.id && !r.read));
  chat.markRead(peer.id, [next.id]);
  const second = chat.send(peer.id, 'Two');
  await setImmediate();
  assert.ok(receipts.some(r => r.id === next.id && r.read));
  assert.deepEqual(submissions, [first.id]);
  assert.equal(mail.nextDraft().id, first.id);

  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(submissions, [first.id, first.id]);
  full = false;
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(submissions.length, 2); // Still backing off after the second 429.
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(submissions, [first.id, first.id, first.id, second.id]);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.nextReaction(), null);
});

test('foreground and network recovery retry the same draft once without waiting for another foreground', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let change;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  const pending = Promise.withResolvers();
  const first = mail.enqueue(device, peer.id, 'Going through a tunnel');
  const attempts = [];
  respond = async ({ path, body }) => {
    if (path !== '/v1/messages') return { status: 200, body: { ...page, messages: [] } };
    attempts.push(body.submissionId);
    if (attempts.length === 1) throw Error('Offline');
    return pending.promise;
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  change('background');
  connected();
  assert.deepEqual(attempts, [first.id]);
  change('active');
  connected();
  chat.reconnect();
  await setImmediate();
  assert.deepEqual(attempts, [first.id, first.id]);
  pending.resolve({ status: 200, body: { message: { ...first, id: 'ok', status: 'sent' } } });
  await setImmediate();
  t.mock.timers.tick(8000);
  await setImmediate();
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(attempts.length, 2);
});

for (const media of [false, true]) test(`a healthy poll after silent radio recovery releases queued ${media ? 'media' : 'text'} without a network event`, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const update = { ...page, canSendImages: true, messages: [] };
  mail.applyPage(device, update);
  const first = mail.enqueue(device, peer.id, 'One', undefined, media ? photo : undefined);
  const second = mail.enqueue(device, peer.id, 'Two');
  const attempts = [], sent = [];
  let available = false, recovered;
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/messages')) {
      attempts.push(body.submissionId);
      if (!available) throw Error('Radio unavailable');
      sent.push(body.submissionId);
      return { status: 200, body: { message: { ...mail.nextDraft(), id: 'ok-' + body.submissionId, status: 'sent' } } };
    }
    if (!available) throw Error('Radio unavailable');
    recovered ??= Date.now();
    return { status: 200, body: update };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  for (const ms of [1200, 2400, 4800, 9600]) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  assert.deepEqual(attempts, Array(5).fill(first.id));
  available = true;
  for (let i = 0; !recovered && i < 90; i++) {
    t.mock.timers.tick(100);
    await setImmediate();
  }
  assert.ok(recovered);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(sent, [first.id, second.id]);
  assert.equal(mail.nextDraft(), undefined);
});

test('a slow outbox yields to incoming messages without leaving a batch asleep behind a desktop wait', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const drafts = Array.from({ length: 22 }, (_, i) => mail.enqueue(device, peer.id, String(i)));
  const sent = [], syncs = [];
  respond = ({ path, body }) => {
    if (path === '/v1/messages') {
      sent.push(body.submissionId);
      t.mock.timers.tick(600);
      return { status: 200, body: { message: { ...mail.nextDraft(), id: 'ok-' + body.submissionId, status: 'sent' } } };
    }
    if (path === '/v1/activity') return { status: 200 };
    syncs.push(Date.now() - 1000);
    const messages = syncs.length === 1 ? [{ ...received, id: 'during' }] : [];
    return { status: 200, body: { ...page, wakeRevision: 2, cursor: 2, messages } };
  };
  useMailbox(device, assert.fail, () => {}, {}, false, () => new Promise(() => {}), true);
  await setImmediate();
  assert.ok(mail.locate(peer.id, { id: 'during', sender: peer.id }));
  assert.ok(syncs[0] <= 1800, `first sync took ${syncs[0]} ms`);
  for (let i = 0; i < drafts.length && mail.hasPendingDraft(); i++) {
    t.mock.timers.tick(1);
    await setImmediate();
  }
  assert.deepEqual(sent, drafts.map(d => d.id));
  assert.ok(syncs.length <= 7, 'avoid an extra round trip every two sends when no new messages arrive');
  assert.ok(syncs.every((at, i) => at - (syncs[i - 1] ?? 0) < 3600), 'the inbox still gets regular turns');
});

test('chat list catch-up follows real pages across reconnects and stays quiet on routine sync', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let change;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  const first = Promise.withResolvers(), stale = Promise.withResolvers();
  const direct = { status: 200, body: { ...page, messages: [], canGroups: true } };
  const pages = [first.promise, direct, direct, stale.promise, { status: 503 }, direct];
  let groups = 0;
  respond = ({ path }) => path === '/v1/groups'
    ? { status: 200, body: { ...groupPage, more: ++groups === 1 } } : pages.shift();
  const phases = [];
  observeSync = (value, previous) => {
    if (value !== previous && ['checking', 'updating', 'current', 'offline'].includes(value)) phases.push(value);
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(chat.connection, 'connecting');
  assert.equal(chat.catchingUp, false);
  first.resolve(direct);
  await setImmediate();
  assert.deepEqual(phases, ['updating']); // Another group page is still due.
  t.mock.timers.tick(0);
  await setImmediate();
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(groups, 3);
  assert.deepEqual(phases, ['updating', 'current']);
  t.mock.timers.tick(1200);
  await setImmediate();
  change('background');
  change('active');
  stale.resolve(direct);
  await setImmediate();
  assert.deepEqual(phases.slice(2), ['checking']);
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(phases.at(-1), 'offline');
  t.mock.timers.tick(2400);
  await setImmediate();
  assert.deepEqual(phases.slice(2), ['checking', 'offline', 'updating', 'current']);
});

test('slow or failing portraits do not block sync or overwrite a newer advertised portrait', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const first = Promise.withResolvers();
  let version = 1, syncs = 0, photos = 0;
  const states = [];
  observeSync = value => { if (typeof value === 'string') states.push(value); };
  respond = ({ path }) => {
    if (path === '/v1/photo') {
      if (++photos === 1) return first.promise;
      if (photos === 2) throw new Error('slow link');
      return { status: 200, body: { version, photo: 'current' } };
    }
    if (path === '/v1/activity') return { status: 200 };
    const next = ++syncs === 2 ? [{ ...received, id: '2' }] : [];
    return { status: 200, body: { ...page, messages: next, cursor: Math.min(syncs, 2), photos: { peer: version } } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.ok(states.includes('current') && states.includes('online'));
  version++;
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(thread().at(-1).id, '2');
  assert.equal(photos, 1);
  first.resolve({ status: 200, body: { version: 1, photo: 'stale' } });
  await setImmediate();
  assert.equal(mail.missingPortraits({ [peer.id]: 1 }).length, 1);
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.equal(photos, 2);
  assert.ok(!states.includes('offline'));
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(mail.snapshot().contacts[0].photo, 'current');
});

test('revocation on a background portrait read still ends the pairing', async t => {
  mail.ackReceipts(mail.nextReceipts());
  const disconnect = t.mock.fn();
  respond = ({ path }) => path === '/v1/photo' ? { status: 401 }
    : { status: 200, body: { ...page, messages: [], photos: { peer: 1 } } };
  useMailbox(device, disconnect, () => {}, {});
  await setImmediate();
  assert.deepEqual(disconnect.mock.calls.map(call => call.arguments), [['forget']]);
});

test('handoff releases one stalled sync for the outbox, ignores late data and bounds repeated wakes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const old = Promise.withResolvers(), fresh = Promise.withResolvers();
  let reads = 0;
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/messages') {
      writes.push(body.submissionId);
      return { status: 200, body: { message: { ...mail.nextDraft(), id: 'ok', status: 'sent' } } };
    }
    return ++reads === 1 ? old.promise : fresh.promise;
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  t.mock.timers.tick(500);
  const draft = chat.send(peer.id, 'Sending on cellular');
  connected();
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  assert.deepEqual(writes, [draft.id]);
  assert.equal(mail.nextDraft(), undefined);
  for (let i = 0; i < 3; i++) {
    connected();
    await setImmediate();
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.equal(reads, 2);
  old.resolve({ status: 200, body: { ...page, cursor: 3, messages: [] } });
  fresh.resolve({ status: 200, body: { ...page, cursor: 2, messages: [] } });
  await setImmediate();
  assert.equal(mail.cursor(), 2);
  assert.deepEqual(writes, [draft.id]);
});

test('only a real background return retires a stalled sync when path notifications are missed', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  let change, reads = 0;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  respond = () => ++reads === 1 ? new Promise(() => {})
    : { status: 200, body: { ...page, messages: [], cursor: 2 } };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  change('inactive');
  change('active');
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(reads, 1);
  change('background');
  connected();
  change('active');
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(mail.cursor(), 2);
});

test('a group sync superseded on handoff still honors a late revocation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const old = Promise.withResolvers(), disconnect = t.mock.fn();
  let reads = 0;
  respond = ({ path }) => path === '/v1/groups' ? old.promise :
    { status: 200, body: { ...page, messages: [], canGroups: ++reads === 1 } };
  useMailbox(device, disconnect, () => {}, {});
  await setImmediate();
  connected();
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(reads, 2);
  old.resolve({ status: 401 });
  await setImmediate();
  assert.deepEqual(disconnect.mock.calls.map(call => call.arguments), [['forget']]);
});

test('manual Reconnect releases a stuck offline retry even without outgoing mail, but leaves a fresh read alone', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  let reads = 0;
  respond = () => {
    if (++reads === 1) throw Error('no network');
    if (reads === 2) return new Promise(() => {});
    return { status: 200, body: { ...page, cursor: 2, messages: [] } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  chat.reconnect();
  await setImmediate();
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.equal(reads, 2);
  chat.reconnect();
  chat.reconnect();
  await setImmediate();
  t.mock.timers.tick(100);
  await setImmediate();
  assert.equal(mail.cursor(), 2);
  assert.equal(reads, 3);
});

test('a lost read retries promptly, then backs off, and a failed old path cannot show offline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const stale = Promise.withResolvers();
  let calls = 0;
  const states = [];
  observeSync = value => { if (typeof value === 'string') states.push(value); };
  respond = () => {
    if (++calls <= 2) throw new Error('radio unavailable');
    if (calls === 4) return stale.promise;
    return { status: 200, body: { ...page, messages: [] } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  t.mock.timers.tick(300);
  await setImmediate();
  assert.equal(calls, 2);
  t.mock.timers.tick(800);
  await setImmediate();
  assert.equal(calls, 2);
  t.mock.timers.tick(400);
  await setImmediate();
  assert.equal(states.at(-1), 'online');
  t.mock.timers.tick(1200);
  await setImmediate();
  states.length = 0;
  connected();
  stale.reject(new Error('old path'));
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(calls, 5);
  assert.ok(!states.includes('offline'));
});

test('Settings gets the selected mailbox route immediately but only a sustained relay warns', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const transitions = [];
  observeSync = (value, previous) => {
    if (value !== previous && (value?.device === device || previous?.device === device)) {
      transitions.push([value?.path, !!value?.warn]);
    }
  };
  // A server field cannot supply a route hint, even on an older native build.
  const reply = (path, age) => ({ status: 200, nativeNodePath: path, nativeRelayAgeMs: age,
    body: { ...page, messages: [], nodePath: 'direct', relayAgeMs: 100_000 } });
  const stale = Promise.withResolvers();
  const replies = [reply(), reply(undefined, 90_000), reply('relay', 0), reply('relay', 89_999),
    reply('relay', 90_000), reply('relay', 91_200), reply('direct', 95_000), stale.promise, reply(null)];
  respond = () => replies.shift();
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  for (const expected of [[undefined, true], ['relay', false], ['relay', false], ['relay', true], ['relay', true], ['direct', false]]) {
    t.mock.timers.tick(1200);
    await setImmediate();
    assert.deepEqual(transitions.at(-1), expected);
  }
  assert.deepEqual(transitions, [[undefined, false], [undefined, true], ['relay', false], ['relay', true], ['direct', false]]);
  t.mock.timers.tick(1200);
  await setImmediate();
  connected();
  assert.deepEqual(transitions.at(-1), [undefined, false]);
  transitions.length = 0;
  stale.resolve(reply('relay', 95_000));
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(replies.length, 0);
  assert.deepEqual(transitions, [[undefined, false]]);
});

test('a notification wake preserves the selected route until sync confirms a change', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const paths = [];
  observeSync = (value, previous) => {
    if (value !== previous && (value?.device === device || previous?.device === device)) paths.push(value?.path);
  };
  const reply = nativeNodePath => ({ status: 200, nativeNodePath, body: { ...page, messages: [] } });
  const pending = Promise.withResolvers();
  const replies = [reply('relay'), pending.promise];
  respond = () => replies.shift();
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.reconnect();
  await setImmediate();
  assert.deepEqual(paths, ['relay']);
  pending.resolve(reply('direct'));
  await setImmediate();
  assert.deepEqual(paths, ['relay', 'direct']);
});

test('a late route cannot survive backgrounding or a network change during a coalesced wake', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  let change, path;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  observeSync = (value, previous) => {
    if (value?.device === device || previous?.device === device) path = value?.path;
  };
  const stale = Promise.withResolvers();
  const reply = nativeNodePath => ({ status: 200, nativeNodePath, body: { ...page, messages: [] } });
  const replies = [reply('direct'), stale.promise, reply('relay'), { status: 503 }];
  respond = () => replies.shift();
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(path, 'direct');
  change('background');
  assert.equal(path, undefined);
  change('active');
  await setImmediate();
  connected();
  stale.resolve(reply('direct'));
  await setImmediate();
  assert.equal(path, undefined);
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(path, 'relay');
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(path, undefined);
});

test('opening desktop Settings reuses an idle sync without stacking waits or restarting a fresh read', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const wait = Promise.withResolvers();
  let waits = 0;
  let reads = 0;
  respond = () => ({ status: 200, nativeNodePath: ++reads > 2 ? 'direct' : 'relay',
    body: { ...page, messages: [], wakeRevision: 1 } });
  const chat = useMailbox(device, assert.fail, () => {}, {}, false, () => ++waits === 1 ? wait.promise : new Promise(() => {}), true);
  await setImmediate();
  wait.resolve(true);
  await setImmediate();
  chat.refreshNodePath();
  assert.equal(reads, 2);
  t.mock.timers.tick(2000);
  chat.refreshNodePath();
  chat.refreshNodePath();
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(reads, 3);
  assert.equal(waits, 2);
});

test('a late desktop wait failure does not suppress the new route for 30 seconds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const stale = Promise.withResolvers();
  const revisions = [];
  let revision = 1;
  respond = () => ({ status: 200, body: { ...page, messages: [], wakeRevision: revision } });
  useMailbox(device, assert.fail, () => {}, {}, false, (_, rev) => {
    revisions.push(rev);
    return revisions.length === 1 ? stale.promise : new Promise(() => {});
  }, true);
  await setImmediate();
  revision++;
  connected();
  await setImmediate();
  assert.deepEqual(revisions, [1]);
  stale.resolve(false);
  await setImmediate();
  assert.deepEqual(revisions, [1, 2]);
});

test('lost bridge callbacks release both call sync queues without timing out call decisions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = Promise.withResolvers();
  respond = () => late.promise;
  const direct = assert.rejects(api.callRequest(device, { action: 'sync' }), /timed out/);
  const group = assert.rejects(api.requestGroupCall(device, { action: 'group', op: 'sync' }), /timed out/);
  const answer = api.callRequest(device, { action: 'accept', id: 'invite' });
  t.mock.timers.tick(17_000);
  late.resolve({ status: 200, body: { version: 1 } });
  await Promise.all([direct, group]);
  assert.deepEqual(await answer, { version: 1 });
});

test('mobile returns to ringing before a stale mailbox read finishes, without trusting a native hint', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const stale = Promise.withResolvers(), cues = [], listeners = new Set();
  let change, incoming, mailboxReads = 0, checks = 0;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  t.after(() => { voiceEngine = undefined; });
  voiceEngine = {
    voiceOpen: assert.fail, voicePermission: assert.fail, voiceClose: assert.fail,
    voiceMute: assert.fail, voiceConnect: assert.fail, voiceAlive: assert.fail,
    incomingCallsSupported: true,
    voiceTone: async (_, cue) => { cues.push(cue); return true; },
    addListener(name, fn) {
      assert.equal(name, 'onRingChange');
      listeners.add(fn);
      return { remove: () => listeners.delete(fn) };
    },
  };
  respond = ({ path }) => {
    if (path !== '/v1/calls') {
      if (++mailboxReads > 1) return stale.promise;
      return { status: 200, body: { ...page, messages: [], callsVersion: 1, callsRevision: 5 } };
    }
    checks++;
    return { status: 200, body: { version: 1, peers: [], history: [], missed: 0, seen: 0, active: incoming } };
  };
  useMailbox(device, assert.fail, () => {}, {}, false);
  await setImmediate();
  assert.equal(checks, 1);
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(mailboxReads, 2);
  change('background');
  assert.equal(listeners.size, 0);
  incoming = { id: 'first', peer: peer.id, direction: 'incoming', state: 'ringing', expiresAt: 29000 };
  change('active');
  await setImmediate();
  assert.deepEqual(cues, ['incoming']);
  assert.equal(listeners.size, 1);
  incoming = null; // Answered on the paired desktop.
  for (const hint of listeners) { hint({}); hint({}); }
  await setImmediate();
  assert.deepEqual(cues, ['incoming', 'stop']);
  assert.equal(checks, 3);
  for (const hint of listeners) hint({ tokenChanged: true });
  change('background');
  await setImmediate();
  assert.equal(checks, 3);
  assert.equal(listeners.size, 0);
  stale.resolve({ status: 200, body: { ...page, callsVersion: 1, callsRevision: 6 } });
  await setImmediate();
  assert.equal(checks, 3);
});

test('returning to the foreground supersedes a stale group failure but never a revocation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  let change;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  const stale = Promise.withResolvers(), revoked = Promise.withResolvers();
  const disconnect = t.mock.fn(), states = [];
  let groups = 0;
  observeSync = value => { if (typeof value === 'string') states.push(value); };
  respond = ({ path }) => path === '/v1/groups' ? (++groups === 1 ? stale.promise : revoked.promise)
    : { status: 200, body: { ...page, messages: [], canGroups: true } };
  useMailbox(device, disconnect, () => {}, {});
  await setImmediate();
  change('background');
  change('active');
  stale.reject(new Error('previous cell'));
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(groups, 2);
  assert.ok(!states.includes('offline'));
  change('background');
  change('active');
  revoked.resolve({ status: 401 });
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(groups, 2);
  assert.deepEqual(disconnect.mock.calls.map(call => call.arguments), [['forget']]);
});

test('a live desktop wait cannot hide an outbox deadline and reconnect respects server backpressure', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const first = mail.enqueue(device, peer.id, 'One');
  const attempts = [];
  respond = ({ path, body }) => {
    if (path !== '/v1/messages') return { status: 200, body: { ...page, messages: [], wakeRevision: 2 } };
    attempts.push(body.submissionId);
    if (attempts.length === 1) return { status: 429 };
    return { status: 200, body: { message: { ...first, id: 'ok', status: 'sent' } } };
  };
  let waits = 0;
  useMailbox(device, assert.fail, () => {}, {}, false, () => ++waits === 1 ? Promise.resolve(true) : new Promise(() => {}), true);
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  connected();
  await setImmediate();
  assert.deepEqual(attempts, [first.id]);
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(attempts, [first.id, first.id]);
  assert.equal(mail.nextDraft(), undefined);
});

test('contact and node sharing reject a device token returned as the invitation code', async () => {
  const id = '1'.repeat(64);
  const user = { ...device, token: 'a'.repeat(43), account: { ...account, id } };
  respond = () => ({ status: 200, body: { id, code: user.token, expiresAt: Date.now() + 60_000 } });
  await assert.rejects(api.invitePerson(user), /Invalid node invitation/);
  await assert.rejects(api.inviteContact(user, account.name), /Invalid contact invitation/);
});

test('protected invitations keep the separate code out of the URL and never fall back to ordinary requests', async () => {
  const user = { ...device, account: { ...account, id: '1'.repeat(64) } };
  const grant = { id: 'r'.repeat(43), code: 'c'.repeat(43), pin: '019876', expiresAt: Date.now() + 60_000 };
  const requests = [];
  respond = ({ body }) => {
    requests.push(body.action);
    if (body.action === 'inviteProtected') return { status: 200, body: grant };
    if (body.action === 'listInvites') return { status: 200, body: { invitations: [{ ...grant, protected: true }] } };
    return { status: 400, body: {} };
  };
  const protectedLink = await api.inviteProtected(user, account.name);
  assert.equal(protectedLink.pin, grant.pin);
  assert.equal(protectedLink.id, grant.id);
  assert.ok(protectedLink.url.endsWith('&protected=1'));
  assert.ok(!protectedLink.url.includes(grant.pin));
  const [row] = await api.listInvites(user);
  assert.equal(row.id, grant.id);
  assert.ok(!('pin' in row) && !('code' in row));
  const request = { action: 'requestProtected', peer: user.account.id, code: grant.code, name: 'Rob' };
  await assert.rejects(api.changeContact(user, { ...request, pin: '123' }), /Invalid invite code/);
  await assert.rejects(api.changeContact(user, { ...request, pin: grant.pin }), api.NodeError);
  assert.deepEqual(requests, ['inviteProtected', 'listInvites', 'requestProtected']);
});

test('a lost invitation response releases the caller without issuing another grant', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const user = { ...device, account: { ...account, id: '1'.repeat(64) } };
  let grants = 0;
  respond = () => { grants++; return pending.promise; };
  const timeout = assert.rejects(api.inviteContact(user, account.name), /timed out/);
  t.mock.timers.tick(17_000);
  await timeout;
  pending.resolve({ status: 200, body: { code: 'a'.repeat(43), expiresAt: Date.now() + 60_000 } });
  await setImmediate();
  assert.equal(grants, 1);
});

test('a missing send callback yields to sync after the Windows deadline and a late callback cannot replay it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  nativeTransfer = { transferWatchdogMs: 95_000 };
  const pending = Promise.withResolvers();
  const first = mail.enqueue(device, peer.id, 'One');
  const second = mail.enqueue(device, peer.id, 'Two');
  const acknowledged = { ...first, id: 'first', status: 'read' };
  const attempts = [];
  respond = ({ path, body }) => {
    if (path !== '/v1/messages') {
      return { status: 200, body: { ...page, cursor: 2, messages: [acknowledged] } };
    }
    attempts.push(body.submissionId);
    if (attempts.length === 1) return pending.promise;
    return { status: 200, body: { message: { ...second, id: 'second', status: 'sent' } } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  t.mock.timers.tick(90_000);
  await setImmediate();
  assert.deepEqual(attempts, [first.id]);
  assert.equal(mail.nextDraft().id, first.id);
  t.mock.timers.tick(5000);
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.deepEqual(attempts, [first.id, second.id]);
  assert.equal(mail.nextDraft(), undefined);
  pending.resolve({ status: 200, body: { message: { ...acknowledged, status: 'sent' } } });
  await setImmediate();
  assert.deepEqual(thread().map(m => m.status), ['received', 'read', 'sent']);
});

test('switching apps mid-sync drains video, text and group album in order without JS timers or foreground sync', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let change;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  const capabilities = { ...page, canSendImages: true, canSendVideos: true, messages: [] };
  mail.applyPage(device, capabilities);
  mail.applyGroupPage(device, groupPage);
  const sync = Promise.withResolvers();
  const retry = Promise.withResolvers();
  const sent = [], waits = [], requests = [];
  let held = false;
  nativeTransfer = {
    setSending(active) { return held = active; },
    waitToRetrySend(ms) { waits.push(ms); return ms ? retry.promise : Promise.resolve(true); },
  };
  respond = async ({ path, body }) => {
    if (body?.submissionId) {
      sent.push(body.submissionId);
      if (sent.length === 1) return { status: 503 };
      const message = { ...mail.nextDraft(), id: 'sent-' + sent.length, status: 'sent' };
      return { status: 200, body: { message } };
    }
    requests.push(path);
    return sync.promise;
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  const video = chat.send(peer.id, '', undefined, { ...photo, kind: 'video' });
  assert.ok(held);
  const text = chat.send(peer.id, 'Also this');
  const album = chat.sendPhotos(room.id, '', undefined, [photo, photo]);
  change('background');
  sync.resolve({ status: 200, body: capabilities });
  await setImmediate();
  assert.deepEqual(sent, [video.id]);
  assert.deepEqual(waits, [0, 1200]);
  assert.ok(held);
  t.mock.timers.setTime(2200);
  retry.resolve(true);
  await setImmediate();
  assert.deepEqual(sent, [video.id, video.id, text.id, ...album.map(row => row.id)]);
  assert.deepEqual(requests, ['/v1/sync?after=1']);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(held, false);
});

test('background expiration preserves unsent drafts and foreground resumes with the original submission ID', async t => {
  let change, granted = true;
  t.mock.method(AppState, 'addEventListener', (_, fn) => { change = fn; return { remove() {} }; });
  const first = Promise.withResolvers();
  const sent = [];
  nativeTransfer = { setSending: active => active && granted };
  respond = async ({ path, body }) => {
    if (path !== '/v1/messages') return { status: 200, body: { ...page, messages: [] } };
    sent.push(body.submissionId);
    if (sent.length === 1) await first.promise;
    return { status: 200, body: { message: { ...mail.nextDraft(), id: 'sent-' + sent.length, status: 'sent' } } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  const one = chat.send(peer.id, 'One');
  const two = chat.send(peer.id, 'Two');
  change('inactive');
  granted = false;
  first.resolve();
  await setImmediate();
  assert.deepEqual(sent, [one.id]);
  assert.equal(mail.nextDraft().id, two.id);
  change('active'); // Foreground works even if the OS refuses a new window.
  await setImmediate();
  assert.deepEqual(sent, [one.id, two.id]);
  assert.equal(mail.nextDraft(), undefined);
});

test('background notification replies submit once, survive offline and never clear unrelated reads', async () => {
  const id = 'group:me:trip';
  const room = { id, name: 'Trip', group: { creator: account.id, members: [account, peer] } };
  const state = { groups: [room], invitations: [], unreadByPeer: {}, messages: [], cursor: 0, more: false };
  mail.applyGroupPage(device, state);
  const receipts = mail.nextReceipts();
  const action = { id: 'a'.repeat(32), peer: id, text: '  Joining  ' };
  const requests = [];
  respond = ({ path, body }) => {
    requests.push({ path, body });
    if (path === '/v1/messages') return { status: 503 };
    return { status: 200, body: { message: { ...mail.nextDraft(), id: 'post', status: 'sent' } } };
  };
  assert.equal(await sendNotificationReply(device, { ...action, text: ' ' }), false);
  assert.equal(await sendNotificationReply(device, { ...action, text: '🟣'.repeat(1001) }), false);
  await Promise.all([sendNotificationReply(device, action), sendNotificationReply(device, action)]);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(await sendNotificationReply(device, action), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/v1/groups');
  assert.equal(requests[0].body.group, id);
  assert.equal(requests[0].body.body, 'Joining');
  mail.applyGroupPage(device, { ...state, groups: [] });
  assert.equal(await sendNotificationReply(device, { ...action, id: 'b'.repeat(32) }), false);
  assert.equal(await sendNotificationReply(device, { ...action, id: 'c'.repeat(32), peer: peer.id }), true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, '/v1/messages');
  assert.equal(requests[1].body.peer, peer.id);
  // A headless task arriving when secure storage is locked cannot erase the draft.
  assert.equal(await mail.restoreForReply(), null);
  assert.equal(mail.nextDraft().id, requests[1].body.submissionId);
  assert.deepEqual(mail.nextReceipts(), receipts);
});

test('notification replies report permanent failures and release the native action before a slow send finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const action = { id: '1'.repeat(32), peer: peer.id, text: 'Here' };
  respond = () => ({ status: 403 });
  assert.equal(await sendNotificationReply(device, action), false);
  assert.equal(thread().at(-1).status, 'failed');
  const pending = Promise.withResolvers();
  respond = () => pending.promise;
  const reply = sendNotificationReply(device, { ...action, id: '2'.repeat(32) });
  t.mock.timers.tick(10_000);
  assert.equal(await reply, true);
  const draft = mail.nextDraft();
  assert.equal(draft.body, action.text);
  pending.resolve({ status: 200, body: { message: { ...draft, id: 'post', status: 'sent' } } });
  await setImmediate();
  assert.equal(mail.nextDraft(), undefined);
});

test('creating with a photo needs only one write even when the next group sync fails', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const created = { id: 'group:me:team', name: 'Team', group: { creator: account.id, members: [account], photoVersion: 42 } };
  const writes = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...page, messages: [], canGroups: true, canCreateGroupPhoto: true } };
    if (path !== '/v1/groups') return { status: 200 };
    if (body.action === 'sync') return { status: 503 };
    writes.push(body);
    return { status: 200, body: created };
  };
  capabilities = true;
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(await chat.groups.create([peer.id], ' Team ', 'portrait'), created);
  assert.deepEqual(writes, [{ action: 'create', members: [peer.id], title: 'Team', photo: 'portrait' }]);
});

test('a group never borrows its only member’s portrait while invitations are pending or after a departure', () => {
  const owner = { ...account, photo: 'owner' };
  const group = { creator: owner.id, title: 'Wolfpack', members: [owner], pending: [peer] };
  const chat = { id: 'group:team', name: group.title, group };
  const draft = draftGroupAvatar(owner, [peer], [], undefined, group.title);
  assert.deepEqual(groupAvatarTiles(draft), []);
  assert.equal(groupAvatarInitials(draft), 'W');
  assert.deepEqual(groupAvatarTiles(chat), []);
  assert.equal(groupAvatarInitials(chat), 'W');
  assert.equal(groupAvatarInitials({ ...chat, name: peer.name, group: { ...group, title: undefined } }), '');

  group.members.push(group.pending.pop());
  const preview = draftGroupAvatar(owner, [peer], [peer.id], undefined, group.title);
  assert.equal(groupAvatarTiles(chat).length, 2);
  assert.deepEqual(groupAvatarTiles(chat), groupAvatarTiles(preview));
  group.members[1] = { ...peer, deleted: true };
  assert.deepEqual(groupAvatarTiles(chat), []);
});

test('shared portraits replace the member composite and late downloads cannot undo removal or leaving', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const id = 'group:peer:team';
  const group = { creator: peer.id, members: [peer, account], pending: [{ id: 'other', name: 'Other' }] };
  const state = { invitations: [], unreadByPeer: {}, messages: [], cursor: 0, more: false };
  let version = 0;
  const roster = () => ({ ...state, groups: [{ id, name: 'Team', group: { ...group, photoVersion: version } }] });
  const contact = () => mail.snapshot().contacts.find(p => p.id === id);
  mail.savePhoto(peer.id, { version: 1, photo: 'member' });
  mail.applyGroupPage(device, roster());
  const tiles = groupAvatarTiles(contact());
  assert.deepEqual(tiles.map(t => t.person.id), [peer.id, account.id]);
  assert.equal(tiles[0].person.photo, 'member');
  const writes = [];
  let reads = 0;
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...page, messages: [], canGroups: true } };
    if (path !== '/v1/groups') return { status: 200 };
    if (body.action === 'sync') return { status: 200, body: roster() };
    if (body.action === 'photo' && body.group === id) {
      reads++;
      return { status: 200, body: { version, photo: 'team' } };
    }
    writes.push(body);
    version = body.photo ? 42 : 0;
    return { status: 200, body: { ok: true } };
  };
  capabilities = true;
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  await chat.groups.setPhoto(id, 'team');
  await setImmediate();
  assert.equal(contact().photo, 'team');
  assert.deepEqual(groupAvatarTiles(contact()), []);
  assert.equal(reads, 1);
  await chat.groups.setPhoto(id, null);
  assert.deepEqual(writes, ['team', null].map(photo => ({ group: id, action: 'setPhoto', photo })));
  assert.equal(mail.saveGroupPhoto(id, { version: 42, photo: 'late' }), false);
  assert.deepEqual(groupAvatarTiles(contact()), tiles);
  version = 43;
  mail.applyGroupPage(device, roster());
  mail.applyGroupPage(device, { ...state, groups: [] });
  assert.equal(mail.saveGroupPhoto(id, { version: 43, photo: 'late' }), false);
  assert.equal(contact(), undefined);
});

for (const canReadTime of [false, true]) test(`group photos, reads and replies stay separate from DMs (read times ${canReadTime ? 'enabled' : 'unsupported'})`, async t => {
  const readAt = Date.UTC(2026, 11, 21, 11, 59);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: readAt });
  const id = 'group:me:trip';
  const group = { id, name: 'Trip', group: { creator: account.id, members: [account, peer] } };
  const state = { groups: [group], invitations: [], unreadByPeer: {}, messages: [], cursor: 0, more: false };
  mail.applyGroupPage(device, state);
  const photo = { ...received, recipient: id, id: 'photo', image: { width: 2, height: 2 } };
  const belowFold = { ...received, recipient: id, id: 'later', createdAt: 2 };
  const calls = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) {
      return { status: 200, body: { ...page, messages: [], canGroups: true, canReadTime } };
    }
    if (path === '/v1/activity' && body.peer === peer.id) return { status: 200 };
    calls.push({ path, body });
    if (body.action === 'sync') return {
      status: 200, body: { ...state, cursor: 2, messages: body.after ? [] : [photo, belowFold] },
    };
    if (body.action === 'image') return { status: 200, body: { jpeg: '/9j/' } };
    if (body.action === 'send') return {
      status: 200, body: { ok: true, message: { ...mail.nextDraft(), id: 'reply', status: 'sent' } },
    };
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(mail.groupCursor(), 2);
  assert.equal(await chat.loadImage(photo), 'data:image/jpeg;base64,/9j/');
  chat.markRead(id, [photo.id]);
  const quote = { sender: peer.id, id: photo.id };
  const draft = chat.send(id, 'Great!', quote);
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(mail.messageWindow(id, { before: 50, after: 0 }).messages.map(m => m.id), ['photo', 'later', 'reply']);
  assert.deepEqual(thread(), [received]);
  assert.ok(calls.every(call => call.path === '/v1/groups'));
  const updates = calls.map(call => call.body).filter(body => body.action !== 'sync');
  assert.deepEqual(updates, [
    { action: 'image', group: id, ...quote },
    { action: 'read', group: id, ids: [photo.id], ...(canReadTime && { readAt: { [photo.id]: readAt } }) },
    { action: 'delivered', group: id, ids: [belowFold.id] },
    { action: 'send', group: id, body: 'Great!', submissionId: draft.id, replyTo: quote },
  ]);
});

test('reaction stacks show the actual actors and never guess a missing group identity', () => {
  const jo = { id: 'jo', name: 'Jo' };
  const group = { ...room, group: { ...room.group, members: [account, peer, jo] } };
  const post = { ...received, recipient: group.id };
  const reactions = { mine: '🎉', others: ['🎉', '👀'], reactors: [jo.id, peer.id] };
  assert.deepEqual(reactionPills({ ...post, reactions }, account, group), [
    { emoji: '🎉', people: [account, jo], count: 2, mine: true },
    { emoji: '👀', people: [peer], count: 1, mine: false },
  ]);
  const unknown = reactionPills({ ...post, reactions: { others: ['👍', '👍'] } }, account, group);
  assert.deepEqual(unknown, [{ emoji: '👍', people: [], count: 2, mine: false }]);
  assert.deepEqual(reactionPills({ ...received, reactions: { mine: '🔥', theirs: '🔥' } }, account, peer),
    [{ emoji: '🔥', people: [account, peer], count: 2, mine: true }]);
});

test('group interactions route by conversation, preserve duplicate reactions and leave a matching DM untouched', async () => {
  const direct = { ...page, messages: [], canGroups: true, canLinkPreview: true };
  mail.applyPage(device, direct);
  const incoming = { ...received, recipient: room.id, reactions: { others: ['🤔', '👍', '🔥', '😅', '😅'] } };
  const mine = { ...incoming, id: 'link', sender: account.id, status: 'sent', createdAt: 2, body: 'https://example.com/',
    linkPreview: { href: 'https://example.com/', title: 'Example' } };
  mail.applyGroupPage(device, { ...groupPage, messages: [incoming, mine] });
  const actions = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: direct };
    if (body.receipts || body.action === 'delivered') return { status: 200, body: { ok: true } };
    if (body.action === 'sync') return { status: 200, body: groupPage };
    actions.push({ path, body });
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.react(incoming, '👍');
  await setImmediate();
  chat.removeLinkPreview(mine);
  await setImmediate();
  assert.deepEqual(actions, [
    { path: '/v1/groups', body: { action: 'reaction', group: room.id, sender: peer.id, id: received.id, emoji: '👍' } },
    { path: '/v1/groups', body: { action: 'preview', group: room.id, id: mine.id, preview: null } },
  ]);
  const [post, link] = mail.messageWindow(room.id, { before: 50, after: 0 }).messages;
  assert.deepEqual(reactionPills(post, account, room).map(p => [p.emoji, p.count]),
    [['🤔', 1], ['👍', 2], ['🔥', 1], ['😅', 2]]);
  assert.equal(link.linkPreviewRemoved, true);
  assert.deepEqual(thread(), [received]);
});

test('a revoked submission closes the session before issuing any more requests', async t => {
  const paths = [];
  respond = ({ path }) => { paths.push(path); return { status: 401 }; };
  mail.enqueue(device, peer.id, 'One');
  const disconnect = t.mock.fn();
  useMailbox(device, disconnect, () => {}, {});
  await setImmediate();
  assert.deepEqual(paths, ['/v1/messages']);
  assert.deepEqual(disconnect.mock.calls[0].arguments, ['forget']);
  assert.equal(mail.nextDraft(), undefined);
});

const captioned = { ...received, id: '88888888-1111-8a20-8111-111111111111',
  image: { width: 320, height: 240 }, reactions: { theirs: '🔥' } };

test('multiple reactions preserve peers and account membership in each pill, including repeated group actors', () => {
  const mine = { mine: '🎉', mineAll: ['❤️', '🎉'] };
  const dm = { ...received, reactions: { ...mine, theirs: '❤️', theirsAll: ['👋', '❤️'] } };
  assert.deepEqual(reactionPills(dm, account, peer), [
    { emoji: '👋', count: 1, people: [peer], mine: false },
    { emoji: '❤️', count: 2, people: [account, peer], mine: true },
    { emoji: '🎉', count: 1, people: [account], mine: true },
  ]);
  const post = { ...received, recipient: room.id,
    reactions: { ...mine, others: ['🎉', '❤️'], reactors: [peer.id, peer.id] } };
  assert.deepEqual(reactionPills(post, account, room), [
    { emoji: '🎉', count: 2, people: [account, peer], mine: true },
    { emoji: '❤️', count: 2, people: [account, peer], mine: true },
  ]);
});

test('upgrading the SQLite mailbox preserves old scalar reactions and offline replacements on disk', async () => {
  const oldMessage = { ...received, reactions: { mine: '🎉', theirs: '👏' } };
  mail.applyPage(device, { ...page, messages: [oldMessage] });
  db.exec(`
    DROP VIEW temp.saved_messages;
    DROP TRIGGER discard_reaction_changes;
    DROP TRIGGER discard_stale_caption_changes;
    DROP TABLE pending_reaction_changes;
    ALTER TABLE device DROP COLUMN supportsMultipleReactions;
  `);
  db.prepare('INSERT INTO pending_reactions VALUES (?,?,?,?)').run(peer.id, received.id, peer.id, '❤️');
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?reaction-upgrade');
    assert.equal(upgraded.snapshot().supportsMultipleReactions, false);
    assert.deepEqual(upgraded.snapshot().messages[0].reactions, { mine: '❤️', theirs: '👏' });
    upgraded.finishReaction(upgraded.nextReaction(), true);
    upgraded.applyPage(device, { ...page, supportsMultipleReactions: true, messages: [] });
    upgraded.queueReaction(device, peer.id, oldMessage, '🎉');
    assert.deepEqual(thread()[0].reactions, { mine: '🎉', mineAll: ['❤️', '🎉'], theirs: '👏' });
  } finally { hooks.deregister(); }
});

test('a dropped reply retries the same per-emoji request only after a live sync', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const modern = { ...page, supportsMultipleReactions: true, messages: [] };
  mail.applyPage(device, modern);
  mail.queueReaction(device, peer.id, received, '🎉');
  const requests = [];
  let ready = false;
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) {
      ready = true;
      return { status: 200, body: modern };
    }
    if (body.reaction) {
      requests.push({ ...body.reaction, ready });
      if (requests.length === 1) throw new Error('Lost reply');
      return { status: 200, body: { ok: true, reactions: { mine: '🎉' } } };
    }
    return { status: 200, body: { ok: true } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(requests.length, 0);
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].ready, true);
  assert.equal(mail.nextReaction().requestId, requests[0].requestId);
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(requests, [requests[0], requests[0]]);
  assert.deepEqual(thread()[0].reactions, { mine: '🎉' });
  assert.equal(mail.nextReaction(), null);
});

test('pending pre-upgrade replacements drain first, then per-emoji taps survive restart, retries and paired changes', async () => {
  mail.queueReaction(device, peer.id, received, '❤️');
  const legacy = mail.nextReaction();
  assert.deepEqual({ ...legacy }, { id: received.id, sender: peer.id, peer: peer.id, emoji: '❤️' });
  const upgraded = { ...page, supportsMultipleReactions: true, messages: [] };
  assert.equal(mail.applyPage(device, upgraded), true);
  mail.queueReaction(device, peer.id, received, '🎉');
  const mine = () => thread()[0].reactions;
  const both = { mine: '🎉', mineAll: ['❤️', '🎉'] };
  assert.deepEqual(mine(), both);
  assert.deepEqual(mail.nextReaction(), legacy);
  assert.ok(mail.finishReaction(legacy, true));
  const confetti = mail.nextReaction();
  assert.match(confetti.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(confetti.selected, true);
  assert.equal(confetti.emoji, '🎉');
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?multiple');
    assert.equal(offline.snapshot().supportsMultipleReactions, true);
    assert.deepEqual(offline.snapshot().messages[0].reactions, both);
    assert.deepEqual(offline.nextReaction(), confetti);
    offline.queueReaction(device, peer.id, received, '❤️');
  } finally { hooks.deregister(); }
  // A sync after a lost reply includes the original write and a paired tap.
  assert.deepEqual(mine(), { mine: '🎉' });
  mail.applyPage(device, { ...upgraded, cursor: 2, messages: [{ ...received,
    reactions: { mine: '🤩', mineAll: ['❤️', '🎉', '🤩'], theirs: '🍏' } }] });
  assert.deepEqual(mine(), { mine: '🤩', mineAll: ['🎉', '🤩'], theirs: '🍏' });
  // A paired device removed 🎉 before our retry. Honor the current result.
  mail.finishReaction(confetti, true, { mine: '🤩', mineAll: ['❤️', '🤩'], theirs: '🍏' });
  assert.deepEqual(mine(), { mine: '🤩', theirs: '🍏' });
  const remove = mail.nextReaction();
  assert.equal(remove.selected, false);
  assert.equal(remove.emoji, '❤️');
  assert.notEqual(remove.requestId, confetti.requestId);
  assert.equal(mail.finishReaction(confetti, true, both), false);
  assert.deepEqual(mail.nextReaction(), remove);
  mail.finishReaction(remove, true);
  assert.equal(mail.nextReaction(), null);
  assert.deepEqual(mine(), { mine: '🤩', theirs: '🍏' });
  mail.applyPage(device, { ...upgraded, cursor: 3, messages: [{ ...received, reactions: both }] });
  assert.equal(thread().length, 1);
  assert.deepEqual(mine(), both);
});

test('two paired SQLite mailboxes preserve every reaction on our own messages across retries without a new post', async t => {
  const secondary = new DatabaseSync(':memory:');
  t.after(() => secondary.close());
  const hooks = installMocks();
  let other;
  try {
    databaseForOpen = secondary;
    other = await import('../mailbox.ts?paired-reactions');
  } finally {
    databaseForOpen = db;
    hooks.deregister();
  }
  const paired = { ...device, token: 'other' };
  await other.remember(paired);
  const own = { sender: account.id, body: 'Picnic', createdAt: 8, status: 'sent' };
  const direct = { ...own, id: 'outgoing', recipient: peer.id };
  const saved = { ...own, id: 'saved', recipient: account.id, status: 'saved' };
  const group = { ...own, id: direct.id, recipient: room.id };
  const capable = { ...page, canSaveMessages: true, canGroups: true, supportsMultipleReactions: true };
  let cursor = 2;
  for (const target of [direct, saved, group]) {
    const recipient = target.recipient;
    function sync(store, client, mine) {
      const reactions = { mine: mine.at(-1), ...(mine.length > 1 && { mineAll: mine }) };
      const messages = [{ ...target, reactions }];
      if (target === group) store.applyGroupPage(client, { ...groupPage, messages, cursor });
      else store.applyPage(client, { ...capable, messages, cursor });
      cursor++;
    }
    function expectSelections(store, expected) {
      const rows = store.messageWindow(recipient, { before: 20, after: 0 }).messages;
      const matches = rows.filter(item => item.id === target.id && item.sender === account.id);
      assert.equal(matches.length, 1);
      assert.deepEqual(matches[0].reactions.mineAll, expected);
      assert.equal(matches[0].reactions.mine, expected.at(-1));
    }

    sync(mail, device, ['❤️']);
    sync(other, paired, ['❤️']);
    mail.queueReaction(device, recipient, target, '🎉');
    const pending = mail.nextReaction();
    assert.equal(pending.peer, recipient);
    // A lost ACK on the first device doesn't prevent the second from
    // receiving the change and adding its own reaction before the retry.
    sync(other, paired, ['❤️', '🎉']);
    expectSelections(other, ['❤️', '🎉']);
    assert.equal(other.nextReaction(), null);
    other.queueReaction(paired, recipient, target, '⭐');
    other.finishReaction(other.nextReaction(), true);
    const all = ['❤️', '🎉', '⭐'];
    expectSelections(other, all);
    sync(mail, device, all);
    assert.deepEqual(mail.nextReaction(), pending);
    expectSelections(mail, all);
    mail.finishReaction(pending, true, { mine: '⭐', mineAll: all });
    assert.equal(mail.nextReaction(), null);
    expectSelections(mail, all);
    mail.queueReaction(device, recipient, target, '❤️');
    mail.finishReaction(mail.nextReaction(), true);
    sync(other, paired, ['🎉', '⭐']);
    expectSelections(mail, ['🎉', '⭐']);
    expectSelections(other, ['🎉', '⭐']);
  }
});

test('rapid taps are FIFO even from the same stale menu, cap at eight, and roll back only the failed emoji', () => {
  mail.applyPage(device, { ...page, supportsMultipleReactions: true });
  const tap = emoji => mail.queueReaction(device, peer.id, received, emoji);
  const ids = new Set();
  const first = ['❤️', '🎉', '🐝', '🏄🏾', '🇮🇹', '🤩', '🍏', '☀️'];
  for (const emoji of first) assert.ok(tap(emoji));
  assert.equal(tap('🎲'), false);
  assert.deepEqual(thread()[0].reactions.mineAll, first);
  assert.ok(tap('❤️'));
  assert.ok(tap('❤️'));
  for (const [i, emoji] of [...first, '❤️', '❤️'].entries()) {
    const job = mail.nextReaction();
    assert.equal(job.emoji, emoji);
    assert.equal(job.selected, i !== 8);
    assert.ok(!ids.has(job.requestId));
    ids.add(job.requestId);
    mail.finishReaction(job, i !== 1);
  }
  assert.equal(mail.nextReaction(), null);
  assert.deepEqual(thread()[0].reactions.mineAll, [...first.slice(2), '❤️']);
});

test('a downgrade never replays a multi-emoji removal as an add, and editing or deleting expires exact targets', () => {
  const original = { ...captioned, captionReactions: { mine: '❤️' } };
  const modern = { ...page, supportsCaptionReactions: true, supportsMultipleReactions: true };
  mail.applyPage(device, { ...modern, messages: [original] });
  mail.queueReaction(device, peer.id, original, '❤️', 'caption');
  const pending = mail.nextReaction();
  assert.equal(pending.selected, false);
  mail.queueReaction(device, peer.id, original, '🐝');
  mail.applyPage(device, { ...page, messages: [] });
  assert.equal(mail.nextReaction(), null);
  mail.applyPage(device, { ...modern, cursor: 2, messages: [{ ...original, body: 'new', editedAt: 2 }] });
  assert.equal(mail.finishReaction(pending, true), false);
  assert.equal(mail.nextReaction().emoji, '🐝');
  mail.applyPage(device, { ...modern, cursor: 3, messages: [], deletions: [original] });
  assert.equal(mail.nextReaction(), null);
});

test('mobile and desktop sync sends explicit additions and removals for DMs and group captions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const direct = { ...page, supportsCaptionReactions: true, supportsMultipleReactions: true, canGroups: true };
  const post = { ...captioned, recipient: room.id, captionReactions: { mine: '❤️' } };
  mail.applyPage(device, direct);
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const sent = [];
  const alerts = [];
  t.mock.method(Alert, 'alert', title => alerts.push(title));
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...direct, messages: [] } };
    if (body.action === 'sync') return { status: 200, body: groupPage };
    if (body.reaction || body.action === 'reaction') {
      sent.push(body);
      if (sent.length === 4) return { status: 422 };
      const reactions = [{ mine: '❤️' }, { mine: '🎉', mineAll: ['❤️', '🎉'] }, null][sent.length - 1];
      return { status: 200, body: { ok: true, reactions } };
    }
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.react(received, '❤️');
  chat.react(received, '🎉');
  chat.react(post, '❤️', 'caption');
  chat.react(received, '🇮🇹');
  await setImmediate();
  for (let i = 0; i < 3; i++) { t.mock.timers.tick(0); await setImmediate(); }
  const ids = sent.map(body => (body.reaction ?? body).requestId);
  assert.equal(new Set(ids).size, 4);
  const dm = (emoji, requestId) => ({ peer: peer.id, reaction: {
    sender: peer.id, id: received.id, emoji, selected: true, requestId,
  } });
  assert.deepEqual(sent, [
    dm('❤️', ids[0]), dm('🎉', ids[1]),
    { group: room.id, action: 'reaction', sender: peer.id, id: post.id, target: 'caption', emoji: '❤️',
      selected: false, requestId: ids[2] },
    dm('🇮🇹', ids[3]),
  ]);
  assert.deepEqual(alerts, ['Reaction limit']);
  assert.deepEqual(thread()[0].reactions, { mine: '🎉', mineAll: ['❤️', '🎉'] });
  const group = mail.messageWindow(room.id, { before: 50, after: 0 }).messages[0];
  assert.equal(group.captionReactions, undefined);
  assert.deepEqual(group.reactions, { theirs: '🔥' });
  assert.equal(mail.nextReaction(), null);
});

test('offline photo and caption votes on one ID survive restart and reconcile independently', async () => {
  mail.applyPage(device, { ...page, messages: [captioned] });
  assert.throws(() => mail.queueReaction(device, peer.id, captioned, '❤️', 'caption'));
  const upgraded = { ...page, supportsCaptionReactions: true, messages: [] };
  assert.equal(mail.applyPage(device, upgraded), true);
  assert.throws(() => mail.queueReaction(device, peer.id, received, '❤️', 'caption'));
  mail.queueReaction(device, peer.id, captioned, '❤️', 'caption');
  const old = mail.nextReaction();
  mail.queueReaction(device, peer.id, captioned, '👍');
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?caption');
    const row = offline.snapshot().messages.at(-1);
    assert.equal(row.reactions.mine, '👍');
    assert.equal(row.captionReactions.mine, '❤️');
    assert.equal(offline.snapshot().supportsCaptionReactions, true);
  } finally { hooks.deregister(); }
  mail.queueReaction(device, peer.id, captioned, null, 'caption');
  assert.equal(mail.finishReaction(old, true), false);
  mail.finishReaction(mail.nextReaction(), true);
  const removal = mail.nextReaction();
  assert.deepEqual({ ...removal }, { sender: peer.id, id: captioned.id, peer: peer.id, emoji: null, target: 'caption' });
  mail.applyPage(device, { ...upgraded, cursor: 2, messages: [{ ...captioned,
    reactions: { mine: '👍', theirs: '🔥' }, captionReactions: { mine: '❤️', theirs: '👀' } }] });
  const row = thread().at(-1);
  assert.deepEqual(reactionPills(row, account, peer, 'caption').map(p => p.emoji), ['👀']);
  assert.deepEqual(reactionPills(row, account, peer).map(p => p.emoji), ['🔥', '👍']);
  mail.finishReaction(removal, true);
  assert.deepEqual(thread().at(-1).captionReactions, { theirs: '👀' });
  mail.queueReaction(device, peer.id, captioned, '❤️', 'caption');
  const late = mail.nextReaction();
  mail.applyPage(device, { ...upgraded, cursor: 3, messages: [{ ...captioned, body: '', editedAt: 2 }] });
  assert.equal(mail.finishReaction(late, true), false);
  assert.throws(() => mail.queueReaction(device, peer.id, captioned, '❤️', 'caption'));
  assert.equal(thread().at(-1).captionReactions, undefined);
});

test('a downgraded node cannot replay a caption as a photo, and deletion retires both writes', () => {
  const capable = { ...page, messages: [captioned], supportsCaptionReactions: true };
  mail.applyPage(device, capable);
  mail.queueReaction(device, peer.id, captioned, '👍', 'caption');
  const pending = mail.nextReaction();
  mail.applyPage(device, { ...page, messages: [] });
  assert.equal(mail.snapshot().supportsCaptionReactions, false);
  assert.equal(mail.nextReaction(), null);
  mail.queueReaction(device, peer.id, captioned, '👀');
  const photo = mail.nextReaction();
  assert.equal(photo.emoji, '👀');
  assert.ok(!('target' in photo));
  mail.applyPage(device, { ...capable, cursor: 2, messages: [], deletions: [captioned] });
  assert.equal(mail.nextReaction(), null);
  assert.equal(mail.finishReaction(pending, true), false);
  assert.equal(mail.finishReaction(photo, true), false);
});

test('group caption rejection rolls back only the caption and never falls back to reacting to the photo', async t => {
  const direct = { ...page, messages: [captioned], supportsCaptionReactions: true, canGroups: true };
  const post = { ...captioned, recipient: room.id, reactions: { mine: '👍' } };
  mail.applyPage(device, direct);
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const sent = [];
  const alerts = [];
  t.mock.method(Alert, 'alert', title => alerts.push(title));
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...direct, messages: [] } };
    if (body.action === 'sync') return { status: 200, body: groupPage };
    if (body.reaction || body.action === 'reaction') sent.push(body);
    if (body.action === 'reaction') return { status: 409 };
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.react(captioned, '🔥', 'caption');
  await setImmediate();
  chat.react(post, '❤️', 'caption');
  await setImmediate();
  const target = { id: post.id, sender: peer.id, target: 'caption' };
  assert.deepEqual(sent, [
    { peer: peer.id, reaction: { ...target, emoji: '🔥' } },
    { action: 'reaction', group: room.id, ...target, emoji: '❤️' },
  ]);
  assert.deepEqual(alerts, ['Reaction not sent']);
  assert.equal(mail.nextReaction(), null);
  const group = mail.messageWindow(room.id, { before: 50, after: 0 }).messages[0];
  assert.equal(group.reactions.mine, '👍');
  assert.equal(group.captionReactions, undefined);
  assert.equal(thread().at(-1).captionReactions.mine, '🔥');
});

test('a queued removal survives an earlier response and a peer update without repeating receipts', () => {
  mail.markRead(peer.id, [received.id]);
  mail.ackReceipts(mail.nextReceipts());
  mail.queueReaction(device, peer.id, received, '👍🏾');
  const first = mail.nextReaction();
  assert.equal(thread()[0].reactions.mine, '👍🏾');
  mail.queueReaction(device, peer.id, received, '❤️');
  mail.queueReaction(device, peer.id, received, null);
  mail.finishReaction(first, true);
  mail.applyPage(device, { ...page, cursor: 2, messages: [
    { ...received, reactions: { mine: '👍🏾', theirs: '😂' } },
  ] });
  const removal = mail.nextReaction();
  assert.equal(removal.emoji, null);
  assert.equal(thread()[0].reactions.mine, undefined);
  mail.finishReaction(removal, true);
  assert.equal(mail.nextReaction(), null);
  assert.deepEqual(thread()[0].reactions, { theirs: '😂' });
  assert.deepEqual(mail.nextReceipts(), []);
});

test('replies retain only a stable, same-chat reference through retry and retirement cancels pending work', () => {
  assert.throws(() => mail.enqueue(device, 'another', 'Hi', received));
  const draft = mail.enqueue(device, peer.id, 'Hi', received);
  assert.throws(() => mail.queueReaction(device, peer.id, draft, '👋'));
  mail.markFailed(draft.id, true);
  mail.markFailed(draft.id, false);
  assert.deepEqual(mail.nextDraft().replyTo, { sender: peer.id, id: received.id });
  mail.queueReaction(device, peer.id, received, '🙌');
  mail.applyPage(device, { ...page, contacts: [{ ...peer, deleted: true }], messages: [] });
  assert.equal(mail.nextReaction(), null);
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(thread(), [received]);
});

test('sync recovers one reply after a lost send response, even when both authors used the same message ID', async () => {
  const own = { ...received, sender: account.id, recipient: peer.id, status: 'saved', body: 'My original' };
  mail.accepted(device, own);
  const draft = mail.enqueue(device, peer.id, 'Correction', own);
  assert.throws(() => mail.enqueue(device, peer.id, 'Too early', draft));
  const reference = { sender: account.id, id: own.id };
  assert.deepEqual(mail.nextDraft().replyTo, reference);

  // The node assigns a new ID. The only acknowledgement arrives in a sync page.
  const saved = { ...draft, id: 'node-id', status: 'sent', replyTo: reference };
  mail.applyPage(device, { ...page, cursor: 2, messages: [saved] });
  assert.equal(mail.nextDraft(), undefined);
  const before = thread();
  assert.equal(before.length, 3);
  assert.deepEqual(before.at(-1), saved);

  // A replacement device can receive the original later due to a receipt update.
  await mail.forget();
  await mail.remember(device);
  mail.applyPage(device, { ...page, cursor: 2, messages: [received, saved] });
  mail.applyPage(device, { ...page, cursor: 3, messages: [own] });
  assert.deepEqual(thread(), before);
});

test('rejection rolls back one author’s message without disturbing another with the same ID', () => {
  const sent = { ...received, sender: account.id, recipient: peer.id, status: 'saved', body: 'Sent' };
  mail.accepted(device, sent);
  mail.queueReaction(device, peer.id, sent, '🔥');
  mail.queueReaction(device, peer.id, received, '😂');
  mail.finishReaction(mail.nextReaction(), false);
  assert.equal(mail.nextReaction().sender, peer.id);
  assert.deepEqual(thread().map(m => [m.body, m.reactions?.mine]), [
    ['Hey', '😂'], ['Sent', undefined],
  ]);
});

const href = 'https://example.org/';
const preview = { href, title: 'Example' };

test('edits validate ownership and bytes while allowing a caption to be removed without replacing a photo', () => {
  const own = { ...received, sender: account.id, recipient: peer.id, status: 'sent' };
  assert.throws(() => editBody(account.id, received, 'Edited'));
  assert.throws(() => editBody(account.id, { ...own, status: 'queued' }, 'Edited'));
  assert.throws(() => editBody(account.id, own, '   '));
  assert.throws(() => editBody(account.id, own, '🔥'.repeat(1001)));
  const original = { ...own, image: { width: 15, height: 24 }, replyTo: { id: '1', sender: peer.id } };
  const body = editBody(account.id, original, '   ');
  assert.equal(body, '');
  mail.accepted(device, original);
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...original, status: 'read', reactions: { theirs: '❤️' } }] });
  const response = { ...original, body, editedAt: 12 };
  mail.applyEdit(device, original, body, response);
  assert.deepEqual(thread(), [received, {
    ...response, status: 'read', reactions: { theirs: '❤️' }, linkPreviewRemoved: true,
  }]);
});

test('a committed edit cancels a pending unfurl and survives an older page or delayed acknowledgement', () => {
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  const sent = { ...mail.enqueue(device, peer.id, href), status: 'sent', id: 'node-id' };
  mail.accepted(device, sent);
  const job = mail.nextPreviewFetch();
  const edited = { ...sent, body: 'Changed', editedAt: 10 };
  mail.applyEdit(device, sent, edited.body, edited);
  assert.equal(mail.finishPreviewFetch(job, preview), false);
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...sent, linkPreview: preview }] });
  assert.equal(thread().at(-1).body, edited.body);
  const latest = { ...edited, body: 'Edited again', editedAt: 11, linkPreviewRemoved: true };
  mail.applyPage(device, { ...page, cursor: 3, messages: [latest] });
  mail.applyEdit(device, sent, edited.body, edited);
  const message = thread().at(-1);
  assert.equal(message.body, latest.body);
  assert.equal(message.editedAt, latest.editedAt);
  assert.equal(message.linkPreview, undefined);
  assert.equal(mail.nextPreviewUpdate(), null);
});

test('a received edit replaces the existing bubble without repeat receipts or a stale preview', () => {
  mail.markRead(peer.id, [received.id]);
  mail.ackReceipts(mail.nextReceipts());
  const revised = { ...received, body: 'New', editedAt: 23, linkPreviewRemoved: true };
  mail.applyPage(device, { ...page, cursor: 2, messages: [revised] });
  mail.applyPage(device, { ...page, cursor: 3, messages: [{ ...received, linkPreview: preview }] });
  assert.deepEqual(thread(), [revised]);
  assert.deepEqual(mail.nextReceipts(), []);
});

const photo = { width: 12, height: 8, jpeg: '/9j/2Q==' };
const offline = () => assert.fail('Photo should be available offline');

const room = { id: 'group:me:trip', name: 'Trip', group: { creator: 'me', members: [account, peer] } };
const groupPage = { groups: [room], invitations: [], messages: [], cursor: 7, more: false, unreadByPeer: { [room.id]: 1 } };

test('the latest setup notice survives later ordinary messages, sparse summaries and reopening', async () => {
  mail.applyPage(device, { ...page, messages: [], canGroups: true });
  const notice = { ...received, id: 'first', recipient: room.id, botNotice: true, botNoticeId: 'list', createdAt: 3 };
  mail.applyGroupPage(device, { ...groupPage, messages: [notice, { ...notice, id: 'second' },
    { ...notice, id: 'third', botNoticeId: 'other', createdAt: 4 },
    { ...received, id: 'ordinary', recipient: room.id, createdAt: 5 }] });
  const snapshot = mail.snapshot();
  assert.equal(snapshot.messages.some(m => m.id === 'second'), false);
  const latest = { sender: notice.sender, id: 'second' };
  assert.deepEqual({ ...snapshot.history.latestBotNotice(room.id, 'list') }, latest);
  assert.ok(!snapshot.history.latestBotNotice('group:other', 'list'));
  assert.equal(snapshot.history.latestBotNotice(room.id, 'other').id, 'third');
  db.exec('DROP INDEX history_bot_notices');
  const hooks = installMocks();
  try {
    const reopened = await import('../mailbox.ts?notice-upgrade');
    assert.deepEqual({ ...reopened.snapshot().history.latestBotNotice(room.id, 'list') }, latest);
  } finally { hooks.deregister(); }
});

test('an existing group picks up noncontact profiles on upgrade and drops them when no longer shared', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  const member = { id: 'member', name: 'Member' };
  const group = { ...room, group: { ...room.group, members: [account, peer, member] } };
  const roster = { ...groupPage, groups: [group] };
  mail.applyGroupPage(device, roster);
  db.exec('ALTER TABLE device DROP COLUMN bios; ALTER TABLE device DROP COLUMN pendingBio');
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?group-profiles');
    assert.equal(upgraded.snapshot().canEditBio, false);
  } finally { hooks.deregister(); }
  const sync = { ...page, canGroups: true, messages: [], photos: { member: 2 }, bios: { peer: 'Contact', member: 'Group only' } };
  const downloads = [];
  respond = ({ path, body }) => {
    if (path === '/v1/photo') {
      downloads.push(body.id);
      return { status: 200, body: { version: 2, photo: 'existing' } };
    }
    return { status: 200, body: path === '/v1/groups' ? roster : sync };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(downloads, [member.id]);
  const members = () => mail.snapshot().contacts.find(p => p.id === room.id).group.members;
  assert.equal(mail.directContact(member.id), undefined);
  assert.equal(mail.snapshot().contacts[0].bio, 'Contact');
  assert.equal(members()[1].bio, 'Contact');
  assert.equal(members()[2].bio, 'Group only');
  assert.equal(members()[2].photo, 'existing');
  assert.equal(mail.applyPage(device, { ...sync, bios: { member: 'Group only', peer: 'Contact' } }), false);
  // No message cursor advances. Losing the version alone revokes the photo,
  // even if the group roster has not yet caught up.
  sync.photos = {};
  sync.bios = {};
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(members()[2].bio, undefined);
  assert.equal(members()[2].photo, undefined);
  assert.equal(mail.snapshot().contacts[0].bio, undefined);
  assert.deepEqual(downloads, [member.id]);
});

test('offline bios survive restart, reconcile a lost reply, and follow another device without messages', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  const sync = { ...page, messages: [], bios: { me: 'Before' } };
  mail.applyPage(device, sync);
  const writes = [];
  let online = false;
  respond = ({ path, body }) => {
    if (!online) throw new Error('Offline');
    if (path === '/v1/profile') {
      writes.push(body);
      sync.bios = body.bio ? { me: body.bio } : {};
      throw new Error('Lost response');
    }
    return { status: 200, body: sync };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(chat.canEditBio, true);
  const bio = '🌴'.repeat(160);
  await assert.rejects(chat.setBio(bio + '!'), /160/);
  await chat.setBio('  ' + bio + '  ');
  await setImmediate();
  unmount();
  online = true;
  const next = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(next.account.bio, bio);
  await setImmediate();
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(writes, [{ bio }]);
  assert.equal(mail.pendingBio(), null);
  await next.setBio('  ');
  assert.equal(mail.snapshot().account.bio, undefined);
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(3000);
    await setImmediate();
  }
  assert.deepEqual(writes, [{ bio }, { bio: '' }]);
  assert.equal(mail.pendingBio(), null);
  sync.bios = { me: 'On my other phone' };
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(mail.snapshot().account.bio, 'On my other phone');
  mail.applyPage(device, { ...sync, bios: undefined });
  assert.equal(mail.snapshot().canEditBio, false);
  await assert.rejects(next.setBio('Stale editor'), /updated node/);
});

test('a second photo arriving first reserves one carousel through partial sync without synthetic receipts', () => {
  const [one, two] = albums.albumIds([{}, {}], () => '40646e25-112a-42dc-b862-6d08c259701c');
  const scope = 'a'.repeat(32), senderId = 'b'.repeat(64);
  const image = { width: 900, height: 1200 };
  const thumbnail = '/9j/AA==';
  const hint = { scope, tag: scope, senderId, entry: 3, id: two, createdAt: 3, expiresAt: 100,
    body: 'Photo', photo: { ...image, thumbnail, kind: 'video' } };
  const first = { ...hint, entry: 2, id: one, createdAt: 2, body: 'At the studio', photo: { ...image, captioned: true } };
  const read = (...raw) => {
    const pending = readPendingMessages(raw, scope, 10).map(h => ({ ...h, senderId: peer.id }));
    const rows = useConversationHistory(withPushPreviews(mail.snapshot(), pending), peer.id).rows;
    assert.equal(rows.length, 2);
    return rows.at(-1);
  };
  const cover = read(hint);
  assert.deepEqual(cover.image, image);
  assert.equal(cover.body, '');
  assert.equal(cover.notificationThumbnail, thumbnail);
  assert.equal(cover.album.length, 1);
  assert.deepEqual(albums.pendingAlbum(cover.album), { count: 2, index: 1 });
  assert.deepEqual(albums.albumReadIds(cover), []);
  assert.deepEqual(thread(), [received]);
  assert.equal(read({ ...hint, photo: undefined }).body, 'Photo');
  assert.equal(read({ ...hint, photo: { ...image, height: 0 } }).image, undefined);
  assert.equal(read({ ...hint, photo: { ...image, thumbnail: 'a'.repeat(1028) } }).notificationThumbnail, undefined);
  const together = read(hint, first);
  assert.equal(together.body, first.body);
  assert.deepEqual(together.album.map(m => m.id), [one, two]);
  const synced = { ...received, id: one, createdAt: 2, body: 'Full caption', image };
  mail.applyPage(device, { ...page, cursor: 2, messages: [synced] });
  const mixed = read(hint, first);
  assert.equal(mixed.body, synced.body);
  assert.deepEqual(albums.pendingAlbum(mixed.album), { count: 2, index: 0 });
  assert.deepEqual(albums.albumReadIds(mixed), []);
  assert.deepEqual(useArrivalDivider(true, peer.id, [mixed], 0, mail.firstUnread), { sender: peer.id, id: two });
  mail.applyPage(device, { ...page, cursor: 3, messages: [{ ...synced, id: two, createdAt: 3, body: '' }] });
  const final = read(hint, first);
  assert.equal(albums.albumKey(final), albums.albumKey(cover));
  assert.equal(albums.pendingAlbum(final.album), undefined);
  assert.deepEqual(albums.albumReadIds(final), [one, two]);
});

test('push previews reach the live tail without writes or receipts and give way to independent sync cursors', () => {
  mail.applyGroupPage(device, groupPage);
  const hint = { senderId: peer.id, id: 'preview', entry: 2, body: 'Short…', createdAt: 2 };
  const pending = [hint, { ...hint, groupId: room.id, entry: 8 },
    { ...hint, id: 'outsider', groupId: room.id, senderId: 'stranger', entry: 10 }];
  const read = id => useConversationHistory(withPushPreviews(mail.snapshot(), pending), id).rows;
  const direct = read(peer.id);
  assert.deepEqual(direct.map(m => m.body), ['Hey', 'Short…']);
  const preview = { sender: peer.id, id: hint.id };
  assert.deepEqual(useArrivalDivider(true, peer.id, direct, 0, mail.firstUnread), preview);
  assert.deepEqual(useArrivalDivider(true, room.id, read(room.id), 0, mail.firstUnread), preview);
  assert.equal(useArrivalDivider(false, peer.id, direct, 0, mail.firstUnread), undefined);
  assert.deepEqual(read(room.id).map(m => m.body), ['Short…']);
  assert.deepEqual(thread(), [received]);
  assert.deepEqual(albums.albumReadIds(direct.at(-1)), []);
  assert.deepEqual(mail.nextReceipts().map(m => m.id), [received.id]);
  const synced = { ...received, id: hint.id, body: 'Full message', createdAt: hint.createdAt };
  mail.applyPage(device, { ...page, cursor: 2, messages: [synced] });
  assert.deepEqual(read(peer.id), [received, synced]);
  mail.reconcileUnread({ [peer.id]: 1 }, 1, { [peer.id]: [hint.id] });
  assert.deepEqual(useArrivalDivider(true, peer.id, read(peer.id), 1, mail.firstUnread), preview);
  assert.equal(albums.albumKey(direct.at(-1)), albums.albumKey(synced));
  assert.deepEqual(albums.albumReadIds(read(peer.id).at(-1)), [hint.id]);
  assert.equal(read(room.id).length, 1);
  mail.applyGroupPage(device, { ...groupPage, cursor: 8, deletions: [{ group: room.id, sender: peer.id, id: hint.id }] });
  assert.deepEqual(read(room.id), []);
  mail.applyPage(device, { ...page, cursor: 3, messages: [], deletions: [{ sender: peer.id, id: hint.id }] });
  assert.deepEqual(read(peer.id), [received]);
});

const scout = { id: 'scout', name: 'Scout', bot: { operator: 'Trails', description: 'Hikes', assigned: true, status: 'connected', accessRevision: 'one' } };
const botPage = { ...page, canBots: true, contacts: [peer, scout], messages: [] };

test('bot profile edits require a current owner revision and preserve the portrait unless explicitly changed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.applyPage(device, botPage);
  const requests = [];
  let response;
  respond = frame => {
    if (!frame.path.startsWith('/v1/bots/')) return new Promise(() => {});
    requests.push(frame);
    return response;
  };
  const { bots } = useMailbox(device, assert.fail, () => {}, {});
  const edit = { profileVersion: 1, name: 'Guide', description: 'Walking routes' };
  const profile = () => mail.snapshot().contacts.find(p => p.id === scout.id);
  await assert.rejects(bots.editProfile(scout.id, edit), /can’t be edited/);
  assert.equal(requests.length, 0);
  const owner = { ...scout, bot: { ...scout.bot, profileVersion: 1, groupCreation: 'approve', groupCreationVersion: 1 } };
  mail.applyPage(device, { ...botPage, contacts: [owner] });
  mail.savePhoto(scout.id, { version: 1, photo: 'original' });
  response = { status: 409 };
  await assert.rejects(bots.editProfile(scout.id, edit), /changed/);
  assert.deepEqual(profile(), { ...owner, photo: 'original' });
  response = { status: 200, body: { ok: true, profileVersion: 2 } };
  await bots.editProfile(scout.id, edit);
  assert.deepEqual(requests[1], { path: '/v1/bots/profile', token: device.token, body: { id: scout.id, ...edit } });
  assert.equal(profile().name, edit.name);
  assert.equal(profile().bot.description, edit.description);
  assert.equal(profile().photo, 'original');
  await assert.rejects(bots.editProfile(scout.id, edit), /changed/);
  assert.equal(requests.length, 2);
  for (const [profileVersion, photo] of [[2, 'replacement'], [3, null]]) {
    response.body.profileVersion = profileVersion + 1;
    await bots.editProfile(scout.id, { ...edit, profileVersion, photo });
    assert.equal(requests.at(-1).body.photo, photo);
    assert.equal(profile().photo, photo ?? undefined);
    assert.equal(mail.missingPortraits({ [scout.id]: profileVersion + 1 }).length, 0);
    assert.equal(mail.directContact(scout.id).bot.groupCreationVersion, profileVersion + 1);
  }
});

test('a newer synced bot profile wins over late saves without a new message', () => {
  const contact = version => ({ ...scout, name: 'Scout ' + version, bot: { ...scout.bot, profileVersion: version } });
  mail.applyPage(device, { ...botPage, contacts: [contact(1)] });
  assert.equal(mail.applyPage(device, { ...botPage, contacts: [contact(3)] }), true);
  mail.savePhoto(scout.id, { version: 3, photo: 'updated' });
  const edit = { profileVersion: 1, name: 'Late edit', description: '', photo: null };
  mail.saveBotProfile(device, scout.id, edit, 2);
  assert.deepEqual(mail.snapshot().contacts[0], { ...contact(3), photo: 'updated' });
  mail.applyPage(device, { ...botPage, canBots: undefined, contacts: [peer] });
  assert.equal(mail.directContact(scout.id).bot.profileVersion, undefined);
});

test('bot reactions follow the node capability, replay offline changes and sync without another message', async () => {
  const reply = { ...received, id: 'reply', image: photo, sender: scout.id };
  const alert = { ...received, id: 'alert', sender: scout.id, body: 'Rain tomorrow' };
  const post = { ...alert, recipient: room.id, botAuthorName: scout.name };
  const direct = { ...botPage, canReactToBots: true };
  mail.applyPage(device, { ...botPage, messages: [reply, alert] });
  assert.equal(canReactToMessage(scout, reply, mail.snapshot()), false);
  assert.equal(canReactToMessage(room, post, mail.snapshot()), true);
  assert.equal(mail.applyPage(device, direct), true);
  const enabled = mail.snapshot();
  assert.equal(canReactToMessage(scout, alert, enabled), true);
  assert.equal(canReactToMessage(scout, { ...reply, sender: account.id, status: 'sent' }, enabled), false);
  assert.equal(canReactToMessage(room, { ...post, botNotice: true }, enabled), false);
  const mine = () => mail.messageWindow(scout.id, { before: 50, after: 0 }).messages.find(m => m.id === reply.id).reactions?.mine;
  mail.queueReaction(device, scout.id, reply, '👍');
  const first = mail.nextReaction();
  mail.queueReaction(device, scout.id, reply, '🔥');
  assert.equal(mail.finishReaction(first, true), false);
  const hooks = installMocks();
  try {
    const restored = await import('../mailbox.ts?bot-reaction');
    assert.equal(canReactToMessage(scout, reply, restored.snapshot()), true);
    assert.equal(restored.nextReaction().emoji, '🔥');
  } finally { hooks.deregister(); }
  assert.equal(mine(), '🔥');
  const writes = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: direct };
    if (body.reaction) writes.push({ path, body });
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(mine(), '🔥');
  chat.react(reply, null);
  await setImmediate();
  assert.deepEqual(writes, ['🔥', null].map(emoji => ({
    path: '/v1/activity', body: { peer: scout.id, reaction: { sender: scout.id, id: reply.id, emoji } },
  })));
  assert.equal(mine(), undefined);
  assert.equal(mail.nextReaction(), null);
  mail.applyPage(device, { ...direct, messages: [{ ...reply, reactions: { mine: '👀' } }] });
  assert.equal(mine(), '👀');
  mail.queueReaction(device, scout.id, reply, '👍');
  mail.saveBotBlock(device, scout.id, true);
  assert.equal(mail.nextReaction(), null);
  assert.equal(mine(), '👀');
  assert.throws(() => chat.react(reply, '👍'), /unavailable/);
});

const photoBotPage = { ...botPage, canSendImages: true, canSendVideos: true, contacts: [
  peer, { ...scout, bot: { ...scout.bot, ownerPhotos: true } },
] };

test('only an opted-in owner DM can queue one still photo with or without a caption', async () => {
  mail.applyPage(device, { ...botPage, canSendImages: true });
  assert.throws(() => mail.enqueuePhotos(device, scout.id, '', undefined, [photo]), /only accepts text/);
  assert.ok(mail.applyPage(device, photoBotPage));
  assert.throws(() => mail.enqueuePhotos(device, scout.id, '', undefined, [photo, photo]), /one photo/);
  for (const kind of ['video', 'gif', 'file']) {
    assert.throws(() => mail.enqueue(device, scout.id, '', undefined, { ...photo, kind }), /still photo/);
  }
  assert.equal(mail.nextDraft(), undefined);
  const writes = [];
  respond = ({ path, body }) => {
    writes.push({ path, body });
    return { status: 200, body: { message: { ...mail.nextDraft(), id: 'sent-' + writes.length, status: 'saved' } } };
  };
  for (const caption of ['', 'Which trail?']) {
    const [draft] = mail.enqueuePhotos(device, scout.id, caption, undefined, [photo]);
    const { message } = await api.submit(device, mail.nextDraft());
    assert.deepEqual(writes.at(-1), { path: '/v1/messages/image', body: {
      peer: scout.id, accessRevision: 'one', body: caption, submissionId: draft.id, image: photo,
    } });
    mail.accepted(device, message);
  }
  assert.equal(mail.nextDraft(), undefined);
});

const transcriptClip = { kind: 'voice', durationMs: 1000, size: 32044, jpeg: Buffer.alloc(32044).toString('base64') };
const sharingPage = (enabled, revision, messages = []) => ({
  ...page, messages, canSendAttachments: true, supportsVoiceTranscripts: true,
  voiceTranscriptSharing: { enabled, revision },
});

test('voice recognition survives a lost send reply and restarts without a second recording or a second post', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  mail.applyPage(device, sharingPage(null, 0));
  mail.setVoiceTranscriptSharing(true);
  const draft = mail.enqueue(device, peer.id, '', undefined, transcriptClip);
  assert.equal(mail.nextDraft().voiceTranscriptRevision, undefined);
  const setting = mail.nextVoiceTranscriptSharing();
  assert.deepEqual(setting, { enabled: true, revision: 0 });
  mail.finishVoiceTranscriptSharing(setting, { enabled: true, revision: 1 });
  assert.equal(mail.nextDraft().voiceTranscriptRevision, 1);
  const job = mail.nextVoiceTranscript(device);
  const sent = { ...draft, id: 'accepted', status: 'sent', needsVoiceTranscript: true };
  delete sent.voiceTranscriptRevision;
  delete sent.replyTo;
  mail.applyPage(device, sharingPage(true, 1, [sent]));
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.stageVoiceTranscript(device, job.message, 'local guess'), true);
  assert.equal(mail.nextVoiceTranscript(device, false), undefined);
  assert.equal(thread().at(-1).voiceTranscript, undefined);
  const hooks = installMocks();
  try {
    const resumed = await import('../mailbox.ts?voice-restart');
    const post = resumed.nextVoiceTranscript(device);
    assert.deepEqual(post, { peer: peer.id, message: sent, text: 'local guess', local: true });
    resumed.deferVoiceTranscript(device, post.message);
    assert.equal(resumed.nextVoiceTranscript(device), undefined);
    t.mock.timers.tick(5000);
    const retry = resumed.nextVoiceTranscript(device);
    assert.equal(resumed.finishVoiceTranscript(device, retry.message, 'paired winner'), true);
    mail.applyPage(device, sharingPage(true, 1, [{ ...sent, status: 'read' }]));
    assert.equal(thread().at(-1).voiceTranscript, 'paired winner');
    assert.equal(thread().at(-1).status, 'read');
    assert.equal(mail.nextVoiceTranscript(device), undefined);
  } finally { hooks.deregister(); }
});

test('sharing only covers original opt-in drafts and revocation invalidates even in-flight results', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  mail.applyPage(device, sharingPage(false, 1));
  mail.enqueue(device, peer.id, '', undefined, transcriptClip);
  mail.applyPage(device, sharingPage(true, 2));
  assert.equal(mail.nextDraft().voiceTranscriptRevision, undefined);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  mail.accepted(device, { ...mail.nextDraft(), id: 'old', status: 'sent' });
  const draft = mail.enqueue(device, peer.id, '', undefined, transcriptClip);
  const job = mail.nextVoiceTranscript(device);
  assert.equal(mail.stageVoiceTranscript(device, job.message, 'new words'), true);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  mail.setVoiceTranscriptSharing(false);
  assert.equal(mail.isPendingVoiceTranscript(device, job.message), false);
  mail.applyPage(device, sharingPage(false, 3));
  mail.applyPage(device, sharingPage(true, 4));
  assert.equal(mail.nextDraft().voiceTranscriptRevision, undefined);
  mail.accepted(device, { ...draft, id: 'new', status: 'sent', needsVoiceTranscript: true });
  assert.equal(mail.finishVoiceTranscript(device, job.message, 'too late'), false);
  mail.applyPage(device, sharingPage(true, 2, [{ ...draft, id: 'older', status: 'sent', needsVoiceTranscript: true }]));
  t.mock.timers.tick(45000);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  assert.equal(thread().at(-1).voiceTranscript, undefined);
});

test('paired transcription defers to the origin, skips ineligible messages, and cannot outlive deletion', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000_000 });
  const voice = { ...received, body: '', id: 'voice', createdAt: Date.now(), needsVoiceTranscript: true,
    attachment: { kind: 'voice', durationMs: 1000, size: transcriptClip.size } };
  const mine = { ...voice, sender: account.id, recipient: peer.id, status: 'sent' };
  mail.applyPage(device, sharingPage(true, 1, [
    voice, { ...mine, id: 'forwarded', forwardedFrom: 'Me' }, { ...mine, id: 'expired', createdAt: 1 },
    { ...mine, id: 'wrong', voiceTranscript: 'text', attachment: undefined }, mine,
  ]));
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  t.mock.timers.tick(30000);
  const job = mail.nextVoiceTranscript(device);
  assert.equal(job.message.id, mine.id);
  assert.equal(job.message.sender, mine.sender);
  assert.equal(job.local, false);
  mail.applyDeletion(device, mine);
  assert.equal(mail.stageVoiceTranscript(device, job.message, 'late'), false);
  mail.applyPage(device, sharingPage(true, 1, [{ ...mine, voiceTranscript: 'delayed' }]));
  assert.equal(thread().some(m => m.voiceTranscript || m.needsVoiceTranscript), false);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
});

test('a group rejoin between syncs retires voice text, the original grant and in-flight work', () => {
  const group = marker => ({ ...groupPage, groups: [{ ...room, group: { ...room.group, voiceTranscriptGrant: marker } }] });
  const groupMessages = () => mail.messageWindow(room.id, { before: 50, after: 0 }).messages;
  mail.applyPage(device, sharingPage(null, 0));
  const incoming = { ...received, recipient: room.id, body: '', voiceTranscript: 'first visit',
    attachment: { kind: 'voice', durationMs: 1000, size: transcriptClip.size } };
  mail.applyGroupPage(device, { ...group('a'.repeat(64)), messages: [incoming] });
  mail.setVoiceTranscriptSharing(true);
  mail.enqueue(device, room.id, '', undefined, transcriptClip);
  const draft = mail.nextDraft();
  assert.equal(draft.voiceTranscriptRevision, undefined);
  assert.equal(draft.voiceTranscriptGrant, 'a'.repeat(64));
  mail.finishVoiceTranscriptSharing(mail.nextVoiceTranscriptSharing(), { enabled: true, revision: 1 });
  assert.equal(mail.voiceTranscriptRevision(draft), 1);
  assert.equal(groupMessages()[0].voiceTranscript, 'first visit');
  const { message } = mail.nextVoiceTranscript(device);
  mail.applyGroupPage(device, { ...group('b'.repeat(64)), cursor: 8 });
  assert.equal(groupMessages()[0].voiceTranscript, undefined);
  assert.equal(mail.nextDraft().voiceTranscriptGrant, undefined);
  assert.equal(mail.voiceTranscriptRevision(draft), undefined);
  assert.equal(mail.stageVoiceTranscript(device, message, 'late text'), false);
  mail.accepted(device, { ...message, id: 'late', status: 'sent', needsVoiceTranscript: true, voiceTranscript: 'stale' });
  assert.equal(groupMessages().at(-1).needsVoiceTranscript, undefined);
  assert.equal(groupMessages().at(-1).voiceTranscript, undefined);
});

test('group sync can lead the direct snapshot but cannot revive stale recognition work', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const update = (revision, id) => ({
    ...groupPage, groups: [{ ...room, group: { ...room.group, voiceTranscriptGrant: 'a'.repeat(64) } }],
    voiceTranscriptSharing: { enabled: true, revision },
    messages: [{ id, sender: account.id, recipient: room.id, status: 'sent', createdAt: Date.now(),
      body: '', attachment: { kind: 'voice', durationMs: 1000, size: transcriptClip.size }, needsVoiceTranscript: true }],
  });
  mail.applyPage(device, sharingPage(false, 2));
  mail.applyGroupPage(device, update(3, 'new'));
  assert.equal(mail.snapshot().voiceTranscriptSharing, true);
  mail.applyGroupPage(device, update(1, 'old'));
  t.mock.timers.tick(30000);
  const job = mail.nextVoiceTranscript(device);
  assert.equal(job.message.id, 'new');
  mail.applyPage(device, sharingPage(false, 4));
  assert.equal(mail.stageVoiceTranscript(device, job.message, 'stale'), false);
  mail.applyPage(device, sharingPage(true, 5));
  mail.applyGroupPage(device, update(3, 'new'));
  t.mock.timers.tick(30000);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
});

test('a delayed voice annotation cannot rewind a newer caption or cross logout', async () => {
  mail.applyPage(device, sharingPage(true, 1));
  const draft = mail.enqueue(device, peer.id, '', undefined, transcriptClip);
  const sent = { ...draft, id: 'sent', status: 'sent', needsVoiceTranscript: true };
  mail.accepted(device, sent);
  mail.applyEdit(device, sent, 'updated', { ...sent, editedAt: 3, body: 'updated' });
  mail.applyPage(device, sharingPage(true, 1, [{ ...sent, voiceTranscript: 'voice words' }]));
  assert.equal(thread().at(-1).voiceTranscript, 'voice words');
  assert.equal(thread().at(-1).body, 'updated');
  assert.equal(mail.nextVoiceTranscript(device), undefined);

  mail.enqueue(device, peer.id, '', undefined, transcriptClip);
  const job = mail.nextVoiceTranscript(device);
  mail.setVoiceTranscriptSharing(false);
  const change = mail.nextVoiceTranscriptSharing();
  await mail.forget();
  await mail.remember(device);
  mail.applyPage(device, sharingPage(true, 1));
  mail.finishVoiceTranscriptSharing(change, { enabled: false, revision: 2 });
  assert.equal(mail.snapshot().voiceTranscriptSharing, true);
  assert.equal(mail.stageVoiceTranscript(device, job.message, 'late'), false);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
});

test('only an opted-in bot receives voice and a later grant cannot authorize an old recording', async () => {
  const size = 32044;
  const voice = { kind: 'voice', durationMs: 1000, size, jpeg: Buffer.alloc(size).toString('base64') };
  const home = { ...scout, name: 'Pepper Home', bot: { ...scout.bot, ownerVoice: true } };
  const latest = { ...botPage, canSendAttachments: true, contacts: [peer, home],
    supportsVoiceTranscripts: true, voiceTranscriptSharing: { enabled: true, revision: 1 } };
  mail.applyPage(device, { ...photoBotPage, canSendAttachments: true });
  assert.throws(() => mail.enqueue(device, home.id, '', undefined, voice), /Voice messages/);
  mail.applyPage(device, latest);
  assert.throws(() => mail.enqueue(device, home.id, 'Caption', undefined, voice), /separately/);
  assert.throws(() => mail.enqueue(device, home.id, '', undefined, photo), /Only voice messages/);
  const first = mail.enqueue(device, home.id, '', undefined, voice);
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  respond = ({ path, body }) => {
    assert.equal(path, '/v1/messages/image');
    assert.deepEqual(body, { peer: home.id, accessRevision: 'one', body: '', submissionId: first.id, image: voice });
    return { status: 200, body: { message: { ...first, id: 'sent', status: 'saved' } } };
  };
  const { message } = await api.submit(device, mail.nextDraft());
  mail.accepted(device, message);
  const second = mail.enqueue(device, home.id, '', undefined, voice);
  const rotated = { ...latest, contacts: [peer, { ...home, bot: { ...home.bot, accessRevision: 'two' } }] };
  mail.applyPage(device, rotated);
  const writes = [];
  respond = ({ path }) => {
    if (path.startsWith('/v1/messages')) writes.push(path);
    return { status: 200, body: rotated };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(writes, []);
  const history = mail.messageWindow(home.id, { before: 50, after: 0 }).messages;
  assert.equal(history.find(m => m.id === second.id)?.status, 'failed');
});

test('withdrawing bot photo support stops queued uploads without blocking text', async () => {
  mail.applyPage(device, photoBotPage);
  mail.enqueuePhotos(device, scout.id, 'Sensitive', undefined, [photo]);
  const text = mail.enqueue(device, scout.id, 'Still here?');
  const next = { ...botPage, canSendImages: true };
  mail.applyPage(device, next);
  const writes = [];
  respond = ({ path }) => {
    if (path.startsWith('/v1/messages')) {
      writes.push(path);
      return { status: 200, body: { message: { ...text, id: 'sent', status: 'saved' } } };
    }
    return { status: 200, body: next };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(writes, ['/v1/messages']);
  const history = mail.messageWindow(scout.id, { before: 50, after: 0 }).messages;
  assert.equal(history.find(m => m.image)?.status, 'failed');
});

test('bot grants sync without a new message, survive offline and stay independent of group access', async () => {
  const assigned = { ...scout, bot: { ...scout.bot, status: 'offline', pilot: true } };
  const member = { ...scout, bot: { ...scout.bot, assigned: false, pilot: true } };
  const group = { ...room, group: { ...room.group, members: [account, peer, member] } };
  mail.applyGroupPage(device, { ...groupPage, groups: [group], messages: [
    { ...received, id: 'group-reply', sender: scout.id, recipient: room.id, botAuthorName: scout.name },
  ] });
  assert.equal(mail.applyPage(device, { ...botPage, contacts: [peer, assigned] }), true);
  mail.savePhoto(scout.id, { version: 1, photo: 'portrait' });
  const book = mail.snapshot();
  assert.ok(!listChats(book.contacts, book.messages).some(p => p.bot));
  assert.ok(!shareTargets(book, Date.now()).some(p => p.id === scout.id));
  assert.equal(contactOnline(assigned, { connection: 'online', typing: [scout.id] }), false);
  assert.equal(botDelivery(assigned), undefined);
  assert.equal(botDelivery(assigned, { status: 'saved' }), 'Sent');
  assert.throws(() => mail.enqueue(device, scout.id, '', undefined, photo), /only accepts text/);
  mail.enqueue(device, scout.id, 'Which trail?');
  assert.equal(mail.nextDraft().recipient, scout.id);
  assert.ok(mail.saveComposerDraft(scout.id, { body: 'Also...' }));
  const blocked = { ...scout, bot: { ...scout.bot, blocked: true, pilot: true } };
  assert.equal(mail.applyPage(device, { ...botPage, contacts: [peer, blocked] }), true);
  assert.equal(mail.saveComposerDraft(scout.id, { body: 'late blur' }), false);
  assert.equal(mail.snapshot().composerDrafts[scout.id], undefined);
  assert.equal(mail.nextComposerSync(0), undefined);
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?bot');
    assert.equal(offline.nextDraft(), undefined);
    assert.throws(() => offline.enqueue(device, scout.id, 'No'), /blocked/);
    assert.equal(offline.snapshot().contacts.find(p => p.id === room.id).group.members[2].photo, 'portrait');
  } finally { hooks.deregister(); }
  assert.equal(mail.applyPage(device, { ...botPage, contacts: [peer, blocked], photos: {} }), true);
  assert.equal(mail.snapshot().contacts.find(p => p.id === room.id).group.members[2].photo, undefined);
  const response = { ...received, sender: scout.id, id: 'bot-reply' };
  mail.applyPage(device, { ...botPage, contacts: [peer, member], messages: [response] });
  assert.throws(() => mail.enqueue(device, scout.id, 'No'), /no longer/);
  assert.equal(mail.snapshot().contacts.find(p => p.id === scout.id).photo, undefined);
  const history = () => mail.messageWindow(scout.id, { before: 50, after: 0 }).messages;
  mail.applyPage(device, { ...page, messages: [] });
  assert.ok(history().some(m => m.id === response.id)); // downgraded node
  mail.applyPage(device, { ...page, canBots: true, messages: [] });
  assert.deepEqual(history(), []); // authoritative purge
  assert.deepEqual(thread(), [received]);
  assert.equal(mail.snapshot().contacts.find(p => p.id === room.id).group.members[2].bot.assigned, false);
});

test('posting follows the owned group seat across a lost response, sync without messages and re-enrollment', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bot = { ...scout, bot: { ...scout.bot, status: 'new' } };
  assert.ok(canAddBot(bot, room, account.id));
  function roster(posting) {
    const seat = { ...bot, bot: { ...bot.bot, assigned: false, posting } };
    return { ...groupPage, groups: [{ ...room, group: { ...room.group, members: [account, seat] } }] };
  }
  const review = { grant: 'first', destinationId: null };
  const allowed = { grant: 'first', destinationId: 'cng_' + '1'.repeat(32) };
  assert.equal(groupBotPosting(roster().groups[0], bot.id, account.id), undefined);
  assert.equal(groupBotPosting(roster(review).groups[0], bot.id, peer.id), undefined);
  mail.applyPage(device, botPage);
  mail.applyGroupPage(device, roster(review));
  const requests = [];
  respond = ({ path, token, body }) => {
    if (path.startsWith('/v1/sync?')) return new Promise(() => {});
    if (path === '/v1/groups') return { status: 200, body: roster(allowed) };
    assert.equal(token, device.token);
    requests.push({ path, body });
    throw new Error('Lost response');
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await assert.rejects(chat.bots.setPosting(bot.id, room.id, review, true), /confirm/);
  assert.deepEqual(requests, [{ path: '/v1/bots/group-posting', body: {
    id: bot.id, group: room.id, grant: 'first', enabled: true, previousDestinationId: null,
  } }]);
  const current = () => groupBotPosting(mail.snapshot().contacts.find(p => p.id === room.id), bot.id, account.id);
  assert.deepEqual(current(), allowed);
  await assert.rejects(chat.bots.setPosting(bot.id, room.id, review, true), /changed/);
  respond = ({ path, body }) => {
    if (path === '/v1/groups') return { status: 200, body: roster(review) };
    if (path !== '/v1/bots/group-posting') return new Promise(() => {});
    requests.push({ path, body });
    return { status: 200, body: { destinationId: null } };
  };
  await chat.bots.setPosting(bot.id, room.id, allowed, false);
  assert.deepEqual(requests[1].body, {
    id: bot.id, group: room.id, grant: 'first', enabled: false, previousDestinationId: allowed.destinationId,
  });
  assert.deepEqual(current(), review);
  mail.applyGroupPage(device, roster({ ...review, grant: 'second' }));
  await assert.rejects(chat.bots.setPosting(bot.id, room.id, allowed, false), /changed/);
  await assert.rejects(chat.bots.setPosting(bot.id, room.id, review, true), /changed/);
  assert.equal(requests.length, 2);
});

test('creating with bots retries the same reviewed operation and never falls back to a human invitation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bot = { ...scout, bot: { ...scout.bot, profileVersion: 4, groupCreation: 'approve', groupCreationVersion: 4 } };
  const guest = { ...scout, id: 'guest', bot: { ...scout.bot, groupCreation: 'allowed', groupCreationVersion: 4 } };
  mail.applyPage(device, { ...botPage, contacts: [peer, bot, guest] });
  const created = { ...room, group: { ...room.group, members: [account, bot, guest] } };
  const writes = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return new Promise(() => {});
    if (path === '/v1/groups' && body.action === 'sync') return { status: 503 };
    writes.push({ path, body });
    if (writes.length === 1) throw new Error('Lost acknowledgement');
    return { status: 200, body: created };
  };
  capabilities = true;
  const { groups } = useMailbox(device, assert.fail, () => {}, {});
  const approve = { id: bot.id, operator: bot.bot.operator, accessRevision: 'one', profileVersion: 4, allowGroup: true, allowUpdates: true };
  const allowed = { ...approve, id: guest.id, allowGroup: false, allowUpdates: false };
  const selection = { requestId: 'uuid', bots: [approve, allowed] };
  await assert.rejects(groups.create([bot.id]), /Review/);
  await assert.rejects(groups.create([], undefined, undefined, selection), /Name/);
  await assert.rejects(groups.create([], 'Trip', undefined, selection), /confirm/);
  assert.deepEqual(await groups.create([], 'Trip', undefined, selection), created);
  assert.deepEqual(writes[0], { path: '/v1/groups', body: { action: 'createWithBots', members: [], title: 'Trip', ...selection } });
  assert.deepEqual(writes[1], writes[0]);
  for (const invalid of [{ ...allowed, allowUpdates: true }, { ...approve, allowGroup: false },
    { ...approve, operator: 'Old operator' }, { ...approve, accessRevision: 'old' }, { ...approve, profileVersion: 3 }]) {
    await assert.rejects(groups.create([], 'Trip', undefined, { ...selection, bots: [invalid] }), /review/);
  }
  mail.applyPage(device, botPage);
  await assert.rejects(groups.create([], 'Trip', undefined, selection), /review/);
  assert.equal(writes.length, 2);
});

test('existing group review separates hosting, membership, posting and tab access', async () => {
  const bot = { ...scout, bot: { ...scout.bot, profileVersion: 4, groupCreation: 'approve', groupCreationVersion: 4 } };
  const target = { ...room, group: { ...room.group, botAdditionRevision: 'roster' } };
  const calls = [];
  const bots = { addToGroup: async (...args) => { calls.push(args); } };
  selection = {};
  const review = (contact = bot, group = target) =>
    renderBotInvite({ account, bots, contacts: [contact, group] }, { bot, target });
  assert.equal(review().allowUpdates, false);
  assert.equal(review().canAllowUpdates, true);
  assert.match(review().explanation, /this group only/);
  assert.match(review().details, /Trails/);
  assert.match(review().updatesHint, /separate approval/);
  review().setUpdates(true);
  assert.equal(review().allowUpdates, true);
  for (const changed of [
    review({ ...bot, bot: { ...bot.bot, operator: 'New operator' } }),
    review(bot, { ...target, group: { ...target.group, botAdditionRevision: 'other' } }),
    review(bot, room),
  ]) {
    assert.equal(changed.eligible, false);
    assert.equal(changed.allowUpdates, false);
    await assert.rejects(changed.confirm(), GroupCreationError);
  }
  review().reset();
  assert.equal(calls.length, 0);
  await review().confirm();
  const choice = { id: scout.id, operator: 'Trails', accessRevision: 'one', profileVersion: 4, allowGroup: true, allowUpdates: false };
  assert.deepEqual(calls[0], [bot.id, room.id, { botAdditionRevision: 'roster', bot: choice }]);
  review().setUpdates(true);
  await review().confirm();
  assert.deepEqual(calls[1][2].bot, { ...choice, allowUpdates: true });
  assert.equal(review().allowUpdates, false);
  const guest = { ...scout, bot: { ...scout.bot, groupCreation: 'allowed', groupCreationVersion: 4 } };
  const assigned = () => renderBotInvite({ account, bots, contacts: [guest, target] }, { bot: guest, target });
  assigned().setUpdates(true);
  assert.equal(assigned().canAllowUpdates, false);
  await assigned().confirm();
  assert.deepEqual(calls[2][2].bot, { ...choice, allowGroup: false });
  const legacy = renderBotInvite({ account, bots, contacts: [bot, room] }, { bot, target: room });
  assert.equal(legacy.canAllowUpdates, false);
  assert.doesNotMatch(legacy.explanation, /this group only/);
  await legacy.confirm();
  assert.deepEqual(calls[3], [bot.id, room.id]);
});

test('adding to an existing group retries only the reviewed action after a lost callback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bot = { ...scout, bot: { ...scout.bot, profileVersion: 4, groupCreation: 'approve', groupCreationVersion: 4 } };
  const target = { ...room, group: { ...room.group, botAdditionRevision: 'roster' } };
  const roster = { ...groupPage, groups: [target] };
  mail.applyPage(device, { ...botPage, contacts: [peer, bot] });
  mail.applyGroupPage(device, roster);
  const reviewed = { botAdditionRevision: 'roster', bot: { id: bot.id, operator: 'Trails',
    accessRevision: 'one', profileVersion: 4, allowGroup: true, allowUpdates: false } };
  const writes = [];
  let status, rosterReads = 0;
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return new Promise(() => {});
    if (path === '/v1/groups' && body.action === 'sync') {
      rosterReads++;
      return { status: 200, body: roster };
    }
    writes.push({ path, body });
    return status ? { status, body: { ok: true, botAccessRevision: 'seat' } } : new Promise(() => {});
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  const add = selection => chat.bots.addToGroup(bot.id, room.id, selection);
  await assert.rejects(add(), /changed/);
  await assert.rejects(add({ ...reviewed, botAdditionRevision: 'previous' }), /changed/);
  await assert.rejects(add({ ...reviewed, bot: { ...reviewed.bot, operator: 'Previous' } }), /changed/);
  const first = assert.rejects(add(reviewed), /confirm/);
  await assert.rejects(add(reviewed), /in progress/);
  t.mock.timers.tick(17_000);
  await first;
  assert.equal(writes.length, 1);
  const { requestId } = writes[0].body;
  assert.ok(requestId);
  assert.deepEqual(writes[0], { path: '/v1/groups', body: { action: 'addBot', group: room.id, requestId, ...reviewed } });
  status = 503;
  await assert.rejects(add(reviewed), /reach/);
  status = 200;
  await add(reviewed);
  assert.deepEqual(writes, Array(3).fill(writes[0]));
  for (const [code, pattern] of [[403, /owner/], [409, /already/], [412, /changed/], [422, /support/],
    [428, /permission/], [429, /limit/], [400, /Update/], [500, /confirm/]]) {
    status = code;
    const before = rosterReads;
    await assert.rejects(add(reviewed), error => error instanceof GroupCreationError && pattern.test(error.message));
    if (code === 412) {
      await setImmediate();
      assert.ok(rosterReads > before);
    }
  }
  status = 200;
  await add({ ...reviewed, bot: { ...reviewed.bot, allowUpdates: true } });
  assert.notEqual(writes.at(-1).body.requestId, writes.at(-2).body.requestId);
  assert.equal(writes.at(-1).body.bot.allowUpdates, true);
  assert.ok(writes.every(w => w.path === '/v1/groups' && w.body.action === 'addBot'));
  mail.applyGroupPage(device, groupPage);
  await assert.rejects(add(reviewed), /changed/);
});

test('group app setup binds the seat on retries and never grants posting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const roster = (enabled, revision, grant = 'seat') => {
    const groupApp = { name: 'Household', viewId: 'household', description: 'Shop', revision, enabled };
    const member = { ...scout, bot: { ...scout.bot, assigned: false, groupApp, posting: { grant, destinationId: null } } };
    return { ...groupPage, groups: [{ ...room, group: { ...room.group, members: [account, member], botAdditionRevision: 'r' } }] };
  };
  let page = roster(false, 'offer');
  mail.applyGroupPage(device, page);
  const command = groupAppSetup(page.groups[0], scout.id, account.id);
  assert.equal(groupAppSetup(page.groups[0], scout.id, peer.id), undefined);
  const writes = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return new Promise(() => {});
    if (path === '/v1/groups' && body.action === 'sync') return { status: 200, body: page };
    writes.push({ path, body });
    if (writes.length === 1) throw new Error('Lost confirmation');
    page = body.enabled ? roster(true, 'active') : roster(false, 'revoked');
    return { status: 200, body: { ok: true } };
  };
  const { bots } = useMailbox(device, assert.fail, () => {}, {});
  await assert.rejects(bots.setupGroupApp(command), /confirm/);
  await bots.setupGroupApp(command);
  assert.equal(writes.length, 2);
  const requestId = writes[0].body.requestId;
  assert.ok(requestId);
  assert.deepEqual(writes[0], { path: '/v1/groups', body: { action: 'setupGroupApp', requestId, ...command } });
  assert.deepEqual(writes[1], writes[0]);
  await assert.rejects(bots.setupGroupApp(command), /changed/);
  const current = () => mail.snapshot().contacts.find(p => p.id === room.id);
  const remove = groupAppSetup(current(), scout.id, account.id);
  assert.equal(remove.enabled, false);
  await bots.setupGroupApp(remove);
  assert.equal(writes[2].body.enabled, false);
  assert.notEqual(writes[2].body.requestId, requestId);
  assert.equal(groupBotPosting(current(), scout.id, account.id).destinationId, null);
  mail.applyGroupPage(device, roster(true, 'active', 'new seat'));
  await assert.rejects(bots.setupGroupApp(remove), /changed/);
  assert.equal(writes.length, 3);
});

test('a live member photo follows the group revision without messages and cannot undo a custom override', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  capabilities = true;
  const roster = (photoRevision, photoVersion, linked, seat = 'roster') => {
    const member = { ...scout, bot: { ...scout.bot, assigned: false, canUseGroupPhoto: linked ? !!photoVersion : true } };
    return { ...groupPage, groups: [{ ...room, group: { ...room.group, members: [account, peer, member],
      photoRevision, photoVersion, photoBot: linked ? member.id : undefined, botAdditionRevision: seat } }] };
  };
  const base = roster('manual', 0, false);
  mail.applyGroupPage(device, base);
  const writes = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return new Promise(() => {});
    if (path === '/v1/groups' && body.action === 'sync') return { status: 200, body: roster('following', 0, true) };
    writes.push({ path, body });
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  const current = () => mail.snapshot().contacts.find(p => p.id === room.id);
  assert.equal(groupBotPhotos({ ...chat, account: peer }, current()).length, 1);
  assert.deepEqual(groupBotPhotos({ ...chat, account: { id: 'outsider' } }, current()), []);
  assert.deepEqual(groupBotPhotos(chat, room), []);
  const [entry] = groupBotPhotos(chat, current());
  assert.equal(entry.member.id, scout.id);
  await entry.choose();
  assert.deepEqual(writes, [{ path: '/v1/groups', body: { action: 'useBotPhoto', group: room.id,
    id: scout.id, botAdditionRevision: 'roster', photoRevision: 'manual' } }]);
  assert.equal(groupBotPhotos(chat, current())[0].selected, true);
  mail.applyGroupPage(device, roster('v2', 200, true));
  assert.ok(mail.saveGroupPhoto(room.id, { version: 200, photo: 'portrait' }));
  assert.equal(current().photo, 'portrait');
  mail.applyGroupPage(device, roster('v3', 0, true));
  assert.equal(current().photo, undefined);
  assert.equal(current().group.photoBot, scout.id);
  assert.equal(mail.saveGroupPhoto(room.id, { version: 200, photo: 'late' }), false);
  mail.applyGroupPage(device, roster('custom', 302, false));
  assert.ok(mail.saveGroupPhoto(room.id, { version: 302, photo: 'custom' }));
  assert.equal(current().photo, 'custom');
  await assert.rejects(entry.choose(), /changed/);
  mail.applyGroupPage(device, roster('manual', 0, false, 'different seat'));
  await assert.rejects(entry.choose(), /changed/);
  assert.equal(writes.length, 1);
});

test('only confirmed group grants use the bot route, retries reuse the request and a stale sync cannot undo a block', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.applyPage(device, botPage);
  mail.applyGroupPage(device, groupPage);
  const stale = Promise.withResolvers();
  const requests = [];
  respond = ({ path, token, body }) => {
    if (path.startsWith('/v1/sync?')) return stale.promise;
    if (!path.startsWith('/v1/bots/')) return { status: 200, body: groupPage };
    assert.equal(token, device.token);
    requests.push({ path, body });
    if (requests.length === 1) throw new Error('Lost acknowledgement');
    return { status: 200, body: { ok: true } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.ok(botSendError({ ...scout, bot: { ...scout.bot, status: 'new' } }));
  assert.ok(!canAddBot(scout, room, peer.id));
  assert.ok(!canAddBot(scout, { ...room, group: { ...room.group, pending: [scout] } }, account.id));
  assert.ok(!canAddBot(scout, { ...room, group: { ...room.group, pending: Array(8).fill(peer) } }, account.id));
  await assert.rejects(chat.bots.addToGroup(scout.id, room.id), /confirm/);
  await chat.bots.addToGroup(scout.id, room.id);
  assert.equal(requests[0].path, '/v1/bots/group');
  assert.equal(requests[0].body.group, room.id);
  assert.equal(requests[0].body.accessRevision, scout.bot.accessRevision);
  assert.ok(requests[0].body.requestId);
  assert.deepEqual(requests[1], requests[0]);
  await chat.bots.block(scout.id, true);
  assert.deepEqual(requests[2], { path: '/v1/bots/block', body: { id: scout.id, blocked: true } });
  respond = () => new Promise(() => {});
  stale.resolve({ status: 200, body: botPage });
  await setImmediate();
  assert.throws(() => chat.send(scout.id, 'No'), /blocked/);
  await assert.rejects(chat.bots.addToGroup(scout.id, room.id), /Check/);
  assert.equal(requests.length, 3);
});

test('withdrawal before the first offline send preserves local text without granting replay on reassignment', () => {
  const lookalike = { ...scout, name: 'Bot pilot 6de2c021-d7b2-447a-80a5-a784bad97913' };
  mail.applyPage(device, { ...botPage, contacts: [peer, lookalike] });
  mail.enqueue(device, scout.id, 'Unsent first message');
  const withdrawn = { ...page, canBots: true, messages: [] };
  assert.equal(mail.applyPage(device, withdrawn), true);
  assert.equal(mail.applyPage(device, withdrawn), false);
  const stub = mail.snapshot().contacts.find(p => p.id === scout.id);
  assert.equal(stub.bot.assigned, false);
  assert.ok(botSendError(stub));
  const draft = mail.messageWindow(scout.id, { before: 50, after: 0 }).messages[0];
  assert.equal(draft.body, 'Unsent first message');
  assert.equal(draft.status, 'failed');
  mail.applyPage(device, botPage);
  assert.equal(mail.nextDraft(), undefined);
});

test('queued bot sends retain the original grant across a new assignment or group invitation', async () => {
  const sync = { ...botPage, supportsMentions: true };
  const roster = revision => ({ ...groupPage, groups: [{ ...room, group: {
    ...room.group, members: [account, scout], botAccessRevision: revision,
  } }] });
  mail.applyPage(device, sync);
  mail.applyGroupPage(device, roster('first'));
  const direct = mail.enqueue(device, scout.id, 'Hikes?');
  mail.enqueue(device, room.id, 'Scout trails?', undefined, undefined, [{ id: scout.id, start: 0, length: 5 }]);
  mail.applyPage(device, { ...sync, contacts: [peer, { ...scout, bot: { ...scout.bot, accessRevision: 'two' } }] });
  mail.applyGroupPage(device, roster('second'));
  const writes = [];
  respond = request => {
    writes.push(request);
    return { status: 409 };
  };
  await assert.rejects(api.submit(device, mail.nextDraft()), { status: 409 });
  mail.markFailed(direct.id, true);
  await assert.rejects(api.submit(device, mail.nextDraft()), { status: 409 });
  assert.deepEqual(writes.map(({ path, body }) => [path, body.accessRevision, body.botAccessRevision]), [
    ['/v1/messages', 'one', undefined], ['/v1/groups', undefined, 'first'],
  ]);
});

test('a bot delivery acknowledgement never represents a human read, and an expired delivery has no outbox retry', () => {
  mail.applyPage(device, botPage);
  const draft = mail.enqueue(device, scout.id, 'Trail conditions?');
  const sent = { ...draft, id: 'message', status: 'saved' };
  mail.accepted(device, sent);
  const latest = () => mail.messageWindow(scout.id, { before: 50, after: 0 }).messages.at(-1);
  for (const message of [latest(), { ...latest(), status: 'sent' }]) {
    assert.equal(botDelivery(scout, message), 'Sent');
    assert.deepEqual(inboxReceipt(scout, message, account.id),
      { status: 'sent', label: 'Sent', doubleCheck: false });
  }
  mail.applyPage(device, { ...botPage, messages: [{ ...sent, status: 'delivered' }] });
  assert.equal(botDelivery(scout, latest()), 'Delivered');
  assert.deepEqual(inboxReceipt(scout, latest(), account.id),
    { status: 'delivered', label: 'Delivered', doubleCheck: true });
  mail.applyPage(device, { ...botPage, messages: [{ ...sent, status: 'read', readAt: 100 }] });
  assert.equal(latest().status, 'delivered');
  assert.equal(latest().readAt, undefined);
  const expired = mail.enqueue(device, scout.id, 'How long is the trail?');
  mail.applyPage(device, { ...botPage, messages: [{ ...expired, id: 'expired', status: 'failed' }] });
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(latest().submissionId, undefined);
  assert.match(botDelivery(scout, latest()), /expired/);
});

test('incoming mentions trust only valid ranges in the current conversation and group roster', () => {
  const range = { id: account.id, start: 0, length: 2 };
  const incoming = { ...received, body: 'Me', mentions: [range] };
  mail.applyPage(device, { ...page, cursor: 2, messages: [
    incoming,
    { ...incoming, id: 'overlap', mentions: [range, range] },
    { ...incoming, id: 'url', body: 'https://example.com', mentions: [{ ...range, length: 19 }] },
    { ...incoming, id: 'markup', body: '**Me**', mentions: [{ ...range, length: 6 }] },
    { ...incoming, id: 'forward', forwardedFrom: 'Other' },
    { ...incoming, id: 'outside', mentions: [{ ...range, id: 'outside' }] },
  ] });
  assert.deepEqual(thread().filter(m => m.mentions), [incoming]);
  mail.applyGroupPage(device, { ...groupPage, messages: [
    { ...incoming, recipient: room.id },
    { ...incoming, id: 'foreign', recipient: room.id, mentions: [{ ...range, id: 'foreign' }] },
  ] });
  const group = mail.messageWindow(room.id, { before: 10, after: 0 }).messages;
  assert.deepEqual(group.map(m => m.mentions), [[range], undefined]);
  assert.deepEqual(group.map(m => m.body), ['Me', 'Me']);
});

test('a PNG acknowledged as a still loads the actual delivered bytes after a direct or group send', async () => {
  mail.applyPage(device, { ...page, canSendImages: true, canSendPngPhotos: true });
  mail.applyGroupPage(device, groupPage);
  const png = { ...photo, jpeg: 'iVBORw0KGgo=' };
  for (const recipient of [peer.id, room.id]) {
    const draft = mail.enqueue(device, recipient, '', undefined, png);
    assert.equal(await mail.loadImage(draft, assert.fail), 'data:image/png;base64,' + png.jpeg);
    const saved = { ...draft, id: 'committed', status: 'sent' };
    if (recipient === peer.id) mail.accepted(device, saved);
    else mail.applyGroupPage(device, { ...groupPage, messages: [saved], cursor: 8 });
    const delivered = 'data:image/jpeg;base64,' + photo.jpeg;
    assert.equal(await mail.loadImage(saved, async () => photo), delivered);
    assert.equal(await mail.loadImage(saved, assert.fail), delivered);
  }
});

test('discard removes only a failed local submission, even with a stale confirmation', () => {
  mail.applyPage(device, { ...page, messages: [], canSendImages: true });
  mail.applyGroupPage(device, groupPage);
  const [cover, other] = mail.enqueuePhotos(device, room.id, '', undefined, [photo, photo]);
  mail.markFailed(cover.id, true);
  const failed = { ...cover, status: 'failed' };
  assert.equal(mail.discardFailed(device, { ...failed, recipient: peer.id }), false);
  mail.markFailed(cover.id, false);
  assert.equal(mail.discardFailed(device, failed), false);
  mail.markFailed(cover.id, true);
  assert.equal(mail.discardFailed(device, failed), true);
  assert.equal(mail.discardFailed(device, failed), false);
  assert.equal(mail.nextDraft().id, other.id);
  assert.ok(!mail.messageWindow(room.id, { before: 10, after: 0 }).messages.some(m => m.id === cover.id));

  const text = mail.enqueue(device, peer.id, 'Waiting for confirmation');
  mail.markFailed(text.id, true);
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...text, id: 'accepted', status: 'sent' }] });
  assert.equal(mail.discardFailed(device, { ...text, status: 'failed' }), false);
  assert.equal(thread().at(-1).id, 'accepted');
});

test('queued group mentions survive reopening, trimmed UTF-16 offsets and a canceled album cover', async () => {
  mail.applyPage(device, { ...page, messages: [], supportsMentions: true, canSendImages: true });
  mail.applyGroupPage(device, groupPage);
  const [cover, next] = mail.enqueuePhotos(device, room.id, '  👋 Peer  ', undefined, [photo, photo],
    [{ id: peer.id, start: 5, length: 4 }]);
  assert.equal(next.mentions, undefined);
  mail.discardUpload(device, cover);
  let reopened;
  const hooks = installMocks();
  try { reopened = await import('../mailbox.ts?mention-restart'); } finally { hooks.deregister(); }
  const ranges = [{ id: peer.id, start: 3, length: 4 }];
  respond = ({ path, body }) => {
    assert.equal(path, '/v1/groups');
    assert.equal(body.submissionId, next.id);
    assert.equal(body.body, '👋 Peer');
    assert.deepEqual(body.mentions, ranges);
    return { status: 200, body: { message: { ...next, body: body.body, mentions: body.mentions, status: 'sent' } } };
  };
  const result = await api.submit(device, reopened.nextDraft());
  reopened.accepted(device, result.message);
  assert.deepEqual(reopened.messageWindow(room.id, { before: 10, after: 0 }).messages[0].mentions, ranges);
  assert.equal(reopened.nextDraft(), undefined);
});

test('a metadata-only edit can add or remove a mention without changing the visible name', async () => {
  capabilities = true;
  const sync = { ...page, messages: [], supportsMentions: true, canEdit: true };
  mail.applyPage(device, sync);
  const sent = { ...received, sender: account.id, recipient: peer.id, id: 'mine', body: 'Peer', status: 'sent' };
  mail.accepted(device, sent);
  const edits = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: sync };
    if (path !== '/v1/messages/edit') return { status: 200, body: { ok: true } };
    edits.push(body);
    return { status: 200, body: { message: { ...sent, mentions: body.mentions, editedAt: edits.length } } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await chat.editMessage(sent, ' Peer', [{ id: peer.id, start: 1, length: 4 }]);
  const tagged = thread().at(-1);
  assert.deepEqual(tagged.mentions, [{ id: peer.id, start: 0, length: 4 }]);
  assert.equal(edits[0].body, 'Peer');
  await chat.editMessage(tagged, 'Peer', []);
  assert.equal(edits[1].expectedEditedAt, 1);
  assert.equal(thread().at(-1).mentions, undefined);
  await setImmediate();
});

test('legacy nodes and participants who left a group degrade to plain words', async () => {
  const mention = [{ id: peer.id, start: 0, length: 4 }];
  const plain = mail.enqueue(device, peer.id, 'Peer', undefined, undefined, mention);
  respond = ({ body }) => {
    assert.equal('mentions' in body, false);
    assert.equal(body.body, 'Peer');
    return { status: 200, body: { message: { ...plain, status: 'sent' } } };
  };
  mail.accepted(device, (await api.submit(device, mail.nextDraft())).message);
  mail.applyPage(device, { ...page, messages: [], supportsMentions: true });
  mail.applyGroupPage(device, groupPage);
  const queued = mail.enqueue(device, room.id, 'Peer', undefined, undefined, mention);
  assert.deepEqual(queued.mentions, mention);
  const solo = { ...room, group: { ...room.group, members: [account], pending: [peer] } };
  mail.applyGroupPage(device, { ...groupPage, groups: [solo], cursor: 8 });
  assert.equal(mail.nextDraft().mentions, undefined);
  assert.equal(mail.nextDraft().body, 'Peer');
});

test('a pin shows only the latest unread incoming message from that chat', () => {
  const photo = { ...received, image: { width: 60, height: 80 } };
  const post = { ...photo, recipient: room.id };
  const preview = (person, message, unread = 1) => pinnedPreview(person, message, unread, account.id);
  assert.deepEqual(preview(peer, photo), { kind: 'photo', message: photo });
  assert.deepEqual(preview(room, post, 3), { kind: 'photo', message: post });
  assert.equal(preview(peer, post), undefined);
  assert.equal(preview(room, photo), undefined);
  assert.equal(preview(peer, photo, 0), undefined);
  assert.deepEqual(preview(peer, received), { kind: 'text', text: 'Hey' });
  assert.equal(preview(peer, received, 0), undefined);
  assert.equal(preview(room, { ...post, sender: account.id, status: 'sent' }), undefined);
  for (const kind of ['video', 'gif']) {
    assert.equal(preview(peer, { ...photo, body: '', image: { ...photo.image, kind } }), undefined);
  }
});

test('typing temporarily covers a pin and restores only content that is still unread', () => {
  const message = { ...received, body: '  **Coffee?**\n\n  ☕️' };
  const preview = (unread, typing) => pinnedPreview(peer, message, unread, account.id, typing);
  assert.deepEqual(preview(1, true), { kind: 'typing' });
  assert.deepEqual(preview(1, false), { kind: 'text', text: 'Coffee? ☕️' });
  assert.deepEqual(preview(0, true), { kind: 'typing' });
  assert.equal(preview(0, false), undefined);
  assert.equal(pinnedPreview({ ...peer, deleted: true }, message, 1, account.id, true), undefined);
  assert.equal(pinnedPreview({ ...peer, saved: true }, message, 1, account.id, true), undefined);
});

test('pins retain their order across restarts and roster changes, and stay with the pairing', async () => {
  mail.applyGroupPage(device, groupPage);
  mail.setPinned(room.id, true);
  mail.setPinned(peer.id, true);
  mail.setPinned(room.id, true);
  const renamed = { ...peer, name: 'New name' };
  const other = { id: 'other', name: 'Other' };
  mail.applyPage(device, { ...page, contacts: [renamed, other], messages: [], cursor: 2 });
  const hooks = installMocks();
  try {
    const { contacts, pinned } = (await import('../mailbox.ts?pins-restart')).snapshot();
    assert.deepEqual(pinned, [room.id, peer.id]);
    const { favorites, remaining } = splitPinned(contacts, pinned);
    assert.deepEqual(favorites.map(p => p.name), [room.name, renamed.name]);
    assert.deepEqual(remaining.map(p => p.id), [other.id]);
  } finally { hooks.deregister(); }

  mail.setPinned(peer.id, false);
  assert.deepEqual(mail.snapshot().pinned, [room.id]);
  mail.setPinned(peer.id, true);
  mail.applyGroupPage(device, { ...groupPage, groups: [], unreadByPeer: {}, cursor: 8 });
  mail.setPinned(room.id, true); // Stale context menu after leaving.
  assert.deepEqual(mail.snapshot().pinned, [peer.id]);
  mail.setPinned(other.id, true);
  mail.applyPage(device, { ...page, contacts: [{ ...peer, deleted: true }, other], messages: [], cursor: 3 });
  assert.deepEqual(mail.snapshot().pinned, [other.id]);
  assert.deepEqual(mail.nextPinChanges().map(change => change.peer), [other.id]);
  await mail.forget();
  await mail.remember({ ...device, account: { id: 'another', name: 'Another' } });
  assert.deepEqual(mail.snapshot().pinned, []);
  assert.deepEqual(mail.nextPinChanges(), []);
});

test('media quality upgrades independently, survives offline relaunch and clears on account change', async () => {
  for (const kind of ['photo', 'video']) {
    for (const suffix of ['', 'Seq', 'Pending']) db.exec(`ALTER TABLE device DROP COLUMN ${kind}Quality${suffix}`);
  }
  const sync = { ...page, messages: [] };
  const remote = (photoQuality, videoQuality, photoQualityAck = 0, videoQualityAck = 0) =>
    ({ ...sync, mediaQuality: { photoQuality, videoQuality, photoQualityAck, videoQualityAck } });
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?media-upgrade');
    const values = store => [store.snapshot().photoQuality, store.snapshot().videoQuality];
    assert.deepEqual(values(upgraded), ['standard', 'standard']);
    assert.equal(upgraded.nextMediaQualityChange(), undefined);
    upgraded.setMediaQuality('photoQuality', 'dataSaver');
    upgraded.setMediaQuality('photoQuality', 'high');
    upgraded.applyPage(device, sync); // An older node can't confirm either edit.
    const reopened = await import('../mailbox.ts?media-offline');
    reopened.applyPage(device, remote('dataSaver', 'dataSaver', 1));
    assert.deepEqual(values(reopened), ['high', 'dataSaver']);
    assert.deepEqual(reopened.nextMediaQualityChange(), { photoQuality: { value: 'high', seq: 2 } });
    reopened.applyPage(device, remote('high', 'dataSaver', 2));
    assert.equal(reopened.nextMediaQualityChange(), undefined);
    assert.equal(reopened.applyPage(device, remote('high', 'dataSaver', 2)), false);
    assert.equal(reopened.applyPage(device, remote('standard', 'high', 2)), true);
    assert.deepEqual(values(reopened), ['standard', 'high']);
    reopened.setMediaQuality('videoQuality', 'dataSaver');
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.deepEqual(values(reopened), ['standard', 'standard']);
    assert.equal(reopened.nextMediaQualityChange(), undefined);
  } finally { hooks.deregister(); }
});

test('media quality waits for node support and retries only until the snapshot acknowledges each edit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  let mediaQuality;
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/media-quality') {
      writes.push(body);
      if (writes.length === 2) mediaQuality = { photoQuality: 'high', videoQuality: 'dataSaver', photoQualityAck: 1, videoQualityAck: 1 };
      throw new Error('Disconnected');
    }
    return { status: 200, body: { ...page, messages: [], mediaQuality } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.setPhotoQuality('high');
  chat.setVideoQuality('dataSaver');
  await setImmediate();
  assert.deepEqual(writes, []);
  mediaQuality = { photoQuality: 'standard', videoQuality: 'standard', photoQualityAck: 0, videoQualityAck: 0 };
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  const change = { photoQuality: { value: 'high', seq: 1 }, videoQuality: { value: 'dataSaver', seq: 1 } };
  assert.deepEqual(writes, [change, change]);
  assert.equal(mail.nextMediaQualityChange(), undefined);
});

test('Pepper News waits for the account, preserves offline choices across upgrades and isolates sign-ins', async () => {
  db.exec(`ALTER TABLE device DROP COLUMN newsSubscribed;
    ALTER TABLE device DROP COLUMN newsSeq;
    ALTER TABLE device DROP COLUMN newsPending;
    ALTER TABLE device DROP COLUMN newsReadThrough;`);
  const sync = { ...page, messages: [] };
  const update = (subscribed, readThrough, ack) => ({ ...sync, news: { subscribed, readThrough, ack } });
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?news-upgrade');
    upgraded.applyPage(device, sync);
    assert.equal(upgraded.snapshot().news, undefined);
    assert.equal(upgraded.applyPage(device, update(false, 2, 0)), true);
    assert.deepEqual(upgraded.snapshot().news, { subscribed: false, readThrough: 2 });
    assert.equal(upgraded.readNews(3), false);
    upgraded.setNewsSubscribed(true);
    upgraded.readNews(7);
    upgraded.readNews(6);
    upgraded.setNewsSubscribed(false);
    upgraded.applyPage(device, sync);
    const reopened = await import('../mailbox.ts?news-offline');
    reopened.applyPage(device, update(true, 4, 1));
    assert.deepEqual(reopened.snapshot().news, { subscribed: false, readThrough: 7 });
    assert.deepEqual(reopened.nextNewsChange(4), { subscription: { subscribed: false, seq: 2 }, readThrough: 7 });
    assert.equal(reopened.applyPage(device, update(false, 8, 2)), true);
    assert.equal(reopened.nextNewsChange(8), undefined);
    assert.equal(reopened.applyPage(device, update(false, 8, 2)), false);
    assert.equal(reopened.applyPage(device, update(true, 8, 2)), true);
    reopened.setNewsSubscribed(false);
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.equal(reopened.snapshot().news, undefined);
    assert.equal(reopened.nextNewsChange(0), undefined);
  } finally { hooks.deregister(); }
});

test('Pepper News retries an offline read without changing another device’s subscription', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  const news = { subscribed: true, readThrough: 0, ack: 0 };
  mail.applyPage(device, { ...page, messages: [], news });
  mail.readNews(8);
  news.subscribed = false;
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/news') {
      writes.push(body);
      if (writes.length === 2) news.readThrough = body.readThrough;
      throw new Error('Disconnected');
    }
    return { status: 200, body: { ...page, messages: [], news } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(chat.news, undefined); // don't fetch on a stale cached subscription
  await setImmediate();
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.deepEqual(writes, [{ readThrough: 8 }, { readThrough: 8 }]);
  assert.deepEqual(mail.snapshot().news, { subscribed: false, readThrough: 8 });
  assert.equal(mail.nextNewsChange(8), undefined);
});

test('mutes survive mailbox upgrade, offline edits and old nodes without leaking into a new pairing', async () => {
  db.exec(`DROP TRIGGER discard_mutes; DROP TABLE chat_mutes;
    ALTER TABLE device DROP COLUMN muteSeq; ALTER TABLE device DROP COLUMN canMute;`);
  const sync = { ...page, contacts: [peer, scout], messages: [], canBots: true };
  const update = (peers, ack) => ({ ...sync, mutes: { peers, ack } });
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?mute-upgrade');
    assert.equal(upgraded.snapshot().mutedUntil, undefined);
    assert.equal(upgraded.setMutedUntil(peer.id, -1), false);
    upgraded.applyPage(device, update({ scout: -1 }, 0));
    upgraded.applyGroupPage(device, groupPage);
    const until = Date.now() + 3600_000;
    upgraded.setMutedUntil(peer.id, -1);
    upgraded.setMutedUntil(room.id, -1);
    upgraded.setMutedUntil(peer.id, until);
    const reopened = await import('../mailbox.ts?mute-offline');
    assert.deepEqual(reopened.snapshot().mutedUntil, { peer: until, [room.id]: -1, scout: -1 });
    reopened.applyPage(device, sync);
    assert.equal(reopened.snapshot().mutedUntil, undefined);
    assert.equal(reopened.setMutedUntil(peer.id, 0), false);
    // The device went offline while its first write was in flight.
    reopened.applyPage(device, update({ peer: -1, scout: -1 }, 1));
    assert.deepEqual(reopened.nextMuteChanges().map(c => ({ ...c })), [
      { seq: 2, peer: room.id, until: -1 }, { seq: 3, peer: peer.id, until },
    ]);
    reopened.setMutedUntil(peer.id, 0);
    reopened.applyPage(device, update({ peer: until, scout: -1, [room.id]: -1 }, 3));
    assert.deepEqual(reopened.snapshot().mutedUntil, { [room.id]: -1, scout: -1 });
    reopened.applyGroupPage(device, { ...groupPage, groups: [], unreadByPeer: {} });
    assert.equal(reopened.setMutedUntil(room.id, -1), false);
    reopened.saveBotBlock(device, scout.id, true);
    assert.equal(reopened.setMutedUntil(scout.id, until), false);
    assert.deepEqual(reopened.nextMuteChanges().map(c => ({ ...c })), [{ seq: 4, peer: peer.id, until: 0 }]);
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.deepEqual(reopened.mutedUntil(), {});
    assert.deepEqual(reopened.nextMuteChanges(), []);
  } finally { hooks.deregister(); }
});

test('mute edits cannot cross membership changes or mask paired choices after expiring offline', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const update = (peers, scopes) => ({ ...page, contacts: [peer, scout], messages: [], mutes: { peers, scopes, ack: 0 } });
  mail.applyGroupPage(device, groupPage);
  mail.applyPage(device, update({}));
  mail.setMutedUntil(room.id, -1);
  mail.setMutedUntil(peer.id, 2000);
  t.mock.timers.tick(1000);
  const scope = 'a'.repeat(32);
  mail.applyPage(device, update({ peer: -1, scout: -1 }, { [room.id]: scope, scout: scope }));
  assert.deepEqual(mail.mutedUntil(), { peer: -1, scout: -1 });
  assert.deepEqual(mail.nextMuteChanges(), []);
  mail.setMutedUntil(room.id, -1);
  mail.setMutedUntil(scout.id, 0);
  assert.deepEqual(mail.nextMuteChanges(), [
    { peer: room.id, seq: 3, until: -1, scope }, { peer: scout.id, seq: 4, until: 0, scope },
  ]);
  const rotated = 'b'.repeat(32);
  mail.applyPage(device, update({ scout: -1 }, { [room.id]: rotated, scout: rotated }));
  assert.deepEqual(mail.nextMuteChanges(), []);
  assert.deepEqual(mail.mutedUntil(), { scout: -1 });
  assert.throws(() => mail.applyPage(device, update({ peer: Number.MAX_SAFE_INTEGER })), /deadline/);
  assert.throws(() => mail.applyPage(device, update({}, { scout: '' })), /scope/);
  assert.deepEqual(mail.mutedUntil(), { scout: -1 });
});

test('mute sync retries the original deadline and follows a paired edit at an unchanged cursor after a lost reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  const writes = [];
  const until = Date.now() + 60_000;
  const mutes = { peers: {}, ack: 0 };
  const sync = { ...page, messages: [], mutes };
  mail.applyPage(device, sync);
  respond = ({ path, body }) => {
    if (path === '/v1/mutes') {
      writes.push(body);
      if (writes.length === 2) {
        mutes.peers = { peer: until };
        mutes.ack = body.changes[0].seq;
      }
      throw new Error('Disconnected');
    }
    return { status: 200, body: sync };
  };
  const rendered = [];
  observeSync = value => { if (value?.mutedUntil) rendered.push(value.mutedUntil); };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.setMutedUntil(peer.id, until);
  await setImmediate();
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  const change = { changes: [{ peer: peer.id, until, seq: 1 }] };
  assert.deepEqual(writes, [change, change]);
  assert.deepEqual(mail.nextMuteChanges(), []);
  assert.deepEqual(rendered.at(-1), { peer: until });
  mutes.peers = {};
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(rendered.at(-1), {});
  assert.equal(writes.length, 2);
});

test('temporary mutes expire while offline and leave indefinite mutes and unread messages intact', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const until = Date.now() + 1000;
  mail.applyPage(device, { ...page, contacts: [peer, scout], messages: [], mutes: { peers: { peer: until, scout: -1 }, ack: 0 } });
  const rendered = [];
  observeSync = value => { if (value?.mutedUntil) rendered.push(value.mutedUntil); };
  respond = () => { throw new Error('Offline'); };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  t.mock.timers.tick(999);
  assert.deepEqual(mail.mutedUntil(), { peer: until, scout: -1 });
  t.mock.timers.tick(1);
  assert.deepEqual(rendered.at(-1), { scout: -1 });
  assert.deepEqual(mail.mutedUntil(), { scout: -1 });
  assert.equal(mail.nextReceipts()[0].seen, 0);
});

test('pin layout upgrades to circles, keeps the latest offline choice and follows another device independently of order', async () => {
  mail.setPinned(peer.id, true);
  db.exec(`ALTER TABLE device DROP COLUMN pinsAsRows;
    ALTER TABLE device DROP COLUMN pinLayoutSeq;
    ALTER TABLE device DROP COLUMN pinLayoutPending;`);
  const sync = { ...page, messages: [] };
  const update = (rows, ack) => ({ ...sync, pinLayout: { rows, ack } });
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?pin-layout-upgrade');
    assert.equal(upgraded.snapshot().pinsAsRows, false);
    assert.equal(upgraded.nextPinLayoutChange(), undefined);
    upgraded.setPinsAsRows(true);
    upgraded.setPinsAsRows(false);
    upgraded.setPinsAsRows(true);
    upgraded.applyPage(device, sync); // Old node, no layout support yet.
    const reopened = await import('../mailbox.ts?pin-layout-offline');
    reopened.applyPage(device, update(false, 2));
    assert.equal(reopened.snapshot().pinsAsRows, true);
    assert.deepEqual(reopened.nextPinLayoutChange(), { rows: true, seq: 3 });
    reopened.applyPage(device, update(true, 3));
    assert.equal(reopened.nextPinLayoutChange(), undefined);
    // A paired device changes just the layout at the same history cursor.
    assert.equal(reopened.applyPage(device, update(false, 3)), true);
    assert.equal(reopened.snapshot().pinsAsRows, false);
    assert.deepEqual(reopened.snapshot().pinned, [peer.id]);
    assert.equal(reopened.nextPinChanges().length, 1);
    reopened.setPinsAsRows(true);
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.equal(reopened.snapshot().pinsAsRows, false);
    assert.equal(reopened.nextPinLayoutChange(), undefined);
  } finally { hooks.deregister(); }
});

test('the sync loop waits for pin layout support, retries offline and retires an acknowledged edit after a lost reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  const writes = [];
  let pinLayout;
  respond = ({ path, body }) => {
    if (path === '/v1/pin-layout') {
      writes.push(body);
      if (writes.length === 2) pinLayout = { rows: body.rows, ack: body.seq };
      throw new Error('Disconnected');
    }
    return { status: 200, body: { ...page, messages: [], pinLayout } };
  };
  const rendered = [];
  observeSync = value => { if (value?.pinsAsRows !== undefined) rendered.push(value.pinsAsRows); };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.setPinsAsRows(true);
  await setImmediate();
  assert.equal(rendered.at(-1), true);
  assert.deepEqual(writes, []);
  pinLayout = { rows: false, ack: 0 };
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.deepEqual(writes, [{ rows: true, seq: 1 }, { rows: true, seq: 1 }]);
  assert.equal(mail.nextPinLayoutChange(), undefined);
  assert.ok(rendered.slice(rendered.indexOf(true)).every(Boolean));
  pinLayout = { rows: false, ack: 1 };
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(rendered.at(-1), false);
});

test('forwarding preferences survive offline upgrades and follow the paired account without a new message', async () => {
  db.exec(`ALTER TABLE device DROP COLUMN hideSender;
    ALTER TABLE device DROP COLUMN forwardingSeq;
    ALTER TABLE device DROP COLUMN forwardingPending;`);
  const sync = { ...page, messages: [] };
  const update = (hideSender, ack) => ({ ...sync, forwarding: { hideSender, ack } });
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?forwarding-upgrade');
    assert.equal(upgraded.snapshot().hideSenderByDefault, false);
    assert.equal(upgraded.nextForwardingChange(), undefined);
    assert.equal(upgraded.applyPage(device, update(true, 0)), true);
    assert.equal(upgraded.snapshot().hideSenderByDefault, true);
    upgraded.setHideSenderByDefault(false);
    upgraded.setHideSenderByDefault(true);
    upgraded.applyPage(device, sync); // An older node can't confirm these edits.
    const reopened = await import('../mailbox.ts?forwarding-offline');
    reopened.applyPage(device, update(false, 1));
    assert.equal(reopened.snapshot().hideSenderByDefault, true);
    assert.deepEqual(reopened.nextForwardingChange(), { hideSender: true, seq: 2 });
    reopened.applyPage(device, update(true, 2));
    assert.equal(reopened.nextForwardingChange(), undefined);
    assert.equal(reopened.applyPage(device, update(true, 2)), false);
    assert.equal(reopened.applyPage(device, update(false, 2)), true);
    assert.equal(reopened.snapshot().hideSenderByDefault, false);
    reopened.setHideSenderByDefault(true);
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.equal(reopened.snapshot().hideSenderByDefault, false);
    assert.equal(reopened.nextForwardingChange(), undefined);
  } finally { hooks.deregister(); }
});

test('forwarding retries keep the latest choice visible and stop after a lost response is acknowledged', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  mail.ackReceipts(mail.nextReceipts());
  let forwarding;
  const writes = [];
  respond = ({ path, body }) => {
    if (path === '/v1/forwarding') {
      writes.push(body);
      if (writes.length === 2) forwarding = { hideSender: body.hideSender, ack: body.seq };
      throw new Error('Disconnected');
    }
    return { status: 200, body: { ...page, messages: [], forwarding } };
  };
  const rendered = [];
  observeSync = value => { if (value?.hideSenderByDefault !== undefined) rendered.push(value.hideSenderByDefault); };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.setHideSenderByDefault(true);
  await setImmediate();
  assert.equal(rendered.at(-1), true);
  assert.deepEqual(writes, []);
  forwarding = { hideSender: false, ack: 0 };
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.deepEqual(writes, [{ hideSender: true, seq: 1 }, { hideSender: true, seq: 1 }]);
  assert.equal(mail.nextForwardingChange(), undefined);
  assert.ok(rendered.slice(rendered.indexOf(true)).every(Boolean));
});

test('pre-sync pins import once in local order and respect an unpin on another device', async () => {
  mail.applyGroupPage(device, groupPage);
  db.exec(`DROP TRIGGER discard_pin_changes;
    DROP TABLE pending_pins;
    ALTER TABLE device DROP COLUMN pinSeq;
    INSERT INTO chat_pins(position,peer) VALUES (3,'group:me:trip'), (7,'peer');`);
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?pins-upgrade');
    assert.deepEqual(upgraded.snapshot().pinned, [room.id, peer.id]);
    const changes = upgraded.nextPinChanges();
    assert.deepEqual(changes.map(({ peer, pinned, legacy }) => ({ peer, pinned, legacy })), [
      { peer: room.id, pinned: true, legacy: true },
      { peer: peer.id, pinned: true, legacy: true },
    ]);
    const ack = changes.at(-1).seq;
    upgraded.applyPage(device, { ...page, messages: [], pins: { peers: [peer.id], ack } });
    const reopened = await import('../mailbox.ts?pins-after-import');
    assert.deepEqual(reopened.snapshot().pinned, [peer.id]);
    assert.deepEqual(reopened.nextPinChanges(), []);
    reopened.setPinned(room.id, true);
    assert.deepEqual(reopened.nextPinChanges(), [{ peer: room.id, pinned: true, seq: ack + 1 }]);
  } finally { hooks.deregister(); }
});

test('pins sync before the group roster and replay offline edits over the same message cursor', async () => {
  const update = (peers, ack) => ({ ...page, messages: [], canSaveMessages: true, pins: { peers, ack } });
  const initial = update([peer.id, room.id], 0);
  assert.equal(mail.applyPage(device, initial), true);
  mail.applyGroupPage(device, groupPage);
  assert.deepEqual(mail.snapshot().pinned, [peer.id, room.id]);

  mail.setPinned(peer.id, false);
  mail.setPinned(account.id, true);
  mail.setPinned(peer.id, true);
  mail.applyPage(device, { ...page, messages: [], canSaveMessages: true }); // Older node.
  const hooks = installMocks();
  try {
    const reopened = await import('../mailbox.ts?pins-offline');
    assert.deepEqual(reopened.nextPinChanges(), [
      { peer: peer.id, pinned: false, seq: 1 },
      { peer: account.id, pinned: true, seq: 2 },
      { peer: peer.id, pinned: true, seq: 3 },
    ]);
    reopened.applyPage(device, initial);
    assert.deepEqual(reopened.snapshot().pinned, [room.id, account.id, peer.id]);
    // A second device removed the group while this device was offline.
    const partiallyAcked = update([], 1);
    assert.throws(() => reopened.applyPage(device, {
      ...partiallyAcked, messages: [{ ...received, recipient: room.id }],
    }), /Invalid direct message/);
    assert.equal(reopened.nextPinChanges().length, 3);
    assert.deepEqual(reopened.snapshot().pinned, [room.id, account.id, peer.id]);
    reopened.applyPage(device, partiallyAcked);
    assert.deepEqual(reopened.snapshot().pinned, [account.id, peer.id]);
    assert.deepEqual(reopened.nextPinChanges().map(change => change.seq), [2, 3]);
    const synced = update([account.id, peer.id], 3);
    reopened.applyPage(device, synced);
    assert.deepEqual(reopened.nextPinChanges(), []);
    const writes = () => db.prepare('SELECT total_changes() AS n').get().n;
    const before = writes();
    assert.equal(reopened.applyPage(device, synced), false);
    assert.equal(writes(), before);
    assert.equal(reopened.applyPage(device, update([peer.id, account.id], 3)), true);
    assert.deepEqual(reopened.snapshot().pinned, [peer.id, account.id]);
  } finally { hooks.deregister(); }
});

test('an offline pin drop survives restart, rebases on a paired device and retires on ack', async () => {
  const initial = [peer.id, room.id, account.id];
  const other = { id: 'other', name: 'Other' };
  const update = (peers, ack) => ({ ...page, contacts: [peer, other], messages: [], canSaveMessages: true,
    canReorderPins: true, pins: { peers, ack } });
  mail.applyGroupPage(device, groupPage);
  mail.applyPage(device, { ...update(initial, 0), canReorderPins: undefined });
  mail.movePin(peer.id, null);
  assert.deepEqual(mail.nextPinChanges(), []);
  assert.equal(mail.applyPage(device, update(initial, 0)), true);
  const hooks = installMocks();
  try {
    const { pinReorderTarget, movePinnedBefore } = await import('../pins.ts');
    const before = pinReorderTarget(initial, peer.id, 1);
    assert.deepEqual(movePinnedBefore(initial, peer.id, before), [room.id, peer.id, account.id]);
    mail.movePin(peer.id, before);
    mail.movePin(peer.id, before); // Same slot, no extra operation.
    const reopened = await import('../mailbox.ts?pins-reorder');
    assert.deepEqual(reopened.snapshot().pinned, [room.id, peer.id, account.id]);
    assert.deepEqual(reopened.nextPinChanges(false), []);
    assert.deepEqual(reopened.nextPinChanges(), [
      { peer: peer.id, pinned: true, seq: 1, move: { before: account.id } },
    ]);
    // A new pin arrived while the device was offline. Keep it in place.
    reopened.applyPage(device, update([other.id, ...initial], 0));
    assert.deepEqual(reopened.snapshot().pinned, [other.id, room.id, peer.id, account.id]);
    const ids = reopened.snapshot().pinned;
    reopened.movePin(room.id, pinReorderTarget(ids, room.id, ids.length - 1));
    reopened.applyPage(device, update(ids, 1));
    assert.deepEqual(reopened.snapshot().pinned, [other.id, peer.id, account.id, room.id]);
    assert.deepEqual(reopened.nextPinChanges(), [
      { peer: room.id, pinned: true, seq: 2, move: { before: null } },
    ]);
    // A remote unpin must win over a stale move, even before its ack.
    reopened.applyPage(device, update([other.id, peer.id, account.id], 1));
    assert.deepEqual(reopened.snapshot().pinned, [other.id, peer.id, account.id]);
    reopened.applyPage(device, update([other.id, peer.id, account.id], 2));
    assert.deepEqual(reopened.nextPinChanges(), []);
  } finally { hooks.deregister(); }
});

test('live direct typing covers a missing presence lease only while typing', () => {
  const writing = { connection: 'online', typing: [peer.id] };
  assert.equal(contactOnline(peer, writing), true);
  assert.equal(contactOnline(peer, { ...writing, connection: 'offline' }), false);
  assert.equal(contactOnline(peer, { connection: 'online', typing: [], online: [] }), false);
  assert.equal(contactOnline(peer, { connection: 'online', typing: [], online: [peer.id] }), true);
  assert.equal(contactOnline({ ...peer, group: {} }, writing), false);
  assert.equal(contactOnline({ ...peer, deleted: true }, writing), false);
});

test('Back saves the final composer text once and an immediate send cannot revive a pending edit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hooks = installMocks();
  try {
    const { useDraftWriter } = await import('../useDraftWriter.ts');
    const writes = [];
    const writer = useDraftWriter(peer.id, (id, draft) => writes.push([id, draft.body]));
    writer.edit({ body: 'What' });
    writer.edit({ body: 'What’s the weather?' });
    assert.deepEqual(writes, []);
    writer.flush();
    writer.edit({ body: 'What’s the weather today?' });
    writer.commit({ body: '' });
    t.mock.timers.tick(1000);
    assert.deepEqual(writes, [[peer.id, 'What’s the weather?'], [peer.id, '']]);
  } finally { hooks.deregister(); }
});

test('composer storage upgrades and survives offline edits, retries and clears without entering the outbox', async () => {
  db.exec(`DROP TRIGGER discard_composer_drafts;
    DROP TABLE composer_drafts;
    ALTER TABLE device DROP COLUMN draftSeq;
    ALTER TABLE device DROP COLUMN draftRevision;`);
  const hooks = installMocks();
  try {
    const updated = await import('../mailbox.ts?composer-upgrade');
    assert.deepEqual(updated.snapshot().composerDrafts, {});
    const draft = { body: '👋 Peer ', mentions: [{ id: peer.id, start: 3, length: 4 }], reply: { sender: peer.id, id: '1' } };
    updated.saveComposerDraft(peer.id, { ...draft, attachment: 'private/path', reply: received });
    const offline = await import('../mailbox.ts?composer-offline');
    assert.deepEqual(offline.snapshot().composerDrafts, { [peer.id]: draft });
    const write = offline.nextComposerSync(0);
    assert.deepEqual(write, { after: 0, changes: [{ peer: peer.id, seq: 1, ...draft }] });
    assert.deepEqual(offline.nextComposerSync(1), write);
    assert.equal(offline.nextDraft(), undefined);
    offline.saveComposerDraft(peer.id, { body: '' });
    offline.applyComposerSync(write, { revision: 1, ack: 1, changes: [{ peer: peer.id, ...draft }], more: false });
    assert.deepEqual(offline.snapshot().composerDrafts, {});
    const clear = offline.nextComposerSync(1);
    assert.deepEqual(clear, { after: 1, changes: [{ peer: peer.id, seq: 2, body: '' }] });
    offline.applyComposerSync(clear, { revision: 2, ack: 2, changes: [{ peer: peer.id, body: '' }], more: false });
    assert.equal(offline.nextComposerSync(2), undefined);
    const oversized = { body: '👋'.repeat(5000) };
    offline.saveComposerDraft(peer.id, oversized);
    assert.deepEqual(offline.snapshot().composerDrafts[peer.id], oversized);
    assert.equal(offline.nextComposerSync(2), undefined);
    await offline.forget();
    await offline.remember({ ...device, account: peer });
    assert.deepEqual(offline.snapshot().composerDrafts, {});
    assert.equal(offline.nextComposerSync(0), undefined);
  } finally { hooks.deregister(); }
});

test('a restored draft keeps its local preview dismissal through reply changes here and on another device', async () => {
  const draft = { body: href };
  mail.saveComposerDraft(peer.id, draft);
  mail.dismissDraftPreview(device, peer.id, href);
  const hooks = installMocks();
  try {
    const restored = await import('../mailbox.ts?dismissed-reply');
    const reply = { sender: peer.id, id: received.id };
    restored.saveComposerDraft(peer.id, { ...draft, reply });
    assert.ok(restored.draftPreviewDismissed(peer.id, href));
    const write = restored.nextComposerSync(0);
    assert.deepEqual(write.changes, [{ peer: peer.id, seq: 2, ...draft, reply }]);
    restored.applyComposerSync(write, { revision: 1, ack: 2, changes: [], more: false });
    restored.applyComposerSync(restored.nextComposerSync(2), {
      revision: 2, ack: 2, changes: [{ peer: peer.id, ...draft }], more: false,
    });
    assert.deepEqual(restored.composerDrafts()[peer.id], draft);
    assert.ok(restored.draftPreviewDismissed(peer.id, href));
    const productLink = 'https://example.org/product';
    restored.saveComposerDraft(peer.id, { body: productLink });
    assert.equal(restored.draftPreviewDismissed(peer.id, productLink), false);
  } finally { hooks.deregister(); }
});

test('bot UI wakes on a revision-only page, persists an offline selection and cannot cross pairings', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  const bot = { ...peer, bot: { status: 'connected', assigned: true, accessRevision: 'first' } };
  const tab = { id: 'view', viewId: 'sales', title: 'Sales', fallback: 'Overview', surface: 'tab',
    botId: peer.id, botName: peer.name, revision: 1, created: 1, approved: true, canApprove: true,
    unread: false, alerts: false, notify: false, private: false, open: false, blocks: [{ type: 'divider' }] };
  let revision, conversation;
  const calls = [];
  respond = ({ path, body }) => {
    if (path === '/v1/bots/ui') {
      calls.push(body);
      if (body.action === 'select') return { status: 503 };
      return { status: 200, body: { ok: true, revision, views: [tab], selected: revision === 1 ? tab.id : null, ack: 0 } };
    }
    return { status: 200, body: { ...page, contacts: [bot], messages: [], botUiRevision: revision } };
  };
  observeSync = value => { if (value?.ui?.forPeer) conversation = value.ui.forPeer(peer.id); };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(calls, []);
  revision = 0;
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(conversation.selected, undefined);
  revision = 1;
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(conversation.selected.id, tab.id);
  conversation.select();
  await setImmediate();
  const store = mail.botUIStore(device);
  const cached = store.read().get(peer.id);
  assert.deepEqual(JSON.parse(cached).edits, [{ action: 'select', id: null, seq: 1 }]);
  assert.deepEqual(calls.map(c => c.action), ['sync', 'sync', 'select']);
  const active = JSON.parse(cached);
  Object.assign(active.page.views[0], { supportsAppOnly: true, appOnly: true });
  store.save(peer.id, JSON.stringify(active));
  assert.throws(() => mail.enqueueNotificationReply(device, {
    id: '1'.repeat(32), peer: peer.id, text: 'Stale notification',
  }), /Conversation unavailable/);
  unmount();
  unmount = undefined;
  await mail.forget();
  await mail.remember(device);
  store.save(peer.id, cached);
  assert.equal(mail.botUIStore(device).read().size, 0);
});

test('app packs survive tab updates but obey the pairing, peer and eight-pack storage limit', async () => {
  const store = mail.botUIStore(device);
  store.save(peer.id, 'first');
  const text = ' '.repeat(131071) + '🪴' + 'x'.repeat(280000);
  const cache = store.packs;
  cache.write(peer.id, 'first', text);
  store.save(peer.id, 'second');
  assert.equal(cache.read(peer.id, 'first'), text);
  assert.equal(cache.read('other', 'first'), undefined);
  for (let n = 0; n < 8; n++) cache.write(peer.id, 'entry' + n, 'small');
  assert.equal(cache.read(peer.id, 'first'), undefined);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT scope) AS n FROM app_pack_parts').get().n, 8);
  cache.retain(peer.id, new Set(['entry1']));
  assert.equal(cache.read(peer.id, 'entry1'), 'small');
  assert.equal(cache.read(peer.id, 'entry7'), undefined);
  store.save(peer.id);
  assert.equal(cache.read(peer.id, 'entry1'), undefined);
  store.save(peer.id, 'next');
  cache.write(peer.id, 'entry', 'prior');
  await mail.forget();
  await mail.remember(device);
  const current = mail.botUIStore(device);
  assert.equal(current.packs.read(peer.id, 'entry'), undefined);
  current.save(peer.id, 'view');
  current.packs.write(peer.id, 'entry', 'current');
  cache.write(peer.id, 'entry', 'stale');
  cache.retain(peer.id, new Set());
  assert.equal(cache.read(peer.id, 'entry'), undefined);
  assert.equal(current.packs.read(peer.id, 'entry'), 'current');
});

test('a draft from another device appears without a message and a concurrent edit survives refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let revision;
  const calls = [];
  const inFlight = Promise.withResolvers();
  respond = ({ path, body }) => {
    if (path === '/v1/drafts') {
      calls.push(body);
      if (calls.length === 2) return inFlight.promise;
      const change = body.changes[0];
      if (change) revision++;
      return { status: 200, body: { revision, ack: change?.seq ?? 0, more: false,
        changes: [{ peer: peer.id, body: change?.body ?? 'from desktop' }] } };
    }
    return { status: 200, body: { ...page, messages: [], draftRevision: revision } };
  };
  const seen = [];
  observeSync = value => { if (value?.composerDrafts) seen.push(value.composerDrafts[peer.id]?.body); };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(calls, []);
  revision = 1;
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(calls, [{ after: 0, changes: [] }]);
  assert.equal(seen.at(-1), 'from desktop');
  chat.saveComposerDraft(peer.id, { body: 'first' });
  await setImmediate();
  chat.saveComposerDraft(peer.id, { body: 'newer' });
  revision = 2;
  inFlight.resolve({ status: 200, body: { revision, ack: 1, more: false, changes: [{ peer: peer.id, body: 'first' }] } });
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.deepEqual(calls[2], { after: 2, changes: [{ peer: peer.id, seq: 2, body: 'newer' }] });
  assert.ok(seen.slice(seen.indexOf('newer')).every(body => body === 'newer'));
  assert.equal(mail.nextComposerSync(3), undefined);
  assert.equal(mail.nextDraft(), undefined);
});

test('unpinning during a pin request survives the first acknowledgement without flashing the pin back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  const first = Promise.withResolvers();
  const writes = [];
  let pins = { peers: [], ack: 0 };
  respond = ({ path, body }) => {
    if (path === '/v1/pins') {
      writes.push(body.changes);
      const [change] = body.changes;
      pins = { peers: change.pinned ? [change.peer] : [], ack: change.seq };
      return writes.length === 1 ? first.promise : { status: 200, body: { ok: true } };
    }
    return { status: 200, body: { ...page, messages: [], pins } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.setPinned(peer.id, true);
  await setImmediate();
  assert.equal(writes.length, 1);
  const rendered = [];
  observeSync = value => { if (value?.pinned) rendered.push(value.pinned); };
  chat.setPinned(peer.id, false);
  first.resolve({ status: 200, body: { ok: true } });
  await setImmediate();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(0);
    await setImmediate();
  }
  assert.deepEqual(writes, [
    [{ peer: peer.id, pinned: true, seq: 1 }],
    [{ peer: peer.id, pinned: false, seq: 2 }],
  ]);
  assert.ok(rendered.length && rendered.every(list => list.length === 0));
  assert.deepEqual(mail.nextPinChanges(), []);
});

test('profile presence prefers live activity and forgets untrusted, missing or stale observations', async t => {
  const { useProfilePresence } = await import('../useProfilePresence.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let lastSeenMinutes = { peer: 2, stranger: 10, me: 15 };
  respond = () => ({ status: 200, body: { ...page, messages: [], online: [], lastSeenMinutes } });
  const chat = { ...useMailbox(device, assert.fail, () => {}, {}), connection: 'online' };
  const status = (person = peer, override) => useProfilePresence(person, { ...chat, ...override });
  const member = (person = peer, override) => useProfilePresence(person, { ...chat, ...override }, 'member');
  await setImmediate();
  assert.deepEqual(status(), { online: false, label: 'Last seen 2 minutes ago' });
  assert.deepEqual(member(), status());
  assert.deepEqual(member(peer, { online: [peer.id] }), { online: true, label: 'Online' });
  assert.deepEqual(status(peer, { typing: [peer.id] }), { online: true, label: 'Online' });
  for (const connection of ['offline', 'connecting', 'demo', 'revoked']) {
    const label = connection === 'demo' || connection === 'revoked' ? null : 'Status unavailable';
    assert.deepEqual(status(peer, { connection, online: [peer.id], typing: [peer.id] }), { online: false, label });
    assert.equal(member(peer, { connection, online: [peer.id] }).label, null);
  }
  for (const person of [account, { id: 'stranger' }, { ...peer, group: {} }, { ...peer, saved: true }, { ...peer, deleted: true }]) {
    assert.equal(status(person, { online: [person.id] }).label, null);
    assert.equal(member(person, { online: [person.id] }).label, null);
    assert.equal(status(person, { connection: 'offline' }).label, null);
  }
  const unknown = 'Last seen unavailable';
  for (const [value, expected] of [
    [undefined, unknown], [{ peer: 0 }, 'Last seen just now'], [{ peer: '2' }, unknown],
    [{ peer: 1440 }, unknown], [{ peer: 61 }, 'Last seen 1 hour ago'],
  ]) {
    lastSeenMinutes = value;
    t.mock.timers.tick(1200);
    await setImmediate();
    assert.equal(status().label, expected);
    assert.equal(member().label, expected === unknown ? null : expected);
  }
});

test('a stalled sync expires live presence and nearly day-old ages before recent observations', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  nativeTransfer = { transferWatchdogMs: 95_000 }; // Windows can still be waiting after a minute.
  mail.ackReceipts(mail.nextReceipts());
  const contacts = [peer, { id: 'old', name: 'Old' }, { id: 'live', name: 'Live' }];
  const snapshot = { ...page, messages: [], contacts, online: ['live'], lastSeenMinutes: { peer: 61, old: 1439 } };
  const stalled = Promise.withResolvers();
  const pages = [{ status: 200, body: snapshot }, stalled.promise];
  respond = ({ path }) => path === '/v1/presence' ? { status: 200 } : pages.shift();
  let online;
  observeSync = (value, previous) => {
    if (Array.isArray(value) && (value.includes('live') || previous.includes('live'))) online = value;
  };
  const { lastSeen } = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(online, ['live']);
  assert.equal(lastSeen.get('old'), 1439);
  t.mock.timers.tick(16_000);
  await setImmediate();
  assert.deepEqual(online, []);
  assert.equal(lastSeen.get('old'), undefined);
  assert.equal(lastSeen.get(peer.id), 61);
  t.mock.timers.tick(43_999);
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), 61);
  t.mock.timers.tick(1);
  assert.equal(lastSeen.get(peer.id), undefined);
  stalled.resolve({ status: 200, body: snapshot });
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), 61);
  pages.push({ status: 503 });
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), undefined);
});

test('resume ignores stale presence and restores last seen before history catches up', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let change;
  t.mock.method(AppState, 'addEventListener', (_, fn) => {
    change = fn;
    return { remove() {} };
  });
  const old = Promise.withResolvers(), end = Promise.withResolvers();
  const response = (age, more = false) => ({ status: 200, body: {
    ...page, messages: [], online: [], lastSeenMinutes: { peer: age }, more,
  } });
  const pages = [old.promise, response(12, true), end.promise];
  respond = ({ path }) => path === '/v1/presence' ? { status: 200 } : pages.shift();
  const { lastSeen } = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  change('background');
  change('active');
  old.resolve(response(1));
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), undefined);
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), 12);
  end.resolve(response(13));
  await setImmediate();
  assert.equal(lastSeen.get(peer.id), 13);
  change('background');
  assert.equal(lastSeen.get(peer.id), undefined);
});

test('presence follows foreground transitions even when a heartbeat is in flight', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let change, online, release;
  t.mock.method(AppState, 'addEventListener', (_, fn) => {
    change = fn;
    return { remove() {} };
  });
  const sent = [], shown = [];
  observeSync = value => {
    if (Array.isArray(value) && value.includes(peer.id)) shown.push(value);
  };
  respond = async ({ path, body }) => {
    if (path === '/v1/presence') {
      sent.push(body.active);
      if (sent.length === 2) await new Promise(resolve => { release = resolve; });
      return { status: 200 };
    }
    return { status: 200, body: { ...page, messages: [], online } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(sent, []); // older nodes
  online = [peer.id, 'stranger'];
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(shown, [[peer.id]]);
  assert.deepEqual(sent, [true]);
  t.mock.timers.tick(12_000);
  await setImmediate();
  change('background');
  release();
  await setImmediate();
  t.mock.timers.tick(40_000);
  await setImmediate();
  assert.deepEqual(sent, [true, true, false]);
  change('active');
  await setImmediate();
  assert.deepEqual(sent, [true, true, false, true]);
});

test('a bot typing lease updates a pin without changing presence or publishing our own typing', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  mail.applyPage(device, botPage);
  mail.ackReceipts(mail.nextReceipts());
  const shown = [], writes = [];
  observeSync = (value, previous) => {
    if (Array.isArray(value) && (value.includes(scout.id) || previous.includes(scout.id))) shown.push(value);
  };
  respond = ({ path, body }) => {
    if (path === '/v1/activity') writes.push(body);
    return { status: 200, body: {
      ...botPage, wakeRevision: 1, typing: [scout.id], typingRemainingMs: { [scout.id]: 1800 },
    } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {}, false, () => new Promise(() => {}), true);
  await setImmediate();
  chat.setTyping(scout.id, true);
  await setImmediate();
  assert.deepEqual(writes, []);
  assert.deepEqual(shown, [[scout.id]]);
  const live = { connection: 'online', typing: shown[0] };
  assert.equal(contactOnline(scout, live), false);
  assert.equal(contactTyping(scout, live), true);
  assert.deepEqual(pinnedPreview(scout, undefined, 0, account.id, contactTyping(scout, live)), { kind: 'typing' });
  for (const patch of [{ status: 'offline' }, { status: 'paused' }, { assigned: false }, { blocked: true }]) {
    assert.equal(contactTyping({ ...scout, bot: { ...scout.bot, ...patch } }, live), false);
  }
  assert.equal(contactTyping(scout, { ...live, connection: 'offline' }), false);
  t.mock.timers.tick(1800);
  assert.deepEqual(shown, [[scout.id], []]);
});

test('a bot typing alongside a group member has a separate name and lease from its direct chat', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  const seat = { ...scout, name: 'Trip guide' };
  const group = { ...room, group: { ...room.group, members: [account, seat, peer] } };
  const direct = { ...botPage, canGroups: true, wakeRevision: 1,
    typing: [scout.id], typingRemainingMs: { [scout.id]: 900 } };
  const groups = { ...groupPage, groups: [group], typing: [room.id], typingRemainingMs: { [room.id]: 1800 },
    groupTypingRemainingMs: { [room.id]: { [peer.id]: 600, [seat.id]: 1800 } } };
  mail.applyPage(device, direct);
  mail.ackReceipts(mail.nextReceipts());
  let typing = [], members = {};
  observeSync = (value, previous) => {
    if (Array.isArray(value) && [value, previous].some(ids => ids.includes(room.id) || ids.includes(scout.id))) typing = value;
    if (Array.isArray(value?.[room.id]) || Array.isArray(previous?.[room.id])) members = value;
  };
  respond = ({ path }) => ({ status: 200, body: path === '/v1/groups' ? groups : direct });
  useMailbox(device, assert.fail, () => {}, {}, false, () => new Promise(() => {}), true);
  await setImmediate();
  const writing = person => contactTyping(person, { connection: 'online', typing });
  const indicator = () => typingHeads(group, account.id, members[room.id]);
  assert.equal(writing(group), true);
  assert.equal(writing(scout), true);
  assert.equal(writing(peer), false);
  assert.equal(typingHeads(scout, account.id).label, 'Scout is typing');
  assert.equal(indicator().label, 'Trip guide and Peer are typing');
  assert.deepEqual(indicator().heads.map(h => h.person.id), [seat.id, peer.id]);
  t.mock.timers.tick(600);
  assert.equal(indicator().label, 'Trip guide is typing');
  t.mock.timers.tick(300);
  assert.equal(writing(scout), false);
  assert.equal(writing(group), true);
  t.mock.timers.tick(900);
  assert.equal(writing(group), false);
  assert.deepEqual(members, {});
});

test('a slow or failing group read cannot delay, clear or extend a desktop direct typing hint', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  mail.ackReceipts(mail.nextReceipts());
  const groups = Promise.withResolvers();
  const shown = [];
  observeSync = (value, previous) => {
    if (Array.isArray(value) && (value.includes(peer.id) || previous.includes(peer.id))) shown.push(value);
  };
  respond = ({ path }) => path === '/v1/groups' ? groups.promise : { status: 200, body: {
    ...page, messages: [], canGroups: true, wakeRevision: 1,
    typing: [peer.id], typingRemainingMs: { [peer.id]: 1800 },
  } };
  useMailbox(device, assert.fail, () => {}, {}, false, () => new Promise(() => {}), true);
  await setImmediate();
  assert.deepEqual(shown, [[peer.id]]);
  t.mock.timers.tick(1200);
  groups.resolve({ status: 503 });
  await setImmediate();
  assert.deepEqual(shown, [[peer.id]]);
  t.mock.timers.tick(600);
  assert.deepEqual(shown, [[peer.id], []]);
});

test('desktop presence ignores brief focus, survives quick switches and drops immediately on inactivity', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shown = [];
  observeSync = value => shown.push(value);
  let change, detached = false;
  assert.equal(useDesktopPresence(listener => {
    change = listener;
    return () => { detached = true; };
  }), false);
  change('focused');
  t.mock.timers.tick(999);
  change('blurred');
  t.mock.timers.tick(5_000);
  assert.deepEqual(shown, []);
  change('focused');
  t.mock.timers.tick(900);
  change('focused');
  t.mock.timers.tick(100);
  assert.deepEqual(shown, [true]);
  change('blurred');
  t.mock.timers.tick(4_999);
  change('focused');
  t.mock.timers.tick(6_000);
  assert.deepEqual(shown, [true]);
  change('blurred');
  t.mock.timers.tick(4_999);
  change('blurred');
  assert.deepEqual(shown, [true]);
  t.mock.timers.tick(1);
  assert.deepEqual(shown, [true, false]);
  change('focused');
  t.mock.timers.tick(1_000);
  change('blurred');
  change('inactive');
  assert.deepEqual(shown, [true, false, true, false]);
  change('focused');
  unmount();
  unmount = undefined;
  t.mock.timers.tick(6_000);
  assert.ok(detached);
  assert.deepEqual(shown, [true, false, true, false]);
});

test('desktop presence serializes refocus behind a failed withdrawal and bounds retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const withdrawal = Promise.withResolvers();
  respond = ({ body }) => {
    sent.push(body.active);
    if (sent.length === 2) return withdrawal.promise;
    return { status: body.active ? 200 : 503 };
  };
  const lease = foregroundLease(device, true);
  lease.enable(false);
  t.mock.timers.tick(10_000);
  assert.deepEqual(sent, []);
  lease.enable(true);
  t.mock.timers.tick(1_000);
  lease.focus(true);
  await setImmediate();
  t.mock.timers.tick(1_000);
  lease.focus(false);
  lease.focus(true);
  await setImmediate();
  assert.deepEqual(sent, [true, false]);
  withdrawal.resolve({ status: 503 });
  await setImmediate();
  t.mock.timers.tick(6_000);
  await setImmediate();
  assert.deepEqual(sent, [true, false, true]);
  lease.focus(false);
  await setImmediate();
  for (const elapsed of [1_000, 3_000, 60_000]) {
    lease.enable(true);
    t.mock.timers.tick(elapsed);
    await setImmediate();
  }
  assert.deepEqual(sent, [true, false, true, false, false, false]);
});

test('a background desktop sync clears a previous presence lease once without going online', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  let syncs = 0;
  const sent = [];
  respond = ({ path, body }) => {
    if (path === '/v1/presence') sent.push(body.active);
    if (path.startsWith('/v1/sync?')) syncs++;
    return { status: 200, body: { ...page, messages: [], online: [] } };
  };
  useMailbox(device, assert.fail, () => {}, {}, false, async () => false, false);
  await setImmediate();
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.ok(syncs >= 2);
  assert.deepEqual(sent, [false]);
});

test('reaction changes and clears reach a session without a push route or an unread count change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  const sender = 'a'.repeat(64);
  const dm = { entry: 1, sender, peer: sender, emoji: '🔥' };
  const group = { entry: 2, sender, peer: 'group:' + sender + ':00000000-0000-4000-a000-000000000000', emoji: '👍' };
  const windows = [];
  observeSync = value => {
    if (value?.reactionAlerts) windows.push(value.reactionAlerts);
  };
  let reactionAlerts = [dm];
  respond = () => ({ status: 200, body: {
    ...page, messages: [], canSyncInbox: true, unreadCount: 0, unreadByPeer: {}, reactionAlerts,
  } });
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  for (reactionAlerts of [[dm, group], [group], []]) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  assert.deepEqual(windows, [[dm], [dm, group], [group], []]);
});

test('a group read on another device between syncs never publishes a stale badge or alert window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  mail.applyGroupPage(device, groupPage);
  const totals = [], revisions = [];
  observeSync = value => {
    if (typeof value === 'number') totals.push(value);
    if (value?.inbox) revisions.push(value.inbox.revision);
  };
  let attempts = 0;
  respond = ({ path }) => {
    if (path === '/v1/groups') return { status: 200, body: { ...groupPage, unreadByPeer: {} } };
    const stale = ++attempts < 3;
    return { status: 200, body: {
      ...page, messages: [], canGroups: true, canSyncInbox: true, unreadByPeer: {}, unreadCount: stale ? 1 : 0,
      inbox: { scope: 'a'.repeat(32), revision: stale ? 1 : 2, active: stale ? ['b'.repeat(32)] : [] },
    } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(attempts, 2); // One immediate retry, then wait for the ordinary poll.
  assert.deepEqual(totals, []);
  assert.deepEqual(revisions, []);
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(totals, [0]);
  assert.deepEqual(revisions, [2]);
});

test('a visible read is sent ahead of delivery backlogs on both this and other conversations', () => {
  const messages = Array.from({ length: 110 }, (_, i) => ({ ...received, id: 'm' + i }));
  mail.applyPage(device, { ...page, messages, cursor: 111 });
  mail.applyGroupPage(device, { ...groupPage, messages: messages.map(m => ({ ...m, recipient: room.id })) });
  for (const id of [peer.id, room.id]) {
    mail.markRead(id, ['m109']);
    const batch = mail.nextReceipts();
    assert.equal(batch[0].peer, id);
    assert.equal(batch[0].id, 'm109');
    assert.equal(batch[0].seen, 1);
    assert.equal(batch.length, 100);
    mail.ackReceipts(batch);
  }
});

test('a new connection ranks below pins until a newer chat takes its place, without a message or badge', async () => {
  const hooks = installMocks();
  try {
    const { inboxChats } = await import('../../desktop/shared/chatOrder.ts');
    const { withNews, newsRowKey } = await import('../../desktop/shared/news.ts');
    const pins = ['two', 'one'];
    const contacts = [peer, { id: 'one', name: 'A' }, { id: 'two', name: 'B' },
      { id: 'new', name: 'Zoe', connectedAt: 10 }];
    const sync = { ...page, contacts, messages: [] };
    const unread = mail.unreadState().unreadCount;
    mail.applyPage(device, sync);
    mail.applyPage(device, sync);
    const cached = await import('../mailbox.ts?new-connection');
    const state = cached.snapshot();
    const { rows, latest } = chatRecents(state.contacts, state.messages, account.id);
    assert.deepEqual(rows.map(p => p.id), ['new', peer.id, 'one', 'two']);
    assert.equal(latest.has('new'), false);
    assert.equal(cached.unreadState().unreadCount, unread);
    const desktop = inboxChats(state.contacts, state.messages, pins, account.id);
    assert.deepEqual(desktop.sorted.map(p => p.id), [...pins, 'new', peer.id]);
    const news = withNews(desktop.remaining, { publishedAt: 5 }, p => inboxActivityAt(p, latest));
    assert.deepEqual(news.map(p => p.id ?? p.key), ['new', newsRowKey, peer.id]);

    cached.applyPage(device, { ...sync, cursor: 2, messages: [{ ...received, id: '2', createdAt: 11 }] });
    const next = cached.snapshot();
    assert.deepEqual(inboxChats(next.contacts, next.messages, pins, account.id).sorted.map(p => p.id),
      [...pins, peer.id, 'new']);
  } finally { hooks.deregister(); }
});

for (const [clock, timestamps] of [
  ['alertAt', { editedAt: 35, alertAt: 40 }],
  ['legacy', { editedAt: 40 }],
]) {
  test(`a notifying bot edit leads the inbox without moving the original post (${clock})`, async () => {
    const report = { ...received, id: 'report', sender: scout.id, recipient: room.id, botAuthorName: scout.name, createdAt: 10 };
    const reply = { ...received, id: 'reply', recipient: room.id, createdAt: 20 };
    const direct = (store, createdAt) => store.applyPage(device, { ...page, cursor: createdAt,
      messages: [{ ...received, id: 'dm-' + createdAt, createdAt }] });
    function inbox(store = mail) {
      const { contacts, messages } = store.snapshot();
      const { rows, latest } = chatRecents(contacts, messages, account.id);
      return { first: rows[0].id, preview: latest.get(room.id) };
    }
    mail.applyGroupPage(device, { ...groupPage, messages: [report, reply] });
    mail.markRead(room.id, [report.id, reply.id]);
    direct(mail, 38);
    mail.applyGroupPage(device, { ...groupPage, cursor: 8, messages: [{ ...report, editedAt: 32 }] });
    const quiet = inbox();
    assert.equal(quiet.first, peer.id);
    assert.equal(quiet.preview.id, reply.id);

    // A node can receive the alert after the bot edited the post. On older
    // nodes the first edit seen for this alert entry is our only clock.
    const sale = { ...report, body: 'New sale', alertEntry: 42, ...timestamps };
    const ids = { [room.id]: [report.id] };
    for (let i = 0; i < 2; i++) {
      mail.applyGroupPage(device, { ...groupPage, cursor: 9, messages: [sale] });
      assert.equal(mail.reconcileUnread(groupPage.unreadByPeer, 1, ids).unreadByPeer[room.id], 1);
      const { first, preview } = inbox();
      assert.equal(first, room.id);
      assert.equal(preview.body, sale.body);
      assert.equal(chatActivityAt(preview), 40);
    }
    const history = mail.messageWindow(room.id, { before: 10, after: 0 }).messages;
    assert.deepEqual(history.map(m => [m.id, m.createdAt]), [[report.id, 10], [reply.id, 20]]);
    const targets = rows => albums.unreadRows(rows, room.id, mail.snapshot().history.pendingReadIds);
    assert.equal(targets([report, reply]).size, 0); // stale rendered copy
    assert.deepEqual(targets(history), new Map([[albums.albumKey(sale), ['report@42']]]));
    assert.equal(mail.markRead(room.id, albums.albumReadIds(sale)), true);
    assert.equal(targets(history).size, 0);
    const hooks = installMocks();
    try {
      const restarted = await import(`../mailbox.ts?bot-inbox-${clock}`);
      assert.equal(restarted.unreadState().unreadCount, 0);
      const { inboxChats } = await import('../../desktop/shared/chatOrder.ts');
      const { contacts, messages } = restarted.snapshot();
      const desktop = inboxChats(contacts, messages, [], account.id);
      assert.equal(desktop.sorted[0].id, room.id);
      assert.equal(desktop.latest.get(room.id).body, sale.body);
      const pinned = inboxChats(contacts, messages, [peer.id], account.id);
      assert.deepEqual(pinned.sorted.map(p => p.id), [peer.id, room.id]);

      direct(restarted, 50);
      restarted.applyGroupPage(device, { ...groupPage, cursor: 10,
        messages: [{ ...sale, body: 'Updated totals', editedAt: 60 }] });
      assert.equal(restarted.reconcileUnread(groupPage.unreadByPeer, 1, ids).unreadCount, 0);
      const { first, preview } = inbox(restarted);
      assert.equal(first, peer.id);
      assert.equal(preview.body, 'Updated totals');
      assert.equal(chatActivityAt(preview), 40);
    } finally { hooks.deregister(); }
  });
}

test('first unread follows transcript order across pages and skips local reads before they sync', () => {
  const messages = Array.from({ length: 170 }, (_, i) => ({ ...received, id: 'm' + i, createdAt: i + 2 }));
  messages[1].createdAt = messages[0].createdAt;
  mail.applyPage(device, { ...page, messages, cursor: 171 });
  const first = () => mail.snapshot().history.firstUnread(peer.id);
  assert.equal(first(), undefined); // Imported history alone is not evidence of unread mail.
  const sync = () => mail.reconcileUnread({ [peer.id]: 3 }, 3, { [peer.id]: ['m169', 'm1', 'm0'] });
  sync();
  assert.deepEqual(first(), { sender: peer.id, id: 'm0' });
  mail.markRead(peer.id, ['m0']);
  sync();
  assert.deepEqual(first(), { sender: peer.id, id: 'm1' });
  mail.applyDeletion(device, messages[1]);
  assert.deepEqual(first(), { sender: peer.id, id: 'm169' });
  mail.reconcileUnread({}, 0);
  assert.equal(first(), undefined);
});

test('first unread resolves the actual group author in transcript order when deliveries arrive out of order', () => {
  const other = { id: 'other', name: 'Other' };
  const group = { ...room, group: { ...room.group, members: [account, peer, other] } };
  const earlier = { ...received, recipient: room.id, sender: other.id };
  const later = { ...received, recipient: room.id, id: '2', createdAt: 2 };
  mail.applyGroupPage(device, { ...groupPage, groups: [group], messages: [later, earlier] });
  mail.reconcileUnread({ [room.id]: 2 }, 2, { [room.id]: ['2', '1'] });
  assert.deepEqual(mail.firstUnread(room.id), { sender: other.id, id: '1' });
  mail.markRead(room.id, ['1']);
  assert.deepEqual(mail.firstUnread(room.id), { sender: peer.id, id: '2' });
});

test('a notifying bot edit reopens only that report and rejects stale exposures and receipts', () => {
  const report = { ...received, recipient: room.id, botAuthorName: 'FV Bot' };
  const ids = { [room.id]: [report.id] };
  const apply = message => {
    mail.applyGroupPage(device, { ...groupPage, cursor: message.editedAt ?? 7, messages: [message] });
    return mail.reconcileUnread(groupPage.unreadByPeer, 1, ids).unreadCount;
  };
  assert.equal(apply(report), 1);
  assert.equal(mail.markRead(room.id, albums.albumReadIds(report)), true);
  const old = mail.nextReceipts();
  const sale = { ...report, body: 'Sale', editedAt: 8, alertEntry: 42 };
  assert.equal(apply(sale), 1);
  assert.equal(mail.markRead(room.id, albums.albumReadIds(report)), false);
  assert.deepEqual(mail.firstUnread(room.id), { sender: report.sender, id: report.id });
  assert.deepEqual(mail.unreadEdits(ids), [sale]);
  assert.equal(mail.markRead(room.id, albums.albumReadIds(sale)), true);
  assert.equal(mail.firstUnread(room.id), undefined);
  mail.ackReceipts(old);
  const pending = mail.nextReceipts();
  assert.equal(pending[0].alertEntry, 42);
  assert.equal(pending[0].id, report.id);
  assert.equal(apply({ ...sale, body: 'Routine refresh', editedAt: 9 }), 0);
  assert.deepEqual(mail.unreadEdits(ids), []);
  const next = { ...sale, body: 'Another sale', editedAt: 10, alertEntry: 44 };
  assert.equal(apply(next), 1);
  assert.equal(mail.markRead(room.id, albums.albumReadIds(sale)), false);
  assert.equal(mail.markRead(room.id, albums.albumReadIds(next)), true);
  mail.ackReceipts(pending);
  assert.equal(mail.nextReceipts()[0].alertEntry, 44);
  assert.equal(apply(next), 0);
});

test('offline reads persist by message and conversation, even across a stale sync and late ACK', async () => {
  const direct = peer.id, group = room.id;
  const second = { ...received, id: '2', createdAt: 2 };
  mail.applyGroupPage(device, { ...groupPage, messages: [received, second].map(m => ({ ...m, recipient: group })) });
  assert.equal(mail.unreadState().unreadCount, undefined); // Catch-up is not a count.
  const counts = { [direct]: 1, [group]: 1 };
  const ids = { [direct]: ['1'], [group]: ['1'] };
  mail.reconcileUnread(counts, 2, ids);
  mail.markRead(group, ['2']); // Already read on another device.
  assert.deepEqual(mail.unreadState(), { unreadCount: 2, unreadByPeer: counts });
  mail.markRead(group, ['1']);
  const expected = { unreadCount: 1, unreadByPeer: { [direct]: 1 } };
  assert.deepEqual(mail.unreadState(), expected);
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?reads');
    assert.deepEqual(offline.unreadState(), expected);
    assert.equal(offline.firstUnread(group), undefined);
    assert.deepEqual(offline.firstUnread(direct), { sender: peer.id, id: '1' });
    assert.equal(offline.markRead(group, ['1']), false);
    while (offline.nextReceipts().length) offline.ackReceipts(offline.nextReceipts());
    assert.deepEqual(offline.reconcileUnread(counts, 2, ids), expected);
    const third = { ...second, id: '3', createdAt: 3, recipient: group };
    offline.applyGroupPage(device, { ...groupPage, cursor: 8, messages: [third] });
    assert.deepEqual(offline.reconcileUnread(counts, 2, { ...ids, [group]: ['3'] }),
      { unreadCount: 2, unreadByPeer: counts });
    offline.applyDeletion(device, third);
    assert.deepEqual(offline.unreadState(), expected);
    assert.deepEqual(offline.reconcileUnread({}, 0), { unreadCount: 0, unreadByPeer: {} });
  } finally { hooks.deregister(); }
});

test('a limited or missing ID window keeps the older unread total without queuing inferred reads', () => {
  mail.applyPage(device, { ...page, cursor: 3, messages: ['2', '3'].map(id => ({ ...received, id })) });
  const counts = { [peer.id]: 2 };
  mail.reconcileUnread(counts, 2, { [peer.id]: ['3'] });
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = writes();
  mail.reconcileUnread(counts, 2, { [peer.id]: ['3'] });
  assert.equal(writes(), before);
  assert.ok(mail.nextReceipts().every(row => !row.seen));
  mail.markRead(peer.id, ['1']);
  assert.equal(mail.unreadState().unreadCount, 2);
  mail.markRead(peer.id, ['2']);
  assert.equal(mail.unreadState().unreadCount, 1);
  mail.ackReceipts(mail.nextReceipts());
  mail.reconcileUnread({ [peer.id]: 1 }, 1);
  mail.markRead(peer.id, ['3']);
  assert.deepEqual(mail.unreadState(), { unreadCount: 0, unreadByPeer: {} });
});

test('a large partial unread snapshot survives out-of-order reads and deletion of both interval boundaries', () => {
  const messages = Array.from({ length: 300 }, (_, i) => ({ ...received, id: 'm' + i }));
  mail.applyPage(device, { ...page, messages, cursor: 301 });
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = writes();
  // Include one out-of-order exact ID, plus one also inside the estimated range.
  mail.reconcileUnread({ [peer.id]: 299 }, 299, { [peer.id]: ['m0', 'm170'] });
  assert.ok(writes() - before < 10, 'the snapshot must not rewrite the backlog');
  mail.markRead(peer.id, ['m1']); // Neither exact nor among the latest 297 other rows.
  assert.equal(mail.unreadState().unreadCount, 299);
  mail.applyDeletion(device, messages[2]);
  mail.applyDeletion(device, messages[299]);
  db.exec('VACUUM');
  mail.applyPage(device, { ...page, cursor: 302, messages: [{ ...received, id: 'later' }] });
  mail.markRead(peer.id, ['later']);
  assert.equal(mail.unreadState().unreadCount, 297);
  assert.deepEqual(mail.firstUnread(peer.id), { sender: peer.id, id: 'm0' });
  mail.markRead(peer.id, ['m0']);
  assert.deepEqual(mail.firstUnread(peer.id), { sender: peer.id, id: 'm3' });
  mail.markRead(peer.id, messages.map(m => m.id));
  assert.deepEqual(mail.unreadState(), { unreadCount: 0, unreadByPeer: {} });
});

test('reaction observations and queued reads survive restart, respect newer entries and reset on logout', async () => {
  const known = { entry: 8, peer: peer.id }, other = { entry: 9, peer: room.id };
  mail.rememberReactionAlerts([known, other]);
  const hooks = installMocks();
  try {
    const offline = await import('../mailbox.ts?alerts');
    assert.ok(offline.queueReactionReads(peer.id));
    assert.equal(offline.queueReactionReads(peer.id), false);
    const next = { ...known, entry: 10 };
    const reopened = await import('../mailbox.ts?alerts2');
    reopened.rememberReactionAlerts([known, other, next]);
    const batch = reopened.nextReactionReads();
    assert.deepEqual(batch, [8]);
    reopened.queueReactionReads(peer.id);
    reopened.ackReactionReads(batch);
    assert.deepEqual(reopened.nextReactionReads(), [10]);
    reopened.rememberReactionAlerts([other, { ...next, peer: other.peer }]);
    assert.deepEqual(reopened.nextReactionReads(), []);
    reopened.queueReactionReads(room.id);
    reopened.reconcileUnread({ [peer.id]: 1 }, 1);
    await reopened.forget();
    await reopened.remember({ ...device, account: peer });
    assert.deepEqual(reopened.nextReactionReads(), []);
    assert.deepEqual(reopened.unreadState(), { unreadCount: undefined, unreadByPeer: {} });
  } finally { hooks.deregister(); }
});

test('offline reads keep the original time through repeated views and late delivery acknowledgements', async t => {
  const first = Date.UTC(2026, 11, 21, 11, 59);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: first });
  const delivered = mail.nextReceipts();
  mail.markRead(peer.id, [received.id]);
  t.mock.timers.tick(120000);
  mail.ackReceipts(delivered);
  mail.markRead(peer.id, [received.id]);
  const sent = [];
  respond = ({ path, body }) => {
    if (path === '/v1/activity') {
      if (body.receipts) sent.push(...body.receipts);
      return { status: 200 };
    }
    return { status: 200, body: { ...page, messages: [], canReadTime: true } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(sent, [{ id: received.id, read: true, readAt: first }]);
  assert.deepEqual(mail.nextReceipts(), []);
});

test('reads survive continuous scrolling off an older page onto an outgoing GIF, scoped to each chat', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const outgoing = Array.from({ length: 201 }, (_, i) => ({
    sender: account.id, recipient: peer.id, status: 'sent', createdAt: i + 2, id: 'sent-' + i, body: '',
    image: { width: 100, height: 80, kind: 'gif' },
  }));
  mail.applyPage(device, { ...page, cursor: 2, messages: outgoing });
  mail.applyGroupPage(device, { ...groupPage, messages: [{ ...received, recipient: room.id }] });
  while (mail.nextReceipts().length) mail.ackReceipts(mail.nextReceipts());
  assert.equal(thread().every(m => m.sender === account.id), true);

  let visible = [received.id];
  assert.deepEqual(mail.pendingReadIds(peer.id, visible), new Set(visible));
  const reads = readWindow(ids => visible.forEach(id => ids.add(id)), ids => mail.markRead(peer.id, ids));
  for (let frame = 0; frame < 32; frame++) {
    if (frame === 10) visible = []; // incoming bubble unmounts during the fling
    reads.scroll();
    t.mock.timers.tick(16);
  }
  const receipts = () => mail.nextReceipts().map(({ peer, id, seen }) => ({ peer, id, seen }));
  assert.deepEqual(receipts(), [{ peer: peer.id, id: received.id, seen: 1 }]);
  assert.equal(mail.pendingReadIds(peer.id, [received.id]).size, 0);
  assert.deepEqual(mail.pendingReadIds(room.id, [received.id]), new Set([received.id]));
  mail.ackReceipts(mail.nextReceipts());
  reads.dispose();
  const group = readWindow(ids => ids.add(received.id), ids => mail.markRead(room.id, ids));
  group.scroll();
  group.dispose(); // navigate back before the next batch
  assert.deepEqual(receipts(), [{ peer: room.id, id: received.id, seen: 1 }]);
});

test('a jump reads only the settled destination and losing focus cancels unobserved rows', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  let row = 'opening';
  const reads = readWindow(ids => ids.add(row), ids => seen.push(...ids));
  reads.schedule();
  reads.jump();
  for (row of ['in between', 'also skipped', 'destination']) {
    reads.scroll();
    t.mock.timers.tick(200);
  }
  t.mock.timers.tick(100);
  row = 'behind overlay';
  reads.schedule();
  reads.dispose();
  t.mock.timers.tick(400);
  assert.deepEqual(seen, ['destination']);
});

test('cached direct and group receipts distinguish destination storage from sender storage', () => {
  const own = { ...received, sender: account.id, recipient: peer.id, createdAt: 2 };
  const statuses = ['saved', 'sent', 'delivered', 'read'];
  const messages = statuses.map(status => ({ ...own, status, id: status }));
  mail.applyPage(device, { ...page, cursor: 2, messages });
  mail.applyGroupPage(device, { ...groupPage, messages: messages.map(m => ({ ...m, recipient: room.id })) });
  const display = peer => mail.messageWindow(peer, { before: 4, after: 0 }).messages.map(receiptFor);
  const sent = { status: 'sent', label: 'Sent', doubleCheck: false };
  const delivered = { status: 'delivered', label: 'Delivered', doubleCheck: true };
  const read = { status: 'read', label: 'Read', doubleCheck: true };
  assert.deepEqual(display(peer.id), [sent, delivered, delivered, read]);
  assert.deepEqual(display(room.id), [sent, sent, delivered, read]);
  assert.deepEqual(thread().slice(1).map(m => m.status), statuses);
});

test('only attachment compatibility failures explain why group members cannot be added', async () => {
  capabilities = true;
  let status = 422;
  respond = ({ path, body }) => {
    if (path === '/v1/groups' && body.action === 'add') return { status };
    if (path === '/v1/activity') return { status: 200 };
    return { status: 200, body: { ...page, messages: [] } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await assert.rejects(chat.groups.add(room.id, [peer.id]), GroupAttachmentError);
  status = 403;
  await assert.rejects(chat.groups.add(room.id, [peer.id]), { status: 403 });
});

test('deletion waits for confirmation, sends only identity and scope, and rejects drafts', async () => {
  capabilities = true;
  const post = { ...received, recipient: room.id };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const calls = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...page, messages: [], canDelete: true } };
    if (path === '/v1/activity' || body.action === 'delivered') return { status: 200, body: { ok: true } };
    calls.push({ path, body });
    return { status: 200, body: { ok: calls.length > 1 } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  await assert.rejects(chat.deleteMessage({ ...received, status: 'queued' }, 'me'));
  await assert.rejects(chat.deleteMessage(received, 'everyone'));
  assert.deepEqual(thread(), [received]);
  await chat.deleteMessage(received, 'me');
  assert.deepEqual(thread(), []);
  assert.ok(mail.locate(room.id, post));
  await chat.deleteMessage(post, 'everyone');
  assert.equal(mail.locate(room.id, post), null);
  const ref = { sender: received.sender, id: received.id };
  assert.deepEqual(calls, [
    { path: '/v1/messages/delete', body: { ...ref, scope: 'everyone' } },
    { path: '/v1/messages/delete', body: { ...ref, scope: 'me' } },
    { path: '/v1/groups', body: { action: 'delete', group: room.id, ...ref, scope: 'everyone' } },
  ]);
});

test('remote group deletion removes cached and in-flight media and quotes, leaving the matching DM alone', async () => {
  const dm = { ...received, image: { width: 12, height: 8 } };
  const post = { ...dm, recipient: room.id };
  const other = { ...post, id: 'late' };
  const ref = { sender: post.sender, id: post.id };
  const reply = { ...received, recipient: room.id, id: 'reply', replyTo: ref, createdAt: 2 };
  mail.applyPage(device, { ...page, messages: [dm] });
  mail.applyGroupPage(device, { ...groupPage, messages: [post, other, reply] });
  assert.notEqual(galleryKey(dm), galleryKey(post));
  const uri = await mail.loadImage(dm, async () => photo);
  await mail.loadImage(post, async () => photo);
  const late = mail.loadImage(other, async () => photo);
  mail.queueReaction(device, room.id, post, '❤️');
  const reaction = mail.nextReaction();
  mail.enqueue(device, room.id, 'Unsent reply', ref);
  const snapshot = mail.snapshot();
  const deletions = [{ ...ref, group: room.id }, { ...ref, group: room.id, id: other.id }];
  assert.equal(mail.applyGroupPage(device, { ...groupPage, cursor: 8, deletions }), true);
  assert.notEqual(mail.snapshot().mediaCache, snapshot.mediaCache);
  assert.equal(mail.finishReaction(reaction, true), false);
  await assert.rejects(late, /unavailable/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM message_images').get().n, 1);
  assert.equal(await mail.loadImage(dm, offline), uri);
  assert.equal(mail.markRead(room.id, [post.id, other.id]), false);
  assert.equal(mail.markRead(peer.id, [dm.id]), true);
  assert.equal(mail.nextDraft().replyTo, undefined);
  mail.applyGroupPage(device, { ...groupPage, cursor: 9, messages: [post, other, reply] });
  assert.deepEqual(mail.gallery(room.id), []);
  const window = mail.messageWindow(room.id, { before: 50, after: 0 });
  assert.deepEqual(window.messages.map(m => [m.body, m.replyTo]), [[reply.body, undefined], ['Unsent reply', undefined]]);
  assert.deepEqual(window.quotes, []);
  assert.deepEqual(thread(), [dm]);
});

test('a deletion before send acknowledgement retires the draft and beats stale pages, edits and previews', () => {
  mail.applyPage(device, { ...page, messages: [], canLinkPreview: true });
  const first = { ...mail.enqueue(device, peer.id, 'https://example.com/'), id: 'first', status: 'sent' };
  mail.accepted(device, first);
  const fetch = mail.nextPreviewFetch();
  const second = { ...mail.enqueue(device, peer.id, 'Lost ack'), id: 'second', status: 'sent' };
  const deletions = [first, second].map(({ sender, id, submissionId }) => ({ sender, id, submissionId }));
  mail.applyPage(device, { ...page, cursor: 2, messages: [], deletions });
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.finishPreviewFetch(fetch, { href: first.body, title: 'Late' }), false);
  mail.accepted(device, second);
  mail.applyEdit(device, first, 'changed', { ...first, body: 'changed', editedAt: 3 });
  mail.applyPage(device, { ...page, cursor: 3, messages: [first, second] });
  assert.deepEqual(thread(), [received]);
  assert.equal(mail.nextPreviewUpdate(), null);
});

test('upgrading a paired mailbox replays both logs once without losing work or repeating receipts', async () => {
  const post = { ...received, recipient: room.id };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  mail.markRead(peer.id, [received.id]);
  while (mail.nextReceipts().length) mail.ackReceipts(mail.nextReceipts());
  const draft = mail.enqueue(device, peer.id, 'Unsent');
  db.exec('DROP TABLE deleted_messages');
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?upgrade');
    assert.deepEqual([upgraded.cursor(), upgraded.groupCursor()], [0, 0]);
    upgraded.applyPage(device, page);
    upgraded.applyGroupPage(device, { ...groupPage, deletions: [{ sender: post.sender, id: post.id, group: room.id }] });
    const reopened = await import('../mailbox.ts?reopen');
    assert.deepEqual([reopened.cursor(), reopened.groupCursor()], [1, 7]);
    assert.equal(reopened.locate(room.id, post), null);
    assert.deepEqual(reopened.nextReceipts(), []);
    assert.equal(reopened.nextDraft().id, draft.id);
    assert.deepEqual(thread(), [received, reopened.nextDraft()]);
  } finally { hooks.deregister(); }
});

test('group reaction retries preserve other votes and never update a matching DM or a departed group', () => {
  const others = ['👍', '👍', '❤️'];
  const post = { ...received, recipient: room.id, reactions: { others } };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const mine = () => mail.messageWindow(room.id, { before: 1, after: 0 }).messages[0];
  mail.queueReaction(device, room.id, post, '👍');
  const pending = mail.nextReaction();
  assert.deepEqual(pending, { peer: room.id, sender: peer.id, id: received.id, emoji: '👍' });
  assert.deepEqual(mine().reactions, { mine: '👍', others });
  mail.queueReaction(device, room.id, post, null);
  assert.equal(mail.finishReaction(pending, true), false);
  mail.finishReaction(mail.nextReaction(), true);
  assert.deepEqual(mine().reactions, { others });
  mail.queueReaction(device, room.id, post, '👍');
  mail.applyGroupPage(device, { ...groupPage, groups: [], unreadByPeer: {} });
  assert.equal(mail.nextReaction(), null);
  assert.equal(mail.finishReaction(pending, true), false);
  assert.deepEqual(thread(), [received]);
});

test('group previews require a local draft and edits or leaving cancel in-flight group actions', () => {
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  const dm = { ...received, sender: account.id, recipient: peer.id, status: 'sent', id: 'same' };
  mail.accepted(device, dm);
  const post = { ...received, recipient: room.id, body: href };
  mail.applyGroupPage(device, { ...groupPage, messages: [post, { ...dm, recipient: room.id, body: href, id: 'old' }] });
  assert.equal(mail.nextPreviewFetch(), null);
  assert.throws(() => mail.removeLinkPreview(device, post));
  const sent = { ...mail.enqueue(device, room.id, href), status: 'sent', id: 'same' };
  mail.applyGroupPage(device, { ...groupPage, cursor: 8, messages: [sent] });
  const job = mail.nextPreviewFetch();
  assert.equal(job.id, sent.id);
  assert.equal(mail.finishPreviewFetch(job, preview), true);
  const upload = mail.nextPreviewUpdate();
  assert.equal(upload.id, sent.id);
  assert.equal(upload.peer, room.id);
  const mine = () => mail.messageWindow(room.id, { before: 1, after: 0 }).messages[0];
  assert.deepEqual(mine().linkPreview, preview);
  mail.removeLinkPreview(device, mine());
  assert.equal(mail.finishPreviewUpdate(upload, true), false);
  const removal = mail.nextPreviewUpdate();
  assert.equal(removal.preview, null);
  assert.equal(removal.id, sent.id);
  mail.applyEdit(device, sent, 'Edited', { ...sent, body: 'Edited', editedAt: 12 });
  assert.equal(mail.finishPreviewUpdate(removal, true), false);
  mail.applyGroupPage(device, { ...groupPage, cursor: 9, messages: [{ ...sent, linkPreview: preview }] });
  assert.equal(mine().body, 'Edited');
  assert.equal(mine().linkPreview, undefined);
  mail.accepted(device, { ...mail.enqueue(device, room.id, href), status: 'sent' });
  const late = mail.nextPreviewFetch();
  mail.applyGroupPage(device, { ...groupPage, cursor: 10, groups: [], unreadByPeer: {} });
  assert.equal(mail.finishPreviewFetch(late, preview), false);
  assert.deepEqual(thread(), [received, dm]);
});

test('a member can reuse a DM ID in a group without mixing inbox, replies, images or read receipts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 123456 });
  const dm = { ...received, image: { width: 12, height: 8 } };
  const post = { ...dm, recipient: room.id, body: 'Group photo', createdAt: 42 };
  const later = { ...post, id: '2', createdAt: 44 };
  mail.applyPage(device, { ...page, messages: [dm], canSendImages: true, canLinkPreview: true });
  mail.ackReceipts(mail.nextReceipts());
  mail.applyGroupPage(device, { ...groupPage, messages: [post, later] });
  const inbox = mail.snapshot();
  assert.deepEqual(inbox.messages, [dm, later]);
  assert.deepEqual(inbox.groupUnreadByPeer, groupPage.unreadByPeer);
  assert.deepEqual(thread(), [dm]);
  assert.deepEqual(mail.gallery(peer.id), [dm]);
  assert.deepEqual(mail.gallery(room.id), [post, later]);
  assert.throws(() => mail.enqueue(device, peer.id, 'Private', later));
  const delivery = mail.nextReceipts();
  assert.deepEqual(delivery.map(row => ({ ...row })), [post, later].map(m => ({ peer: room.id, id: m.id, seen: 0, readAt: null, alertEntry: null })));
  assert.equal(mail.markRead(room.id, [post.id]), true);
  mail.ackReceipts(delivery); // A delayed delivery response cannot erase the newer read.
  assert.deepEqual(mail.nextReceipts().map(row => ({ ...row })), [{ peer: room.id, id: post.id, seen: 1, readAt: 123456, alertEntry: null }]);
  mail.ackReceipts(mail.nextReceipts());
  assert.deepEqual(mail.nextReceipts(), []);
  assert.equal(mail.markRead(peer.id, [dm.id]), true);

  const dmUri = await mail.loadImage(dm, async () => photo);
  const groupUri = await mail.loadImage(post, async () => ({ jpeg: '/9j/AAAA' }));
  assert.notEqual(dmUri, groupUri);
  assert.equal(await mail.readCachedPhoto(dm), dmUri);
  assert.equal(await mail.readCachedPhoto(post), groupUri);
  assert.equal(await mail.loadImage(dm, offline), dmUri);
  const draft = mail.enqueue(device, room.id, 'Reply', post, photo);
  const sent = { ...draft, status: 'sent', createdAt: 48 };
  mail.accepted(device, sent);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(await mail.loadImage(sent, offline), dmUri);
  const window = mail.messageWindow(room.id, { before: 1, after: 0 });
  assert.deepEqual(window.quotes, [post]);
  assert.deepEqual(window.messages, [sent]);
  assert.equal(mail.locate(peer.id, sent), null);
  assert.ok(mail.locate(room.id, post));
  assert.deepEqual(mail.snapshot().messages, [dm, later, sent]);
});

test('group cursor and membership change atomically without dropping DM history or leaking retired group work', () => {
  assert.equal(mail.groupCursor(), 0);
  const post = { ...received, recipient: room.id, id: 'post', createdAt: 2 };
  assert.throws(() => mail.applyGroupPage(device, { ...groupPage, messages: [post, received] }));
  assert.equal(mail.groupCursor(), 0);
  assert.equal(mail.locate(room.id, post), null);
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  assert.equal(mail.groupCursor(), 7);
  assert.equal(mail.cursor(), 1);
  const draft = mail.enqueue(device, room.id, 'Reply', post);
  mail.markRead(room.id, [post.id]);
  mail.applyGroupPage(device, { ...groupPage, rewindFrom: 7, cursor: 0, more: true });
  assert.equal(mail.groupCursor(), 0);
  assert.deepEqual(mail.nextDraft(), draft);
  const { mediaCache } = mail.snapshot();
  mail.applyGroupPage(device, { ...groupPage, groups: [], unreadByPeer: {} });
  assert.notEqual(mail.snapshot().mediaCache, mediaCache);
  assert.throws(() => mail.enqueue(device, room.id, 'No longer joined'));
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.locate(room.id, post), null);
  assert.deepEqual(mail.nextReceipts().map(row => row.peer), [peer.id]);
  assert.deepEqual(mail.snapshot().contacts.map(p => p.id), [peer.id]);
  assert.deepEqual(thread(), [received]);
});

test('voice waveform reads use local bytes only and recheck deletion after yielding', async () => {
  mail.applyPage(device, { ...page, canSendAttachments: true, messages: [] });
  // Same short pulse and full second column as the node waveform regression.
  const frames = Buffer.alloc(44 + 160 * 48 * 2);
  frames.fill(Buffer.from([0, 128]), 44, 84);
  frames.fill(Buffer.from([0, 128]), 364, 684);
  const voice = { kind: 'voice', durationMs: 480, size: frames.length, jpeg: frames.toString('base64') };
  const queued = mail.enqueue(device, peer.id, '', undefined, voice);
  assert.equal(await mail.readCachedVoice(queued), voice.jpeg);
  const peakBytes = async message =>
    (await mail.loadVoiceWaveform(message, () => true, assert.fail)).slice(0, 3).map(n => Math.round(n * 255));
  assert.deepEqual(await peakBytes(queued), [90, 255, 0]);
  const sent = { ...queued, id: 'recording', status: 'sent' };
  mail.applyPage(device, { ...page, canSendAttachments: true, cursor: 2, messages: [sent] });
  assert.equal(await mail.readCachedVoice(sent), voice.jpeg);
  assert.deepEqual(await peakBytes(sent), [90, 255, 0]);
  assert.equal(await mail.readCachedVoice({ ...sent, notificationPreview: true }), undefined);
  assert.equal(await mail.readCachedVoice({ ...sent, id: 'uncached' }), undefined);
  const pending = mail.readCachedVoice(sent);
  mail.applyDeletion(device, sent);
  assert.equal(await pending, undefined);
});

test('voice previews use only levels on a cold device, survive restart, and disappear on deletion', async () => {
  const attachment = { kind: 'voice', durationMs: 19000, size: 44 + 32000 * 19 };
  const paired = { sender: account.id, recipient: peer.id, id: 'paired', body: '', attachment, status: 'delivered', createdAt: 2 };
  const incoming = { ...received, id: 'voice', attachment };
  mail.applyPage(device, { ...page, cursor: 3, messages: [paired, incoming] });
  const active = () => true;
  assert.equal(await mail.loadVoiceWaveform(paired, active), undefined);
  assert.equal(await mail.loadVoiceWaveform(paired, () => false, assert.fail), undefined);
  assert.equal(await mail.loadVoiceWaveform({ ...incoming, notificationPreview: true }, active, assert.fail), undefined);
  assert.equal(await mail.loadVoiceWaveform(incoming, active, async () => Array(48).fill(256)), undefined);
  const levels = Array.from({ length: 48 }, (_, i) => i * 5);
  respond = ({ path, body }) => {
    assert.equal(path, '/v1/file-preview');
    assert.deepEqual(body, { sender: account.id, id: 'paired', voice: true });
    return { status: 200, body: { waveform: levels } };
  };
  const result = await mail.loadVoiceWaveform(paired, active, () => api.getVoiceWaveform(device, paired));
  assert.deepEqual(result, levels.map(n => n / 255));
  assert.equal(await mail.readCachedVoice(paired), undefined);
  const hooks = installMocks();
  try {
    const reopened = await import('../mailbox.ts?waveforms');
    assert.deepEqual(await reopened.loadVoiceWaveform(paired, active, assert.fail), result);
  } finally { hooks.deregister(); }
  mail.applyDeletion(device, paired);
  const late = await mail.loadVoiceWaveform(incoming, active, async () => {
    mail.applyDeletion(device, incoming);
    return levels;
  });
  assert.equal(late, undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM voice_waveforms').get().n, 0);
});

test('file uploads survive reopening, sync by submission ID and never enter the photo gallery', async () => {
  const file = { kind: 'file', name: 'notes.txt', size: 3, jpeg: 'YWJj' };
  assert.throws(() => mail.enqueue(device, peer.id, '', undefined, file), /Update/);
  mail.applyPage(device, { ...page, canSendAttachments: true, messages: [] });
  for (const name of ['../notes.txt', 'CON.txt', 'report\u202epdf.exe']) {
    assert.throws(() => mail.enqueue(device, peer.id, '', undefined, { ...file, name }), /file name/);
  }
  assert.throws(() => mail.enqueue(device, peer.id, '', undefined, { ...file, size: 4 }));
  const queued = mail.enqueue(device, peer.id, '', received, file);
  // Reinitialize the production module on the same SQLite archive. Neither
  // the picker nor a live JS draft is available after an offline restart.
  const hooks = installMocks();
  let restored;
  try { restored = await import('../mailbox.ts?restart'); } finally { hooks.deregister(); }
  assert.deepEqual(restored.nextDraft().attachment, file);
  assert.equal(await restored.loadAttachment(queued, offline), file.jpeg);
  assert.deepEqual(restored.gallery(peer.id), []);
  const stored = { ...queued, id: 'file-id', status: 'sent' };
  restored.applyPage(device, { ...page, cursor: 2, canSendAttachments: true, messages: [stored] });
  assert.equal(restored.nextDraft(), undefined);
  assert.deepEqual(restored.snapshot().messages.at(-1).attachment, { kind: 'file', name: file.name, size: 3 });
  assert.deepEqual(restored.gallery(peer.id), []);
  assert.equal(await restored.loadAttachment(stored, offline), file.jpeg);
  restored.applyDeletion(device, stored);
  await assert.rejects(restored.loadAttachment(stored, offline), /unavailable/);
});

const original = {
  kind: 'file', name: 'original.mov', size: 2 ** 32, jpeg: '', localFileId: 'cd3a9397-918e-4b9b-ac0d-f982c3206871',
};
const chunk = 1024 ** 2;
const capability = { ...page, canSendAttachments: true, canSendLargeFiles: true, messages: [] };

test('deleting an unsent file releases its staged bytes once and preserves the composer draft', async () => {
  const released = [];
  largeFiles.registerLargeFiles({ async release(id) { released.push(id); } });
  mail.applyPage(device, capability);
  const file = mail.enqueue(device, peer.id, '', undefined, original);
  mail.markFailed(file.id, true);
  mail.saveComposerDraft(peer.id, { body: 'Keep this' });
  const failed = thread().at(-1);
  assert.equal(mail.discardFailed(device, failed), true);
  assert.equal(mail.discardFailed(device, failed), false);
  await setImmediate();
  assert.deepEqual(released, [original.localFileId]);
  assert.equal(mail.nextComposerSync(0).changes[0].body, 'Keep this');
});

test('cold restore waits for spool recovery and retains queued and failed sends', async () => {
  restoredToken = device.token;
  const pending = Promise.withResolvers();
  const retained = [];
  largeFiles.registerLargeFiles({
    async prune(ids) { retained.push(ids.sort()); await pending.promise; },
    async release() {},
  });
  mail.applyPage(device, capability);
  const other = { ...original, localFileId: '81135c5f-3299-4ee0-9884-db3c76d31295' };
  const failed = mail.enqueue(device, peer.id, '', undefined, original);
  mail.markFailed(failed.id, true);
  mail.enqueue(device, peer.id, '', undefined, other);
  const hooks = installMocks();
  try {
    const restarted = await import('../mailbox.ts?spool');
    let ready = false;
    const launches = Promise.all([restarted.restore(), restarted.restore()]).then(() => { ready = true; });
    await setImmediate();
    assert.equal(ready, false);
    assert.deepEqual(retained, [[original.localFileId, other.localFileId].sort()]);
    pending.resolve();
    await launches;
    assert.equal(ready, true);
    assert.equal(retained.length, 1);
  } finally {
    pending.resolve();
    hooks.deregister();
  }
});

test('spool recovery skips a failed queue read and malformed file handles', async () => {
  let prunes = 0;
  largeFiles.registerLargeFiles({ async prune() { prunes++; }, async release() {} });
  await largeFiles.reconcileUploads(() => db.prepare('SELECT localFileId FROM missing_queue').all());
  await largeFiles.reconcileUploads(() => [original.localFileId, 'invalid']);
  assert.equal(prunes, 0);
  // Signed out still needs a cleanup on a clean, empty queue.
  await mail.forget();
  const hooks = installMocks();
  try {
    const restarted = await import('../mailbox.ts?spool-signed-out');
    assert.equal(await restarted.restore(), null);
    assert.equal(prunes, 1);
  } finally { hooks.deregister(); }
});

test('a 4 GiB original resumes from the last committed chunk without leaking its private handle', async () => {
  const reads = [], released = [], requests = [];
  largeFiles.registerLargeFiles({
    async read(id, offset, length) {
      reads.push([id, offset, length]);
      return Buffer.alloc(length).toString('base64');
    },
    async release(id) { released.push(id); },
  });
  mail.applyPage(device, { ...capability, canSendLargeFiles: false });
  assert.throws(() => mail.enqueue(device, peer.id, '', undefined, original), /Update/);
  assert.ok(mail.applyPage(device, capability));
  for (const change of [{ size: 2 ** 32 + 1 }, { localFileId: '../file' }, { name: '../file' }, { jpeg: 'AAAA' }]) {
    assert.throws(() => mail.enqueue(device, peer.id, '', undefined, { ...original, ...change }));
  }
  const queued = mail.enqueue(device, peer.id, 'Dinner', undefined, original);
  const { id } = queued;
  assert.deepEqual(queued.attachment, { kind: 'file', name: original.name, size: 2 ** 32 });
  assert.equal(JSON.stringify(thread()).includes(original.localFileId), false);
  const stored = { ...queued, id: 'final', status: 'sent' };
  let confirmed = original.size - 2 * chunk;
  const transfers = [];
  nativeTransfer = {
    transferProgress: async () => 0,
    async transfer(_, json) {
      const frame = JSON.parse(json);
      const action = frame.body.largeFile?.action ?? 'message';
      assert.notEqual(action, 'status', 'native transfer rejects control requests');
      transfers.push(action);
      return JSON.stringify(await respond(frame));
    },
  };
  respond = ({ path, body }) => {
    assert.equal(path, '/v1/messages/image');
    assert.ok(!JSON.stringify(body).includes(original.localFileId));
    const part = body.largeFile;
    requests.push(part?.action ?? 'message');
    if (!part) {
      assert.deepEqual(body.image, { ...queued.attachment, uploadId: id });
      assert.equal(body.submissionId, id);
      return { status: 200, body: { message: stored } };
    }
    assert.equal(part.id, id);
    if (part.action === 'put') {
      assert.equal(part.offset, confirmed);
      assert.equal(Buffer.from(part.data, 'base64').length, chunk);
      confirmed += chunk;
      if (confirmed < original.size) throw new Error('lost acknowledgement');
    }
    return { status: 200, body: { offset: confirmed } };
  };
  await assert.rejects(api.submit(device, mail.nextDraft()), /lost acknowledgement/);
  assert.deepEqual(released, []);
  let reopened;
  const hooks = installMocks();
  try { reopened = await import('../mailbox.ts?original'); } finally { hooks.deregister(); }
  assert.ok(reopened.snapshot().canSendLargeFiles);
  assert.deepEqual(reopened.nextDraft().attachment, original);
  const result = await api.submit(device, reopened.nextDraft());
  reopened.accepted(device, result.message);
  await setImmediate();
  assert.deepEqual(requests, ['status', 'put', 'status', 'put', 'message']);
  assert.deepEqual(transfers, ['put', 'put', 'message']);
  assert.deepEqual(reads, [2, 1].map(n => [original.localFileId, original.size - n * chunk, chunk]));
  assert.deepEqual(released, [original.localFileId]);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(thread().at(-1).id, 'final');
});

test('large file cancellation leaves sync and other chats responsive, and never publishes a partial send', async () => {
  const pending = Promise.withResolvers(), released = [], uploads = [];
  const other = { id: 'other', name: 'Other' };
  const update = { ...capability, contacts: [peer, other] };
  mail.applyPage(device, update);
  largeFiles.registerLargeFiles({
    read: () => pending.promise,
    async release(id) { released.push(id); },
  });
  const queued = mail.enqueue(device, peer.id, '', undefined, original);
  const text = mail.enqueue(device, other.id, 'Meanwhile');
  const incoming = { ...received, id: 'during' };
  respond = ({ path, body }) => {
    if (path === '/v1/messages/image') {
      uploads.push(body.largeFile?.action);
      return { status: 200, body: { offset: 0 } };
    }
    if (path === '/v1/messages') return { status: 200, body: { message: { ...text, id: 'delivered', status: 'sent' } } };
    if (path === '/v1/activity') return { status: 200 };
    return { status: 200, body: { ...update, cursor: 2, messages: path === '/v1/sync?after=1' ? [incoming] : [] } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.ok(mail.locate(peer.id, incoming));
  assert.ok(mail.locate(other.id, { sender: account.id, id: 'delivered' }));
  chat.cancelUpload(queued);
  pending.resolve(Buffer.alloc(chunk).toString('base64'));
  await setImmediate();
  assert.deepEqual(uploads, ['status']);
  assert.deepEqual(released, [original.localFileId]);
  assert.equal(mail.nextDraft(), undefined);
});

test('duration upgrade preserves old replay handles and never times the one-frame poster', async () => {
  const item = { ...received, id: 'legacy', image: { kind: 'video', width: 32, height: 24, size: 8 * chunk } };
  mail.applyPage(device, { ...capability, cursor: 2, messages: [item] });
  const token = mail.replayToken(device.account.id, item);
  mail.cacheVideoPoster(token, 'old poster');
  db.exec('ALTER TABLE video_replays DROP COLUMN durationMs');
  const hooks = installMocks();
  let reopened;
  try { reopened = await import('../mailbox.ts?video-duration'); } finally { hooks.deregister(); }
  assert.equal(reopened.replayToken(device.account.id, item), token);
  assert.equal(reopened.readVideoPoster(token), 'old poster');
  assert.equal(reopened.readVideoDuration(token), undefined);
  reopened.cacheVideoPoster(token, 'new poster', 42.125);
  assert.equal(reopened.readVideoDuration(token), 42.125);
});

test('large video previews share one chunk, survive navigation and forget the file on deletion', async () => {
  const size = 8 * chunk;
  const item = { ...received, id: 'movie', image: { kind: 'video', width: 32, height: 24, size } };
  const header = Buffer.alloc(chunk);
  clip.copy(header);
  header.writeUInt32BE(size - clip.length, clip.length);
  header.write('free', clip.length + 4);
  const reads = [];
  const update = { ...capability, cursor: 2 };
  mail.applyPage(device, { ...update, messages: [item] });
  respond = ({ path, body }) => {
    if (path !== '/v1/messages/image') return { status: 200, body: update };
    reads.push(body.largeFile.offset);
    return { status: 200, body: { data: header.toString('base64') } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  const token = videoReplayKey(item, chat.loadVideo);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(videoReplayKey({ ...item, status: 'queued' }, chat.loadVideo), undefined);
  assert.equal(await chat.loadVideoPreview(item, () => false), undefined);
  assert.deepEqual(reads, []);
  const previews = await Promise.all([true, true].map(() => chat.loadVideoPreview(item, () => true)));
  assert.match(previews[0], /^data:video\/mp4;base64,/);
  assert.equal(previews[0], previews[1]);
  assert.equal(chat.videoDurations.get(item), 0.5);
  assert.equal(mail.readVideoDuration(token), 0.5);
  unmount();
  const reopened = useMailbox(device, assert.fail, () => {}, {});
  const unsubscribeDuration = reopened.videoDurations.subscribe(item, () => {});
  assert.equal(reopened.videoDurations.get(item), 0.5);
  unsubscribeDuration();
  assert.equal(await reopened.loadVideoPreview(item, () => true), previews[0]);
  assert.deepEqual(reads, [0]);
  const evicted = [];
  const unsubscribe = registerVideoEviction(key => evicted.push(key));
  try { mail.applyDeletion(device, item); } finally { unsubscribe(); }
  assert.deepEqual(evicted, [token]);
  assert.equal(videoReplayKey(item, reopened.loadVideo), undefined);
  assert.equal(mail.readVideoPoster(token), undefined);
  assert.equal(await reopened.loadVideoPreview(item, () => true), undefined);
  assert.deepEqual(reads, [0]);
});

test('an unsent video previews from the private queue and loses access when discarded', async () => {
  const size = 5 * chunk;
  const header = Buffer.alloc(chunk);
  clip.copy(header);
  header.writeUInt32BE(size - clip.length, clip.length);
  header.write('free', clip.length + 4);
  const reads = [];
  largeFiles.registerLargeFiles({
    async read(id, offset, length) { reads.push([id, offset, length]); return header.toString('base64'); },
    async release() {},
  });
  mail.applyPage(device, { ...capability, cursor: 2, canSendImages: true, canSendLargeVideo: true, canSendVideos: true, canSendExtendedMedia: true });
  const queued = mail.enqueue(device, peer.id, '', undefined, {
    kind: 'video', width: 32, height: 24, size, jpeg: '', localFileId: original.localFileId,
  });
  mail.markFailed(queued.id, true);
  const item = thread().at(-1);
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(videoReplayKey(item, chat.loadVideo), undefined);
  assert.ok((await chat.loadVideoPreview(item, () => true))?.startsWith('data:video/mp4;base64,'));
  assert.equal(mail.discardFailed(device, item), true);
  assert.equal(await chat.loadVideoPreview(item, () => true), undefined);
  assert.deepEqual(reads, [[original.localFileId, 0, chunk]]);
});

test('conserving data builds the poster during explicit playback without another network read', async t => {
  mail.writeConserveMobileData(true);
  t.after(() => mail.writeConserveMobileData(false));
  const size = 5 * chunk;
  const item = { ...received, id: 'film', image: { kind: 'video', width: 32, height: 24, size } };
  const header = Buffer.alloc(chunk);
  clip.copy(header);
  header.writeUInt32BE(size - clip.length, clip.length);
  header.write('free', clip.length + 4);
  const reads = [];
  const update = { ...capability, cursor: 2 };
  mail.applyPage(device, { ...update, messages: [item] });
  respond = ({ path, body }) => {
    if (path !== '/v1/messages/image') return { status: 200, body: update };
    const { offset } = body.largeFile;
    reads.push(offset);
    return { status: 200, body: { data: (offset === 0 ? header : Buffer.alloc(chunk)).toString('base64') } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.ok(chat.conservePrefetch);
  assert.equal(await chat.loadVideoPreview(item, () => true), undefined);
  assert.deepEqual(reads, []);
  await chat.loadVideo(item, { active: () => true, async write() {} });
  await setImmediate();
  assert.ok((await chat.loadVideoPreview(item, () => true))?.startsWith('data:video/mp4;base64,'));
  assert.deepEqual(reads, [0, chunk, 2 * chunk, 3 * chunk, 4 * chunk]);
  const previous = videoReplayKey(item, chat.loadVideo);
  await mail.forget();
  assert.equal(videoReplayKey(item, chat.loadVideo), undefined);
  assert.equal(mail.readVideoPoster(previous), undefined);
  await mail.remember(device);
  mail.applyPage(device, { ...update, messages: [item] });
  assert.notEqual(mail.replayToken(account.id, item), previous);
});

test('leaving a group evicts only its replay when a DM shares the same video ID', () => {
  const dm = { ...received, id: 'movie-2', image: { kind: 'video', width: 32, height: 24, size: 6 * chunk } };
  const group = { ...dm, recipient: room.id };
  mail.applyPage(device, { ...page, cursor: 2, messages: [dm] });
  mail.applyGroupPage(device, { ...groupPage, messages: [group] });
  const first = mail.replayToken(account.id, dm);
  const second = mail.replayToken(account.id, group);
  assert.ok(first && second && first !== second);
  const evicted = [];
  const unsubscribe = registerVideoEviction(key => evicted.push(key));
  try { mail.applyGroupPage(device, { ...groupPage, groups: [], unreadByPeer: {} }); }
  finally { unsubscribe(); }
  assert.deepEqual(evicted, [second]);
  assert.equal(mail.replayToken(account.id, dm), first);
  assert.equal(mail.replayToken(account.id, group), undefined);
});

test('replay cache rejects expired files and retains a single oversized newest video', () => {
  const now = Date.now();
  const files = [1, 2, 3].map(n => ({ key: String(n), size: 1024 ** 3, touched: now - n }));
  assert.deepEqual(videoVictims(files, now), ['3']);
  files[0].size *= 3;
  assert.deepEqual(videoVictims(files, now), ['2', '3']);
  assert.equal(videoVictims(files, now + 8 * 86400000).length, 3);
});

test('a large download is opt-in and only publishes after every chunk passes validation', async () => {
  const size = 4 * chunk + 2;
  const file = { ...received, attachment: { kind: 'file', name: 'original.mov', size } };
  const writes = [], finalized = [];
  const id = 'a89ffb23-4a88-4d57-81a2-42cd67f04988';
  largeFiles.registerLargeFiles({
    async begin() { return id; },
    async write(_, offset, data) { writes.push([offset, Buffer.from(data, 'base64').length]); },
    async finish(sink) { finalized.push(['finish', sink]); },
    async abort(sink) { finalized.push(['abort', sink]); },
  });
  mail.applyPage(device, { ...capability, cursor: 2, messages: [file] });
  let truncated = true;
  respond = ({ path, body }) => {
    if (path === '/v1/activity') return { status: 200 };
    if (path !== '/v1/messages/image') return { status: 200, body: { ...capability, cursor: 2 } };
    const { largeFile } = body;
    assert.deepEqual(largeFile, { action: 'get', sender: file.sender, id: file.id, offset: largeFile.offset });
    const length = largeFile.offset === 4 * chunk ? truncated ? 1 : 2 : chunk;
    return { status: 200, body: { data: Buffer.alloc(length).toString('base64') } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(writes, []);
  await assert.rejects(chat.saveLargeFile(file), /Incomplete file chunk/);
  assert.deepEqual(finalized, [['abort', id]]);
  truncated = false;
  writes.length = 0;
  await chat.saveLargeFile(file);
  assert.deepEqual(writes, [0, 1, 2, 3, 4].map(n => [chunk * n, n === 4 ? 2 : chunk]));
  assert.deepEqual(finalized.at(-1), ['finish', id]);
});

test('sharing streams validated chunks to one private sink without opening a Save dialog', async () => {
  const size = 4 * chunk + 2;
  const file = { ...received, attachment: { kind: 'file', name: 'recording.mov', size } };
  largeFiles.registerLargeFiles({ begin: assert.fail, write: assert.fail });
  mail.applyPage(device, { ...capability, cursor: 2, messages: [file] });
  let active = true;
  let requested = 0;
  const data = Buffer.alloc(chunk).toString('base64');
  respond = ({ path, body }) => {
    if (path === '/v1/activity') return { status: 200 };
    if (path !== '/v1/messages/image') return { status: 200, body: { ...capability, cursor: 2 } };
    requested++;
    return { status: 200, body: { data: body.largeFile.offset === 4 * chunk ? 'AQI=' : data } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  await assert.rejects(exportSelection(chat, [file], () => active, async () => { active = false; }), /cancelled/);
  assert.equal(requested, 1);
  active = true;
  const offsets = [];
  const text = await exportSelection(chat, [file], () => active, async part => {
    assert.equal(part.name, 'file-1.mov');
    assert.equal(part.size, size);
    assert.equal(part.base64, part.offset === 4 * chunk ? 'AQI=' : data);
    offsets.push(part.offset);
  });
  assert.equal(text, file.body);
  assert.deepEqual(offsets, [0, chunk, chunk * 2, chunk * 3, chunk * 4]);
});

test('an unsupported attachment fails with a retry prompt and does not stall later text', async t => {
  const alerts = [], requests = [];
  t.mock.method(Alert, 'alert', (...args) => alerts.push(args));
  mail.applyPage(device, { ...page, canSendAttachments: true, messages: [] });
  const file = { kind: 'file', name: 'x.txt', size: 1, jpeg: 'eA==' };
  const queued = mail.enqueue(device, peer.id, '', undefined, file);
  const text = mail.enqueue(device, peer.id, 'Following text');
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/messages')) {
      requests.push({ path, image: body.image });
      if (body.image) return { status: 422 };
      return { status: 200, body: { message: { ...text, id: 'ok', status: 'sent' } } };
    }
    return { status: 200, body: { ...page, canSendAttachments: true, messages: [] } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(requests, [{ path: '/v1/messages/image', image: file }, { path: '/v1/messages', image: undefined }]);
  assert.match(alerts[0][1], /Retry/);
  assert.equal(thread().find(item => item.id === queued.id).status, 'failed');
  assert.equal(await chat.loadAttachment(queued), file.jpeg);
  assert.equal(mail.nextDraft(), undefined);
});

test('sharing ranks recent conversations without exporting message contents or group members', () => {
  const group = { id: 'group:trip', name: 'Trip', group: { members: [peer, account] } };
  const now = 31 * 86400000;
  const messages = [received, { ...received, recipient: group.id, createdAt: now }];
  const contacts = [account, { id: 'gone', name: 'Gone', deleted: true }, peer, group];
  assert.deepEqual(shareTargets({ account, contacts, messages }, now), [
    { id: group.id, name: group.name, group: true, recent: true, photo: undefined },
    { id: peer.id, name: peer.name, group: false, recent: false, photo: undefined },
  ]);
});

test('app-only shortcuts preserve shared content for review and still open the app without a payload', () => {
  const group = { id: 'group:trip', name: 'Trip', group: { members: [peer, account] } };
  const contacts = [peer, group];
  const botUI = { forPeer: id => id === group.id ? { appOnly: { id: 'map' } } : undefined };
  const item = { id: 'share-app-123456', accountId: shareScope(device), peer: group.id, confirmed: true, text: href };
  assert.deepEqual(shareTargets({ account, contacts, messages: [], botUI }, Date.now()).map(p => p.id), [peer.id]);
  for (const os of ['ios', 'android']) {
    assert.deepEqual(routeShare(item, device, contacts, os, botUI), { action: 'review', peer: undefined });
    assert.equal(item.text, href);
    assert.throws(() => routeShare({ ...item, accountId: 'other' }, device, contacts, os, botUI));
  }
  assert.equal(routeShare({ ...item, text: '' }, device, contacts, 'android', botUI).action, 'open');
  assert.equal(routeShare(item, device, contacts, 'ios').action, 'send');
});

test('Saved Messages leads sharing even when empty, stays private and requires the current account and node capability', () => {
  const item = { id: 'save-share-123456', peer: account.id, accountId: shareScope(device), text: href, confirmed: true };
  assert.throws(() => routeShare(item, device, [account], 'ios'));
  assert.throws(() => mail.enqueueShare(device, item.id, item.peer, item.text, []), /unavailable/);
  mail.applyPage(device, { ...page, canSaveMessages: true, canLinkPreview: true, messages: [] });
  mail.savePhoto(account.id, { version: 2, photo: 'private-avatar' });
  const book = mail.snapshot();
  const target = shareTargets(book, Date.now())[0];
  assert.deepEqual(target, { id: account.id, name: 'Saved Messages', saved: true, group: false, recent: false });
  assert.throws(() => routeShare({ ...item, confirmed: false }, device, book.contacts, 'ios'));
  assert.throws(() => routeShare({ ...item, accountId: 'another' }, device, book.contacts, 'android'));
  assert.equal(routeShare(item, device, book.contacts, 'android').action, 'review');
  const route = routeShare(item, device, book.contacts, 'ios');
  assert.deepEqual(route, { action: 'send', peer: account.id });
  mail.enqueueShare(device, item.id, route.peer, item.text, []);
  const draft = mail.nextDraft();
  assert.equal(draft.recipient, account.id);
  mail.accepted(device, { ...draft, id: 'saved-share', status: 'delivered' });
  assert.equal(mail.nextPreviewFetch(), null);
  assert.deepEqual(shareTargets(mail.snapshot(), Date.now())[0], target);
  mail.applyPage(device, { ...page, messages: [] });
  assert.throws(() => routeShare(item, device, mail.snapshot().contacts, 'ios'));
  assert.throws(() => mail.enqueueShare(device, item.id + '2', route.peer, 'stale', []), /unavailable/);
});

test('file shares to Saved Messages reject mixed media and enqueue exactly once across redelivery', () => {
  const item = { id: 'saved-file-123456', accountId: shareScope(device), peer: account.id, confirmed: true,
    file: { kind: 'file', name: 'note?.txt', size: 3, jpeg: 'YWJj' } };
  mail.applyPage(device, { ...page, canSaveMessages: true, canSendAttachments: true, canSendImages: true, messages: [] });
  const { contacts } = mail.snapshot();
  assert.equal(routeShare(item, device, contacts, 'android').action, 'review');
  assert.throws(() => routeShare({ ...item, media: [photo] }, device, contacts, 'ios'), /separately/);
  assert.throws(() => routeShare({ ...item, file: { ...original, localFileId: '../bad' } }, device, contacts, 'android'));
  const { peer, file } = routeShare({ ...item, text: 'Note' }, device, contacts, 'ios');
  assert.equal(file.name, 'note_.txt');
  const send = photos => mail.enqueueShare(device, item.id, peer, 'Note', photos, file);
  assert.throws(() => send([photo]), /separately/);
  assert.equal(mail.nextDraft(), undefined);
  send([]);
  assert.equal(mail.nextDraft().body, 'Note');
  assert.deepEqual(mail.nextDraft().attachment, file);
  mail.accepted(device, { ...mail.nextDraft(), id: 'file', status: 'delivered', attachment: { kind: 'file', size: 3, name: file.name } });
  send([]);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.sharedCounts(account.id).files, 1);
});

test('unknown and extensionless originals keep binary bytes and captions without forwarding provider metadata', async () => {
  mail.applyPage(device, capability);
  const bytes = Buffer.from([0, 255, 0, 128, 10]);
  const item = { accountId: shareScope(device), peer: peer.id, confirmed: true, text: 'Field recording' };
  for (const [index, name] of ['Session', 'Étude.waveform', 'audio.flac'].entries()) {
    const file = { kind: 'file', name, size: bytes.length, jpeg: bytes.toString('base64') };
    const share = { ...item, id: 'original-binary-' + index, file: { ...file, uri: 'content://example/private' } };
    const route = routeShare(share, device, [peer], index ? 'android' : 'ios');
    assert.deepEqual(route.file, file);
    mail.enqueueShare(device, share.id, peer.id, share.text, [], route.file);
    respond = ({ body }) => {
      assert.deepEqual(body.image, file);
      assert.equal(body.body, item.text);
      const { jpeg, ...attachment } = file;
      return { status: 200, body: { message: { ...mail.nextDraft(), attachment, id: 'accepted-' + index, status: 'sent' } } };
    };
    mail.accepted(device, (await api.submit(device, mail.nextDraft())).message);
  }
  assert.equal(mail.nextDraft(), undefined);
});

test('malformed provider data cannot turn into a file or send just the caption', () => {
  const file = { kind: 'file', name: 'data', size: 1, jpeg: 'AA==' };
  const item = { accountId: shareScope(device), peer: peer.id, confirmed: true, text: 'Caption' };
  for (const change of [{ name: '../data' }, { name: 'file:///data' }, { name: 'content://example/data' },
    { size: 0, jpeg: '' }, { size: 2 }, { localFileId: '/tmp/data' }]) {
    assert.throws(() => routeShare({ ...item, file: { ...file, ...change } }, device, [peer], 'ios'));
  }
  assert.throws(() => routeShare({ ...item, media: [file] }, device, [peer], 'ios'));
  assert.throws(() => routeShare({ ...item, file, media: {} }, device, [peer], 'android'));
});

test('closing a native file share releases canceled staging but protects queued and failed originals across replay', async () => {
  const released = [];
  largeFiles.registerLargeFiles({ async release(id) { released.push(id); } });
  mail.applyPage(device, { ...capability, canSendLargeFiles: false });
  const item = { id: original.localFileId, file: original };
  const inbox = { async finishShare() {} };
  await assert.rejects(finishShare(item, { async finishShare() { throw new Error('locked'); } }));
  assert.deepEqual(released, []);
  const { file } = routeShare(item, device, [peer], 'android');
  const send = () => mail.enqueueShare(device, item.id, peer.id, '', [], file);
  assert.throws(send, /over 4 MiB/);
  assert.equal(mail.nextDraft(), undefined);
  mail.applyPage(device, capability);
  send();
  await finishShare(item, inbox);
  const draft = mail.nextDraft();
  assert.deepEqual(draft.attachment, original);
  mail.markFailed(draft.id, true);
  send();
  await finishShare(item, inbox);
  assert.deepEqual(released, []);
  assert.equal(mail.nextDraft(), undefined);
  const canceled = 'be96bf42-549b-4360-b878-bd29561f30bb';
  await finishShare({ id: canceled, file: { ...file, localFileId: canceled } }, inbox);
  assert.deepEqual(released, [canceled]);
});

test('only a confirmed iOS share for the current account and an available chat can bypass review', () => {
  const item = { accountId: shareScope(device), peer: peer.id, text: 'Link', confirmed: true };
  assert.equal(routeShare(item, device, [peer], 'ios').action, 'send');
  assert.equal(routeShare(item, device, [peer], 'android').action, 'review');
  assert.equal(routeShare({ ...item, text: '' }, device, [peer], 'android').action, 'open');
  assert.throws(() => routeShare({ ...item, confirmed: false }, device, [peer], 'ios'));
  assert.throws(() => routeShare(item, device, [{ ...peer, deleted: true }], 'ios'));
  assert.throws(() => routeShare(item, { ...device, url: 'iroh://' + 'b'.repeat(64) }, [peer], 'ios'));
});

test('native shares survive replay without duplicating text or partial albums and recheck the destination', () => {
  const id = '0123456789abcdef';
  const send = (photos, recipient = peer.id) => mail.enqueueShare(device, id, recipient, href, photos);
  mail.applyPage(device, { ...page, canSendImages: true, messages: [] });
  assert.throws(() => send([], 'gone'));
  assert.throws(() => send([], 'group:former'));
  assert.throws(() => send([photo, { ...photo, width: 2000 }]));
  assert.equal(mail.nextDraft(), undefined);
  send([photo, photo]);
  send([photo, photo]);
  assert.deepEqual(thread().filter(m => m.status === 'queued').map(m => m.body), [href, '']);
  const group = { id: 'group:me:trip', name: 'Trip', group: { creator: account.id, members: [account, peer] } };
  mail.applyGroupPage(device, { groups: [group], invitations: [], unreadByPeer: {}, messages: [], cursor: 0, more: false });
  for (let i = 0; i < 2; i++) mail.enqueueShare(device, id + '2', group.id, href, []);
  assert.deepEqual(mail.messageWindow(group.id, { before: 10, after: 0 }).messages.map(m => m.body), [href]);
});

test('photo batches enqueue atomically, retain bytes through retries and preserve order as acknowledgements arrive', async () => {
  assert.throws(() => mail.enqueue(device, peer.id, 'caption', undefined, photo));
  mail.applyPage(device, { ...page, canSendImages: true, canLinkPreview: true, messages: [] });
  assert.throws(() => mail.enqueuePhotos(device, peer.id, href, received, [photo, { ...photo, width: 2000 }]));
  assert.throws(() => mail.enqueuePhotos(device, peer.id, '', undefined, Array(7).fill(photo)));
  assert.equal(mail.nextDraft(), undefined);
  const [first, second] = mail.enqueuePhotos(device, peer.id, href, received, [photo, photo]);
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-8a20-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(albums.albumKey(first), albums.albumKey(second));
  assert.equal(second.body, '');
  assert.equal(second.replyTo, undefined);
  assert.deepEqual(first.replyTo, { sender: received.sender, id: received.id });
  assert.deepEqual(thread().at(-1).image, { width: 12, height: 8 });
  assert.equal(await mail.loadImage(first, offline), 'data:image/jpeg;base64,' + photo.jpeg);
  assert.equal(await mail.loadImage(first, offline, true), 'data:image/jpeg;base64,' + photo.jpeg);
  mail.markFailed(first.id, true);
  mail.markFailed(first.id, false);
  assert.deepEqual(mail.nextDraft().image, photo);
  const saved = { ...first, id: 'node-id', status: 'sent', createdAt: second.createdAt + 1000 };
  mail.applyPage(device, { ...page, canSendImages: true, canLinkPreview: true, cursor: 2, messages: [saved] });
  assert.deepEqual(thread().slice(-2).map(m => m.id), [saved.id, second.id]);
  const view = useConversationHistory(mail.snapshot(), peer.id);
  assert.deepEqual(view.rows.at(-1).album.map(m => m.id), [saved.id, second.id]);
  assert.equal(albums.albumKey(view.rows.at(-1)), albums.albumKey(first));
  assert.deepEqual(albums.albumReadIds(view.rows.at(-1)), []);
  assert.equal(mail.nextDraft().id, second.id);
  assert.equal(await mail.loadImage(saved, offline), 'data:image/jpeg;base64,' + photo.jpeg);
  assert.equal(mail.nextPreviewFetch(), null);
});

test('deleting selected album slides preserves the cover and retries only unconfirmed photos', async () => {
  capabilities = true;
  const photos = Array.from({ length: 4 }, (_, i) => ({
    ...received, id: '01234567-89ab-8a4' + i + '-8abc-def012345678', image: { width: 12, height: 8 },
    body: i ? '' : 'Four views',
  }));
  mail.applyPage(device, { ...page, cursor: 2, messages: photos });
  const requests = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...page, messages: [], cursor: 2, canDelete: true } };
    if (path !== '/v1/messages/delete') return { status: 200, body: { ok: true } };
    requests.push(body);
    return { status: 200, body: { ok: requests.length !== 2 } };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  const { update, getSnapshot: view } = createMessageSelection(account.id, peer.id);
  update(chat, peer);
  const slides = () => albums.albumRows(thread()).at(-1).album;
  view().startAlbum(slides());
  view().toggle(photos[0]);
  view().toggle(photos[2]);
  await view().remove('me');
  assert.deepEqual(slides(), [photos[0], photos[2], photos[3]]);
  assert.deepEqual(view().messages, [photos[3]]);
  await view().remove('me');
  assert.deepEqual(slides(), [photos[0], photos[2]]);
  assert.equal(view().active, false);
  assert.deepEqual(requests, [1, 3, 3].map(i => ({ id: photos[i].id, sender: peer.id, scope: 'me' })));
});

test('Show in Chat locates the swiped album slide outside the current group window, with context', () => {
  const post = { ...received, recipient: room.id };
  const photos = [0, 1, 2].map(i => ({
    ...post, id: '34567890-abcd-8a3' + i + '-a123-012345678901', image: { width: 4, height: 3 }, body: '',
  }));
  const later = Array.from({ length: 72 }, (_, i) => ({ ...post, id: 'next-' + i, body: 'After ' + i }));
  mail.applyGroupPage(device, { ...groupPage, messages: [{ ...post, id: 'before' }, ...photos, ...later] });
  const read = () => useConversationHistory(mail.snapshot(), room.id);
  selection = {};
  const tail = read();
  assert.equal(tail.resolve(photos[1]), undefined);
  const shared = mail.sharedPage(room.id, 'photos').items.find(item => item.message.id === photos[0].id);
  const target = galleryWindow(tail.gallery(), galleryKey(shared.message)).next;
  assert.deepEqual(target, photos[1]);
  assert.equal(tail.jumpTo(target), true);
  const landed = read();
  const index = landed.rows.findIndex(row => albums.albumContains(row, target));
  assert.equal(landed.rows[index - 1].id, 'before');
  assert.equal(landed.rows[index + 1].id, 'next-0');
  assert.deepEqual(landed.rows[index].album, photos);
  mail.applyDeletion(device, target);
  assert.equal(read().jumpTo(target), false);
});

test('received albums stay whole at both page boundaries and resolve each gallery and reply target', () => {
  const photos = Array.from({ length: 6 }, (_, i) => ({
    ...received, id: '01234567-89ab-8a6' + i + '-8abc-def012345678', image: { width: 12, height: 8 },
    body: i ? '' : 'Six views',
  }));
  const reply = { ...received, id: 'reply', replyTo: { sender: peer.id, id: photos[3].id } };
  mail.applyPage(device, { ...page, cursor: 2, messages: [...photos, reply] });
  const anchor = mail.locate(peer.id, photos[0]);
  for (const request of [{ anchor, before: 0, after: 1 }, { before: 2, after: 0 }]) {
    const window = mail.messageWindow(peer.id, request);
    const stack = albums.albumRows(window.messages)[0];
    assert.deepEqual(stack.album, photos);
    assert.equal(window.positions.length, window.messages.length);
    assert.equal(window.before.id, received.id);
    assert.ok(window.hasOlder);
    assert.equal(window.hasNewer, !!request.anchor);
    assert.equal(window.after?.id, request.anchor ? reply.id : undefined);
    assert.deepEqual(albums.albumReadIds(stack), photos.map(m => m.id));
    assert.ok(albums.albumContains(stack, reply.replyTo));
  }
  const read = () => useConversationHistory(mail.snapshot(), peer.id);
  assert.deepEqual(read().gallery(), photos);
  assert.deepEqual(read().resolve(reply.replyTo), photos[3]);
  mail.applyDeletion(device, photos[0]);
  assert.deepEqual(read().rows[1].album, photos.slice(1));
  assert.equal(albums.albumKey(read().rows[1]), albums.albumKey(photos[0]));
});

test('interleaved group replies do not split an album or move the history cursors', () => {
  const posted = { ...received, recipient: room.id };
  const parts = [0, 1, 2].map(i => ({
    ...posted, id: '34567890-abcd-8a3' + i + '-a123-012345678901', image: { width: 4, height: 3 },
    body: i ? '' : 'At the park',
  }));
  const replies = Array.from({ length: 75 }, (_, i) => ({ ...posted, id: 'r' + i, body: 'Reply ' + i }));
  mail.applyGroupPage(device, { ...groupPage, messages: [parts[0], ...replies, parts[1], parts[2]] });
  const read = () => useConversationHistory(mail.snapshot(), room.id);
  const last = read();
  assert.equal(last.messages.length, 50);
  assert.equal(last.before.id, 'r26');
  assert.deepEqual(last.rows.at(-1).album, parts);
  assert.deepEqual(last.resolve(parts[0]), parts[0]);
  assert.deepEqual(last.gallery(), parts);
  const first = useConversationHistory(mail.snapshot(), room.id, parts[0]);
  assert.equal(first.after.id, 'r24');
  assert.deepEqual(first.rows[0].album, parts);
  assert.equal(first.rows.length, first.messages.length);
  selection = {};
  read().loadOlder();
  const all = read();
  assert.equal(all.rows.length, replies.length + 1);
  assert.deepEqual(all.rows.flatMap(albums.albumReadIds).sort(), all.messages.map(m => m.id).sort());
  mail.applyDeletion(device, parts[0]);
  selection = undefined;
  assert.deepEqual(read().rows.at(-1).album, parts.slice(1));
  mail.applyDeletion(device, parts[1]);
  assert.deepEqual(read().rows.at(-1), parts[2]);
});

test('queued album tails recover an off-page caption with a different wire ID', () => {
  mail.applyPage(device, { ...page, canSendImages: true });
  mail.applyGroupPage(device, groupPage);
  for (const peerId of [peer.id, room.id]) {
    const [first, second, third] = mail.enqueuePhotos(device, peerId, 'Album', undefined, [photo, photo, photo]);
    const cover = { ...first, id: 'server-id', status: 'sent', createdAt: 2 };
    mail.accepted(device, cover);
    const replies = Array.from({ length: 55 }, (_, i) => ({ ...received, id: 'r' + i, createdAt: i + 3 }));
    if (peerId === room.id) {
      mail.applyGroupPage(device, { ...groupPage, cursor: 8, messages: replies.map(m => ({ ...m, recipient: peerId })) });
    } else {
      mail.applyPage(device, { ...page, cursor: 2, canSendImages: true, messages: replies });
    }
    const tail = () => useConversationHistory(mail.snapshot(), peerId);
    assert.equal(tail().messages[0].id, 'r7');
    assert.equal(tail().rows.at(-1).body, 'Album');
    assert.deepEqual(tail().rows.at(-1).album.map(m => m.id), [cover.id, second.id, third.id]);
    const earlier = useConversationHistory(mail.snapshot(), peerId, cover);
    assert.deepEqual(earlier.rows.find(m => m.album).album.map(m => m.id), [cover.id, second.id, third.id]);
    mail.accepted(device, { ...second, id: 'second', status: 'sent', createdAt: 60 });
    mail.accepted(device, { ...third, id: 'third', status: 'sent', createdAt: 61 });
    assert.deepEqual(tail().rows.at(-1).album.map(m => m.id), ['server-id', 'second', 'third']);
    mail.applyDeletion(device, cover);
    assert.deepEqual(tail().rows.at(-1).album.map(m => m.id), ['second', 'third']);
  }
});

test('demo and archive galleries page through album slots together and keep standalone media in order', () => {
  const image = { width: 24, height: 16 };
  const [a, b, c] = [0, 1, 2].map(i => ({ ...received, image, id: '12345678-1234-8a3' + i + '-abcd-111111111111' }));
  const other = { ...received, id: 'other', image };
  const clip = { ...received, id: 'clip', image: { ...image, kind: 'video' } };
  const gif = { ...received, id: 'gif', image: { ...image, kind: 'gif' } };
  const messages = [other, c, clip, a, b, gif];
  const expected = [other, a, b, c, clip, gif];
  const demo = useConversationHistory({ messages, account }, peer.id);
  assert.deepEqual(demo.gallery(), expected);
  mail.applyPage(device, { ...page, cursor: 2, messages });
  assert.deepEqual(mail.gallery(peer.id), expected);
});

test('out-of-order photos use the second slot for a shared caption and honor a slide-specific edit', () => {
  const [first, second, third] = [0, 1, 2].map(i => ({ ...received, image: { width: 24, height: 16 },
    id: '12345678-1234-8a3' + i + '-abcd-111111111111', body: ['', 'Shared', 'Edited'][i] }));
  const { album } = albums.albumRows([third, first, second])[0];
  assert.equal(albums.albumCaption(first, album), second);
  assert.equal(albums.albumCaption(third, album), third);
  assert.equal(albums.albumCaption(first, [first]), first);
});

test('only valid, explicitly related stills from one author and chat share a row', () => {
  const still = { ...received, id: '01234567-89ab-8a20-8abc-def012345678', image: { width: 12, height: 8 } };
  const other = { ...still, id: still.id.replace('8a20', '8a21') };
  assert.deepEqual(albums.albumRows([other, still])[0].album, [still, other]);
  for (const change of [{ sender: 'other' }, { recipient: room.id }, { image: { ...other.image, kind: 'gif' } },
    { id: other.id.replace('8a21', '8a22') }, { id: other.id.replace('-8abc-', '-1abc-') }]) {
    const separate = [still, { ...other, ...change }];
    assert.deepEqual(albums.albumRows(separate), separate);
  }
  mail.applyPage(device, { ...page, canSendImages: true, canSendVideos: true });
  const single = () => mail.enqueuePhotos(device, peer.id, '', undefined, [photo])[0];
  const mixed = mail.enqueuePhotos(device, peer.id, '', undefined, [photo, photo, { ...photo, kind: 'video' }]);
  const separate = [single(), single(), ...mixed];
  assert.deepEqual(albums.albumRows(separate), separate);
});

test('mixed pastes keep motion through the outbox, with local posters and only one caption and reply', async () => {
  mail.applyPage(device, { ...page, canSendImages: true, canSendVideos: true });
  const gif = { kind: 'gif', width: 80, height: 100, jpeg: 'AAAAIGZ0eXBpc29t' };
  const video = { ...gif, kind: 'video', jpeg: 'AAAAHGZ0eXBtcDQy' };
  const items = [gif, video, photo].map(image => image.kind ? { ...image, poster: photo.jpeg } : image);
  const { added, warning } = prepareAttachments(items, true, 0);
  assert.equal(warning, '');
  assert.equal(added[0].uri, 'data:image/jpeg;base64,' + photo.jpeg);
  const messages = mail.enqueuePhotos(device, peer.id, 'Caption', received, added.map(item => item.image));
  assert.deepEqual(messages.map(message => message.body), ['Caption', '', '']);
  assert.deepEqual(messages.map(message => message.replyTo), [{ sender: received.sender, id: received.id }, undefined, undefined]);
  for (const [index, image] of [gif, video, photo].entries()) {
    const draft = mail.nextDraft();
    assert.deepEqual(draft.image, image);
    assert.equal(await mail.loadImage(messages[index], offline),
      (image.kind ? 'data:video/mp4;base64,' : 'data:image/jpeg;base64,') + image.jpeg);
    mail.accepted(device, { ...messages[index], id: 'accepted-' + index, status: 'sent' });
  }
});

test('a partial paste reports unsupported clips and overflow without converting them to still photos', () => {
  const gif = { kind: 'gif', width: 80, height: 100, jpeg: 'AAAAIGZ0eXBpc29t', poster: photo.jpeg };
  const legacy = prepareAttachments([gif, photo], false, 0);
  assert.deepEqual(legacy.added.map(item => item.image), [photo]);
  assert.match(legacy.warning, /Update your node/);
  const nearFull = prepareAttachments([gif, photo], true, 5, 'Unsupported file.');
  assert.deepEqual(nearFull.added.map(item => item.image.kind), ['gif']);
  assert.match(nearFull.warning, /six/);
  assert.match(nearFull.warning, /Unsupported file/);
});

test('clips retain type and bytes on retry, appear in chat galleries and require a compatible node', async () => {
  const clip = { kind: 'gif', width: 1920, height: 1080, jpeg: 'AAAAIGZ0eXBpc29t' };
  const updates = { ...page, canSendImages: true, messages: [] };
  mail.applyPage(device, updates);
  assert.throws(() => mail.enqueue(device, peer.id, '', undefined, clip), /Update your node/);
  mail.applyPage(device, { ...updates, canSendVideos: true });
  assert.equal(mail.snapshot().canSendVideos, true);
  const tooLarge = Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64');
  assert.throws(() => mail.enqueue(device, peer.id, '', undefined, { ...clip, jpeg: tooLarge }));
  const draft = mail.enqueue(device, peer.id, '', undefined, clip);
  assert.deepEqual(draft.image, { width: 1920, height: 1080, kind: 'gif' });
  assert.deepEqual(mail.gallery(peer.id).map(galleryKey), [galleryKey(draft)]);
  mail.markFailed(draft.id, true);
  mail.markFailed(draft.id, false);
  assert.deepEqual(mail.nextDraft().image, clip);
  const sent = { ...draft, id: 'node-gif', status: 'sent' };
  mail.accepted(device, sent);
  // The viewport still has the queued row's token after the node assigns
  // a new archive ID. The acknowledged clip must keep that token.
  const acknowledged = mail.snapshot().messages.find(m => m.id === sent.id);
  assert.equal(galleryKey(acknowledged), galleryKey(draft));
  const uri = 'data:video/mp4;base64,' + clip.jpeg;
  assert.equal(await mail.loadImage(sent, offline), uri);
  assert.deepEqual(mail.gallery(peer.id).map(galleryKey), [galleryKey(acknowledged)]);

  const video = { ...received, recipient: room.id, image: { ...draft.image, kind: 'video' } };
  mail.applyGroupPage(device, { ...groupPage, messages: [video] });
  assert.equal(await mail.loadImage(video, async () => ({ jpeg: clip.jpeg })), uri);
  assert.equal(await mail.loadImage(video, offline), uri);
  assert.deepEqual(mail.gallery(room.id).map(m => m.image), [video.image]);
});

test('canceling a group album member survives late native replies and keeps the next cover and caption', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.applyPage(device, { ...page, canSendImages: true });
  mail.applyGroupPage(device, groupPage);
  const album = mail.enqueuePhotos(device, room.id, 'Cover', undefined, [photo, photo, photo]);
  const row = { ...album[0], album };
  const first = Promise.withResolvers(), next = Promise.withResolvers();
  const sent = [], stops = [];
  nativeTransfer = {
    transfer(_, json, token) {
      sent.push({ token, ...JSON.parse(json).body });
      return sent.length === 1 ? first.promise : next.promise;
    },
    async transferProgress() { return 0.25; },
    async cancelTransfer(token) {
      stops.push(token);
      return stops.length === 2; // first call raced native registration
    },
  };
  respond = () => ({ status: 200, body: { ...page, messages: [], canSendImages: true } });
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  useUpload(album[1]).cancel();
  assert.ok(!mail.pendingDraft(album[1].id));
  const action = useUpload(row);
  assert.equal(action.submissionId, album[0].id);
  action.cancel();
  assert.equal(useUpload(row).cancel, undefined);
  assert.ok(!mail.pendingDraft(album[0].id));
  assert.equal(mail.gallery(room.id)[0].id, album[0].id);
  await setImmediate();
  t.mock.timers.tick(120);
  await setImmediate();
  assert.deepEqual(stops, [sent[0].token, sent[0].token]);
  assert.deepEqual(sent.map(x => x.submissionId), [album[0].id, album[2].id]);
  assert.equal(sent[1].body, 'Cover');
  assert.equal(mail.nextDraft().id, album[2].id);
  action.cancel(); // a stale press must not stop the new cover
  first.resolve(JSON.stringify({ status: 499, body: { cancelled: true } }));
  next.resolve(JSON.stringify({ status: 200, body: { message: {
    ...album[2], body: 'Cover', id: 'saved', status: 'sent',
  } } }));
  await setImmediate();
  assert.equal(stops.length, 2);
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(mail.gallery(room.id).map(m => m.id), ['saved']);
});

test('a local cancellation reply wins during hash lookup, but an accepted send stays sent', async () => {
  mail.applyPage(device, { ...page, canSendImages: true });
  const one = mail.enqueue(device, peer.id, '', undefined, photo);
  const two = mail.enqueue(device, peer.id, '', undefined, photo);
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  nativeTransfer = {
    transfer(_, json) { return JSON.parse(json).body.submissionId === one.id ? first.promise : second.promise; },
    async transferProgress() { return 0; },
    async cancelTransfer() { return false; },
  };
  respond = () => ({ status: 200, body: { ...page, messages: [] } });
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  useUpload(one).cancel();
  first.resolve(JSON.stringify({ status: 499, body: { cancelled: true } }));
  await setImmediate();
  assert.equal(mail.nextDraft().id, two.id);
  useUpload(two).cancel();
  second.resolve(JSON.stringify({ status: 200, body: { message: { ...two, id: 'accepted', status: 'sent' } } }));
  await setImmediate();
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(mail.gallery(peer.id).map(m => m.id), ['accepted']);
});

test('canceling a retry releases the next queued item immediately', async () => {
  mail.applyPage(device, { ...page, canSendAttachments: true });
  const file = mail.enqueue(device, peer.id, '', undefined, { kind: 'file', name: 'abc.txt', size: 1, jpeg: 'eA==' });
  const text = mail.enqueue(device, peer.id, 'Next');
  respond = ({ path }) => {
    if (path === '/v1/messages/image') return { status: 503 };
    if (path === '/v1/messages') return { status: 200, body: { message: { ...text, id: 'next', status: 'sent' } } };
    return { status: 200, body: { ...page, messages: [], canSendAttachments: true } };
  };
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(useUpload(file).phase, 'retrying');
  useUpload(file).cancel();
  await setImmediate();
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(thread().map(m => m.id), ['1', 'next']);
});

test('lost cancellation never retransmits, and sync can still recover the accepted message', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  mail.applyPage(device, { ...page, canSendImages: true });
  const draft = mail.enqueue(device, peer.id, '', undefined, photo);
  const pending = Promise.withResolvers();
  let sends = 0;
  nativeTransfer = {
    transferWatchdogMs: 95_000,
    transfer() { sends++; return pending.promise; },
    async transferProgress() { return -1; },
    async cancelTransfer() { return false; },
  };
  respond = () => ({ status: 200, body: { ...page, messages: [] } });
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  t.mock.timers.tick(51_000);
  await setImmediate();
  // A Windows worker can still be waiting behind another request.
  assert.equal(useUpload(draft).phase, 'queued');
  useUpload(draft).cancel();
  t.mock.timers.tick(44_000);
  await setImmediate();
  t.mock.timers.tick(16_000);
  await setImmediate();
  assert.equal(sends, 1);
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(mail.gallery(peer.id), []);
  mail.applyPage(device, { ...page, cursor: 2, messages: [{ ...draft, id: 'committed', status: 'sent' }] });
  assert.deepEqual(mail.gallery(peer.id).map(m => m.id), ['committed']);
  pending.resolve(JSON.stringify({ status: 499, body: { cancelled: true } }));
});

test('relaunch after cancel keeps other drafts and drops the stopped upload before any retry', async () => {
  mail.applyPage(device, { ...page, canSendImages: true });
  const [draft, other] = mail.enqueuePhotos(device, peer.id, '', undefined, [photo, photo]);
  const pending = Promise.withResolvers();
  nativeTransfer = {
    transfer() { return pending.promise; },
    async transferProgress() { return -2; },
    async cancelTransfer() { return false; },
  };
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  useUpload(draft).cancel();
  unmount();
  const hooks = installMocks();
  try {
    const reopened = await import('../mailbox.ts?restart-after-stop');
    assert.equal(reopened.nextDraft().id, other.id);
    assert.deepEqual(reopened.gallery(peer.id).map(m => m.id), [other.id]);
  } finally {
    hooks.deregister();
    pending.reject(new Error('Disconnected'));
    await setImmediate();
  }
});

test('album progress follows the queued upload, then retries with an independent native token', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  setDebugMode(true);
  t.after(() => setDebugMode(false));
  mail.applyPage(device, { ...page, canSendImages: true });
  mail.applyGroupPage(device, groupPage);
  const album = mail.enqueuePhotos(device, room.id, '', undefined, [photo, photo, photo]);
  album[0] = { ...album[0], status: 'sent', id: 'ok' };
  mail.accepted(device, album[0]);
  const row = { ...album[0], album };
  const first = Promise.withResolvers(), second = Promise.withResolvers(), late = Promise.withResolvers();
  const tokens = [], polls = [];
  nativeTransfer = {
    transfer(_, json, token) {
      const { path, body } = JSON.parse(json);
      assert.equal(path, '/v1/groups');
      assert.equal(body.action, 'send');
      tokens.push(token);
      return tokens.length === 1 ? first.promise : second.promise;
    },
    async transferProgress(token) {
      polls.push(token);
      return [-2, 0.34, late.promise, 1][polls.length - 1];
    },
    async transferRoute(token) { return token === tokens[0] ? -20000 : 750; },
  };
  respond = () => ({ status: 200, body: { ...page, messages: [], canSendImages: true } });
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(useUpload(row).phase, 'queued');
  t.mock.timers.tick(120);
  await setImmediate();
  assert.deepEqual(useUpload(row), { phase: 'uploading', position: '2 of 3', label: 'Uploading… · 2 of 3', route: 'Relay · 20 ms' });
  t.mock.timers.tick(120);
  await setImmediate();
  assert.match(useUpload(row).label, /Uploading 34%.*2 of 3/);
  assert.equal(useUpload(album[2]).phase, 'queued');
  assert.equal(useUpload(album[0]), undefined);
  t.mock.timers.tick(500);
  await setImmediate();
  first.reject(new Error('Interrupted'));
  await setImmediate();
  assert.equal(useUpload(row).phase, 'retrying');
  t.mock.timers.tick(1300);
  await setImmediate();
  t.mock.timers.tick(120);
  await setImmediate();
  assert.ok(tokens.every(token => Number.isSafeInteger(token) && token > 0));
  assert.notEqual(tokens[0], tokens[1]);
  assert.deepEqual(polls, [tokens[0], tokens[0], tokens[0], tokens[1]]);
  late.resolve(0.7);
  await setImmediate();
  assert.deepEqual(useUpload(row), { phase: 'saving', position: '2 of 3', label: 'Sending… · 2 of 3', route: 'Direct · <1 ms' });
  unmount();
  t.mock.timers.tick(1000);
  assert.equal(polls.length, 4);
  second.resolve(JSON.stringify({ status: 503 }));
  await setImmediate();
});

test('download progress handles unknown sizes, stops on completion and skips cached photos', async t => {
  const pending = Promise.withResolvers();
  let calls = 0, reads = 0;
  nativeTransfer = {
    transfer(_, json) {
      assert.equal(JSON.parse(json).path, '/v1/image');
      calls++;
      return pending.promise;
    },
    async transferProgress() { return ++reads === 1 ? -2 : 0.62; },
  };
  const load = photoDownloads(t, assert.fail);
  const message = { ...received, image: { width: 12, height: 8 } };
  const loading = load(message);
  await setImmediate();
  assert.equal(useDownload(message), undefined);
  t.mock.timers.tick(120);
  await setImmediate();
  assert.deepEqual(useDownload(message), { phase: 'downloading', label: 'Downloading…' });
  t.mock.timers.tick(120);
  await setImmediate();
  assert.equal(useDownload(message).fraction, 0.62);
  assert.equal(useDownload({ ...message, id: 'other' }), undefined);
  pending.resolve(JSON.stringify({ status: 200, body: photo }));
  await loading;
  assert.equal(useDownload(message), undefined);
  await activeChat.loadImage(message);
  t.mock.timers.tick(500);
  assert.equal(calls, 1);
  assert.equal(reads, 2);
});

test('debug mode samples each active route independently even when byte counts stall', async t => {
  const pending = Promise.withResolvers();
  const routes = new Map();
  let polls = 0;
  nativeTransfer = {
    transfer(_, json, token) {
      routes.set(token, JSON.parse(json).body.id === '1' ? 3999 : -28000);
      return pending.promise;
    },
    async transferProgress() { return 0.5; },
    async transferRoute(token) { polls++; return routes.get(token); },
  };
  const load = photoDownloads(t, assert.fail);
  const messages = ['1', '2'].map(id => ({ ...received, id, image: { width: 12, height: 8 } }));
  const loading = messages.map(m => load(m));
  async function tick() {
    t.mock.timers.tick(120);
    await setImmediate();
  }
  await setImmediate();
  await tick();
  assert.equal(polls, 0);
  t.after(() => setDebugMode(false));
  setDebugMode(true);
  assert.equal(mail.readDebugMode(), true);
  await tick();
  assert.deepEqual(messages.map(m => useDownload(m).route), ['Direct · 4 ms', 'Relay · 28 ms']);
  for (const [token, value] of routes) routes.set(token, value > 0 ? -10000 : 0);
  for (let i = 0; i < 4; i++) await tick();
  assert.deepEqual(messages.map(m => useDownload(m).route), ['Relay · 10 ms', undefined]);
  assert.equal(polls, 4);
  setDebugMode(false);
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(polls, 4);
  assert.deepEqual(useDownload(messages[0]), { phase: 'downloading', fraction: 0.5, label: 'Downloading 50%' });
  pending.resolve(JSON.stringify({ status: 200, body: photo }));
  await Promise.all(loading);
});

function photoDownloads(t, get) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: { ...page, messages: [] } };
    if (path === '/v1/activity') return { status: 200 };
    assert.equal(path, '/v1/image');
    return get(body.id);
  };
  activeChat = useMailbox(device, assert.fail, () => {}, {});
  return activeChat.loadImage;
}

test('three distinct media reads can overlap and an opened file takes the next slot', async t => {
  const calls = [];
  const first = Promise.withResolvers(), second = Promise.withResolvers(), third = Promise.withResolvers();
  const replies = [first, second, third];
  const load = photoDownloads(t, id => {
    calls.push(id);
    return replies.shift()?.promise ?? { status: 200, body: photo };
  });
  const image = { width: 12, height: 8 };
  const requests = ['video', 'gif', undefined].map((kind, i) =>
    load({ ...received, id: String(i), image: { ...image, kind } }));
  let visible = true;
  const stale = assert.rejects(load({ ...received, id: 'stale', image }, () => visible), /no longer visible/);
  const next = load({ ...received, id: 'next', image });
  const file = activeChat.loadAttachment({
    ...received, id: 'file', attachment: { kind: 'file', name: 'photo.jpg', size: 4 },
  });
  await setImmediate();
  assert.deepEqual(calls, ['0', '1', '2']);
  visible = false;
  const clip = { status: 200, body: { jpeg: 'AAAAIGZ0eXBpc29t' } };
  second.resolve(clip);
  await setImmediate();
  assert.deepEqual(calls, ['0', '1', '2', 'file', 'next']);
  assert.equal(await file, photo.jpeg);
  first.resolve(clip);
  third.resolve({ status: 200, body: photo });
  await Promise.all([...requests, next, stale]);
});

test('a retry frees a slot during backoff and teardown discards queued reads', async t => {
  const calls = [];
  const held = Promise.withResolvers();
  const load = photoDownloads(t, id => {
    calls.push(id);
    return id === 'retry' ? { status: 503 } : held.promise;
  });
  const read = id => load({ ...received, id, image: { width: 12, height: 8 } });
  const retry = assert.rejects(read('retry'), /no longer visible/);
  const running = ['a', 'b', 'c'].map(id => assert.rejects(read(id), /no longer visible/));
  const queued = assert.rejects(read('d'), /no longer visible/);
  await setImmediate();
  assert.deepEqual(calls, ['retry', 'a', 'b', 'c']);
  t.mock.timers.tick(500);
  await setImmediate();
  unmount();
  unmount = undefined;
  await Promise.all([queued, retry]);
  held.resolve({ status: 200, body: photo });
  await Promise.all(running);
  assert.deepEqual(calls, ['retry', 'a', 'b', 'c']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM message_images').get().n, 0);
});

test('a remounted video joins the active transfer through completion and cache commit', async t => {
  const reply = Promise.withResolvers();
  let calls = 0, fraction = 0.99;
  nativeTransfer = {
    transfer() { calls++; return reply.promise; },
    async transferProgress() { return fraction; },
  };
  const load = photoDownloads(t, assert.fail);
  const video = { ...received, image: { kind: 'video', width: 320, height: 640 } };
  let visible = true;
  const first = load(video, () => visible);
  await setImmediate();
  t.mock.timers.tick(120);
  await setImmediate();
  assert.equal(useDownload(video).fraction, 0.99);
  visible = false;
  const again = load({ ...video }, () => true);
  fraction = 1;
  t.mock.timers.tick(120);
  await setImmediate();
  const finishing = useDownload(video);
  reply.resolve(JSON.stringify({ status: 200, body: { jpeg: 'AAAAIGZ0eXBpc29t' } }));
  const uri = 'data:video/mp4;base64,AAAAIGZ0eXBpc29t';
  assert.deepEqual(await Promise.all([first, again]), [uri, uri]);
  assert.equal(await load(video), uri);
  assert.equal(calls, 1);
  assert.equal(finishing.fraction, 1);
  assert.equal(finishing.label, 'Preparing…');
  assert.equal(useDownload(video), undefined);
});

test('overlapping views share retries while any view still needs the file', async t => {
  let calls = 0, visible = true;
  const load = photoDownloads(t, () => ++calls === 1 ? { status: 503 } : { status: 200, body: photo });
  const message = { ...received, image: { width: 12, height: 8 } };
  const first = load(message, () => visible);
  await setImmediate();
  visible = false;
  const second = load(message, () => true);
  await setImmediate();
  assert.equal(calls, 1);
  assert.equal(useDownload(message).phase, 'retrying');
  t.mock.timers.tick(500);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(calls, 2);

  const other = { ...message, id: 'other' };
  const hidden = [load(other, () => false), load(other, () => false)];
  await Promise.all(hidden.map(promise => assert.rejects(promise, /no longer visible/)));
  assert.equal(calls, 2);
  assert.equal(await load(other), a);
  assert.equal(calls, 3);
});

test('a stalled photo releases the download queue, retries and ignores late bytes', async t => {
  const first = Promise.withResolvers();
  const calls = [];
  const load = photoDownloads(t, id => {
    calls.push(id);
    return calls.length === 1 ? first.promise : { status: 200, body: photo };
  });
  const message = { ...received, image: { width: 12, height: 8 } };
  const stalled = load(message);
  const following = load({ ...message, id: '2' });
  await setImmediate();
  t.mock.timers.tick(51_000);
  await setImmediate();
  const uri = 'data:image/jpeg;base64,' + photo.jpeg;
  assert.equal(await following, uri);
  assert.deepEqual(calls, ['1', '2']);
  t.mock.timers.tick(1000);
  assert.equal(await stalled, uri);
  assert.deepEqual(calls, ['1', '2', '1']);
  first.resolve({ status: 200, body: { jpeg: '/9j/AAAA' } });
  await setImmediate();
  assert.equal(await mail.loadImage(message, offline), uri);
});

test('only transient photo errors retry, with a finite budget and fresh bytes on decoder failure', async t => {
  let attempts = 0;
  const load = photoDownloads(t, id => {
    attempts++;
    if (id === 'gone') return { status: 404 };
    if (attempts === 2) throw new Error('Connection interrupted');
    if (attempts < 5) return { status: 503 };
    return { status: 200, body: photo };
  });
  const message = { ...received, image: { width: 12, height: 8 } };
  await assert.rejects(load({ ...message, id: 'gone' }), { status: 404 });
  assert.equal(attempts, 1);
  await mail.loadImage(message, async () => ({ jpeg: '/9j/AAAA' }));
  const exhausted = assert.rejects(load(message, undefined, true), { retryable: true });
  for (let i = 0; i < 2; i++) {
    await setImmediate();
    t.mock.timers.tick(2000);
  }
  await exhausted;
  assert.equal(attempts, 4);
  const uri = await load(message, undefined, true);
  assert.equal(uri, 'data:image/jpeg;base64,' + photo.jpeg);
  assert.equal(await mail.loadImage(message, offline), uri);
});

test('a photo deleted during backoff is not requested again', async t => {
  let requests = 0;
  const load = photoDownloads(t, () => { requests++; return { status: 429 }; });
  const message = { ...received, image: { width: 12, height: 8 } };
  const pending = load(message);
  await setImmediate();
  mail.applyDeletion(device, message);
  t.mock.timers.tick(2000);
  await assert.rejects(pending, /unavailable/);
  assert.equal(requests, 1);
});

test('gallery reads reuse inline movies without reading deferred videos or partial paired media', async () => {
  const image = { kind: 'video', width: 320, height: 640 };
  const movie = { ...received, image };
  const uri = await mail.loadImage(movie, async () => ({ jpeg: 'AAAAIGZ0eXBpc29t' }));
  assert.equal(await mail.readCachedPhoto(movie), uri);
  assert.equal(await mail.readCachedPhoto({ ...movie, image: { ...image, size: 5 * 1024 ** 2 } }), undefined);
  assert.equal(await mail.readCachedPhoto({ ...movie, image: { ...image, size: 4096, hdrSize: 2048 } }), undefined);
});

test('gallery reads skip misses, staged files, departed pages and deleted photos', async () => {
  const message = { ...received, image: { width: 12, height: 8 } };
  mail.applyPage(device, { ...page, messages: [message] });
  assert.equal(await mail.readCachedPhoto(message), undefined);
  const uri = await mail.loadImage(message, async () => photo);
  assert.equal(await mail.readCachedPhoto(message), uri);
  assert.equal(await mail.readCachedPhoto({ ...message, status: 'queued' }), undefined);
  let active = true;
  const departed = mail.readCachedPhoto(message, () => active);
  active = false;
  assert.equal(await departed, undefined);
  const pending = mail.readCachedPhoto(message);
  mail.applyDeletion(device, message);
  assert.equal(await pending, undefined);
  assert.equal(await mail.readCachedPhoto(message), undefined);
});

test('photo downloads are scoped to the pairing, including a late response after signing in again', async () => {
  const message = { ...received, image: { width: 12, height: 8 } };
  const uri = await mail.loadImage(message, async () => ({ jpeg: photo.jpeg }));
  assert.equal(await mail.loadImage(message, offline), uri);
  const cached = mail.readCachedPhoto(message);
  const pending = mail.loadImage({ ...message, id: 'late' }, async () => {
    await mail.forget();
    await mail.remember(device);
    return { jpeg: photo.jpeg };
  });
  await assert.rejects(pending, /Pairing changed/);
  assert.equal(await cached, undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM message_images').get().n, 0);
});

test('only confirmed local sends produce fetches, including when sync recovers a lost response', async () => {
  const sent = { ...received, sender: account.id, recipient: peer.id, status: 'sent', body: href, submissionId: 'old' };
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [sent, { ...received, body: href }] });
  assert.equal(mail.nextPreviewFetch(), null);
  assert.throws(() => mail.removeLinkPreview(device, received));

  const draft = mail.enqueue(device, peer.id, href);
  assert.equal(mail.nextPreviewFetch(), null);
  const ack = { ...draft, id: 'server-id', status: 'sent' };
  mail.applyPage(device, { ...page, canLinkPreview: true, cursor: 2, messages: [ack] });
  const job = mail.nextPreviewFetch();
  assert.equal(job.body, href);
  assert.equal(job.id, ack.id);
  mail.finishPreviewFetch(job, null);
  mail.applyPage(device, { ...page, canLinkPreview: true, cursor: 3, messages: [ack] });
  assert.equal(mail.nextPreviewFetch(), null);

  const second = mail.enqueue(device, peer.id, href);
  mail.accepted(device, { ...second, id: 'another', status: 'sent' });
  const delayed = mail.nextPreviewFetch();
  await mail.forget();
  await mail.remember(device);
  assert.equal(mail.finishPreviewFetch(delayed, preview), false);
  assert.equal(mail.nextPreviewUpdate(), null);
});

test('Saved Messages previews follow this installation’s exact accepted text only and can be removed', () => {
  const me = account.id;
  const sync = { ...page, canSaveMessages: true, canLinkPreview: true, canSavedLinkPreview: true };
  const restored = { ...received, sender: me, recipient: me, status: 'delivered', body: href, submissionId: 'other' };
  mail.applyPage(device, { ...sync, messages: [restored] });
  const draft = mail.enqueue(device, me, href);
  assert.equal(mail.nextPreviewFetch(), null);
  mail.accepted(device, { ...draft, id: 'different', status: 'delivered', body: href + 'other' });
  assert.equal(mail.nextPreviewFetch(), null);

  const sent = { ...mail.enqueue(device, me, href), id: 'saved-id', status: 'delivered' };
  mail.accepted(device, sent);
  const job = mail.nextPreviewFetch();
  assert.deepEqual({ ...job }, { peer: me, sender: me, body: href, id: sent.id });
  assert.equal(mail.finishPreviewFetch(job, preview), true);
  assert.equal(mail.finishPreviewUpdate(mail.nextPreviewUpdate(), true), true);
  const saved = () => mail.messageWindow(me, { before: 50, after: 0 }).messages.find(m => m.id === sent.id);
  assert.deepEqual(saved().linkPreview, preview);
  mail.removeLinkPreview(device, saved());
  assert.equal(mail.nextPreviewUpdate().preview, null);
  assert.equal(saved().linkPreview, undefined);

  const retry = { ...mail.enqueue(device, me, href), id: 'lost-ack', status: 'delivered' };
  mail.applyPage(device, { ...sync, cursor: 2, messages: [retry] });
  const recovered = mail.nextPreviewFetch();
  assert.equal(recovered.id, retry.id);
  mail.finishPreviewFetch(recovered, null);
  mail.applyPage(device, { ...sync, cursor: 3, messages: [retry] });
  assert.equal(mail.nextPreviewFetch(), null);
});

test('paste results follow their own submission across acknowledgement without repeating the request', () => {
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  for (const stage of ['dismiss', 'ready', 'before', 'after']) {
    const prepared = stage === 'dismiss' ? { page: null } : stage === 'ready'
      ? { page: preview } : { pending: Promise.resolve(preview) };
    const draft = mail.enqueue(device, peer.id, href, undefined, undefined, undefined, undefined, undefined, prepared);
    const wire = mail.nextDraft();
    assert.equal(wire.body, href);
    assert.equal(wire.previewPending, undefined);
    assert.equal(wire.linkPreview, undefined);
    const displayed = () => thread().find(m => m.submissionId === draft.id);
    assert.equal(displayed().previewPending, prepared.pending ? true : undefined);
    assert.deepEqual(displayed().linkPreview, prepared.page ?? undefined);
    if (stage === 'before') {
      assert.ok(mail.finishPaste(draft, preview));
      assert.deepEqual(displayed().linkPreview, preview);
    }
    const sent = { ...draft, id: 'wire-' + stage, status: 'sent' };
    mail.accepted(device, sent);
    assert.equal(mail.nextPreviewFetch(), null);
    assert.equal(displayed().previewPending, stage === 'after' ? true : undefined);
    if (stage === 'after') {
      assert.equal(mail.nextPreviewUpdate(), null);
      assert.ok(mail.finishPaste(draft, preview));
    }
    if (stage === 'dismiss') {
      assert.equal(mail.nextPreviewUpdate(), null);
      continue;
    }
    assert.deepEqual(displayed().linkPreview, preview);
    const update = mail.nextPreviewUpdate();
    assert.equal(update.id, sent.id);
    assert.deepEqual(JSON.parse(update.preview), preview);
    mail.finishPreviewUpdate(update, true);
    assert.equal(mail.finishPaste(draft, preview), false);
  }
});

test('failed paste clears the local placeholder without a second request before or after ACK', () => {
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  for (const ackFirst of [false, true]) {
    const draft = mail.enqueue(device, peer.id, href, undefined, undefined, undefined, undefined, undefined,
      { pending: Promise.resolve(null) });
    const sent = { ...draft, id: 'wire-' + ackFirst, status: 'sent' };
    const displayed = () => thread().find(m => m.submissionId === draft.id);
    if (ackFirst) mail.accepted(device, sent);
    assert.equal(displayed().previewPending, true);
    assert.ok(mail.finishPaste(draft, null));
    assert.equal(displayed().previewPending, undefined);
    if (!ackFirst) mail.accepted(device, sent);
    assert.equal(displayed().previewPending, undefined);
    assert.equal(displayed().body, href);
    assert.equal(mail.nextPreviewFetch(), null);
    assert.equal(mail.nextPreviewUpdate(), null);
    assert.equal(mail.finishPaste(draft, preview), false);
  }
});

test('a quick Maps share sends the text first and queues one card after confirmation', () => {
  const href = 'https://maps.app.goo.gl/Example123?g_st=ic';
  const text = 'Lunch\n' + href;
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  for (let i = 0; i < 2; i++) mail.enqueueShare(device, '0123456789abcdef', peer.id, text, []);
  assert.equal(mail.nextPreviewFetch(), null);
  const draft = mail.nextDraft();
  assert.equal(draft.body, text);
  mail.accepted(device, { ...draft, status: 'sent' });
  const job = mail.nextPreviewFetch();
  assert.equal(job.body, text);
  assert.equal(mail.nextDraft(), undefined);
  mail.enqueue(device, peer.id, 'On my way');
  assert.equal(mail.nextDraft().body, 'On my way');
  assert.ok(mail.finishPreviewFetch(job, { href, title: 'Cafe' }));
  assert.equal(mail.nextPreviewFetch(), null);
  assert.equal(mail.nextPreviewUpdate().id, draft.id);
});

test('reconnect drops unsupported saved, public, map and social cards before uploading an ordinary preview', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = { ...page, canSaveMessages: true, canLinkPreview: true, canRichLinkPreview: true, messages: [] };
  mail.applyPage(device, { ...old, canSavedLinkPreview: true, canSocialLinkPreview: true });
  for (const [recipient, body] of [[account.id, href], [peer.id, 'https://www.tiktok.com/@author/video/1234'],
    [peer.id, 'https://x.com/author/status/1234?s=12'], [peer.id, 'https://maps.app.goo.gl/Example123?g_st=ic'],
    [peer.id, 'https://example.org/article?id=123'], [peer.id, href]]) {
    const draft = mail.enqueue(device, recipient, body);
    mail.accepted(device, { ...draft, status: 'delivered' });
    mail.finishPreviewFetch(mail.nextPreviewFetch(), { href: body, title: 'Example' });
  }
  const actions = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: old };
    if (body?.linkPreview) actions.push([body.peer, body.linkPreview.preview]);
    return { status: 200, body: { ok: true } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  for (let i = 0; i < 6 && mail.nextPreviewUpdate(); i++) {
    t.mock.timers.tick(0);
    await setImmediate();
  }
  assert.deepEqual(actions, [[peer.id, preview]]);
  assert.equal(mail.nextPreviewUpdate(), null);
});

test('offline preview removal wins over a pending upload, stale sync and delayed metadata', () => {
  mail.applyPage(device, { ...page, canLinkPreview: true, messages: [] });
  const draft = mail.enqueue(device, peer.id, href);
  const sent = { ...draft, id: received.id, status: 'sent' };
  mail.accepted(device, sent);
  const gallery = () => mail.sharedPage(peer.id, 'links').items[0].message;
  const initial = mail.sharedCounts(peer.id);
  const job = mail.nextPreviewFetch();
  assert.equal(mail.finishPreviewFetch(job, preview), true);
  const enriched = mail.sharedCounts(peer.id);
  assert.notEqual(enriched, initial);
  assert.deepEqual(gallery().linkPreview, preview);
  const upload = mail.nextPreviewUpdate();
  const mine = () => thread().find(m => m.sender === account.id);
  assert.deepEqual(mine().linkPreview, preview);
  assert.equal(thread().find(m => m.sender === peer.id).linkPreview, undefined);
  mail.removeLinkPreview(device, mine());
  assert.notEqual(mail.sharedCounts(peer.id), enriched);
  assert.equal(gallery().linkPreview, undefined);
  assert.equal(mine().linkPreview, undefined);
  assert.equal(mail.finishPreviewUpdate(upload, true), false);
  assert.equal(mail.finishPreviewFetch(job, preview), false);
  const stale = { ...page, canLinkPreview: true, cursor: 2, messages: [{ ...sent, linkPreview: preview }] };
  mail.applyPage(device, stale);
  assert.equal(gallery().linkPreview, undefined);
  const removal = mail.nextPreviewUpdate();
  assert.equal(removal.preview, null);
  assert.equal(mine().linkPreview, undefined);
  mail.finishPreviewUpdate(removal, true);
  mail.applyPage(device, { ...stale, cursor: 3 });
  assert.equal(mail.nextPreviewUpdate(), null);
  assert.equal(mine().linkPreview, undefined);
  assert.equal(mine().body, href);
});

test('a rejected preview removal restores the group gallery without touching an equal DM id', () => {
  const dm = { ...received, sender: account.id, recipient: peer.id, status: 'sent', body: href, linkPreview: preview };
  const group = { ...dm, recipient: room.id };
  mail.accepted(device, dm);
  mail.applyGroupPage(device, { ...groupPage, messages: [group] });
  const gallery = id => mail.sharedPage(id, 'links').items[0].message.linkPreview;
  const directCounts = mail.sharedCounts(peer.id);
  mail.removeLinkPreview(device, group);
  const pendingCounts = mail.sharedCounts(room.id);
  assert.equal(gallery(room.id), undefined);
  assert.deepEqual(gallery(peer.id), preview);
  mail.finishPreviewUpdate(mail.nextPreviewUpdate(), false);
  assert.notEqual(mail.sharedCounts(room.id), pendingCounts);
  assert.deepEqual(gallery(room.id), preview);
  assert.equal(mail.sharedCounts(peer.id), directCounts);
});

test('search isolates group media, files and links, and removes obsolete terms across sync', () => {
  const file = { ...received, attachment: { kind: 'file', name: 'CAFÉ_%notes.pdf', size: 5 } };
  mail.applyPage(device, { ...page, cursor: 2, messages: [file] });
  const post = { ...received, recipient: room.id, image: { width: 4, height: 3, kind: 'gif' },
    body: 'https://example.com/1 https://example.com/2' };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const { searchPage } = mail.snapshot().history;
  const find = (query, filter = 'all', scope) => searchPage(query, filter, scope).messages;
  assert.deepEqual(find(' cafe_% ', 'files'), [file]);
  assert.deepEqual(find('cafe%'), []);
  assert.deepEqual(find('', 'media', peer.id), []);
  assert.deepEqual(find('', 'media', room.id), [post]);
  assert.deepEqual(find('example', 'links'), [post]);
  mail.enqueue(device, peer.id, 'draft');
  assert.deepEqual(find('draft'), []);
  const own = { ...received, sender: account.id, recipient: peer.id, status: 'sent', body: 'obsolete' };
  mail.accepted(device, own);
  mail.applyEdit(device, own, 'revised', { ...own, body: 'revised', editedAt: 20 });
  mail.applyPage(device, { ...page, cursor: 3, messages: [own, { ...file, body: 'changed', editedAt: 21 }] });
  assert.deepEqual(find('obsolete'), []);
  assert.equal(find('revised')[0].sender, account.id);
  assert.equal(find('changed')[0].sender, peer.id);
  mail.applyDeletion(device, file);
  assert.deepEqual(find('', 'files'), []);
  assert.deepEqual(find('example'), [post]);
  mail.applyGroupPage(device, { ...groupPage, cursor: 8, groups: [] });
  assert.deepEqual(find('example'), []);
});

test('search repairs old voice indexes, scopes equal IDs and drops removed speech immediately', () => {
  const note = { ...received, body: '', attachment: { kind: 'voice', size: 32044, durationMs: 1000 } };
  mail.applyPage(device, { ...page, cursor: 2, messages: [note] });
  mail.applyGroupPage(device, { ...groupPage, messages: [{ ...note, recipient: room.id }] });
  const find = peer => mail.searchPage('cafe', 'messages', peer).messages.map(m => m.recipient);
  assert.deepEqual(find(), []);
  // Simulate a pre-transcript bundle which keeps unknown fields in history
  // but projects only file names and message bodies into the text index.
  db.exec(`UPDATE history SET message=json_set(message,'$.voiceTranscript','At the café');
    INSERT OR REPLACE INTO search_items SELECT sender,id,'',10 FROM history;`);
  assert.equal(find().length, 2);
  assert.deepEqual(find(peer.id), [account.id]);
  assert.deepEqual(find(room.id), [room.id]);
  db.prepare("UPDATE history SET message=json_remove(message,'$.voiceTranscript') WHERE conversation=?").run(peer.id);
  assert.deepEqual(find(), [room.id]);
  mail.applyGroupPage(device, { ...groupPage, cursor: 8, groups: [] });
  assert.deepEqual(find(), []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM search_items WHERE instr(terms,'cafe')>0").get().n, 0);
});

test('search resumes a cold archive, crosses empty slices and pages tied timestamps without skips', async () => {
  const messages = Array.from({ length: 1100 }, (_, i) => ({
    ...received, id: String(i + 2), body: i >= 1000 ? 'common' : 'other',
  }));
  mail.applyPage(device, { ...page, cursor: 2, messages });
  db.exec('DROP TRIGGER search_erase; DROP TRIGGER search_invalidate; DROP TABLE search_items; DROP INDEX history_time');
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?search-upgrade');
    const first = upgraded.searchPage('hey', 'messages');
    assert.deepEqual(first.messages, []);
    assert.ok(first.next);
    const resumed = await import('../mailbox.ts?search-resume');
    function collect(query, cursor) {
      const seen = new Set();
      const hits = [];
      do {
        assert.ok(!seen.has(cursor));
        seen.add(cursor);
        const batch = resumed.searchPage(query, 'messages', undefined, cursor);
        hits.push(...batch.messages);
        cursor = batch.next;
      } while (cursor);
      return hits;
    }
    assert.deepEqual(collect('hey', first.next), [received]);
    assert.deepEqual(collect('hey'), [received]);
    assert.deepEqual(collect('common'), messages.slice(-100).reverse());
    // An older OTA bundle knows only about history. It can still apply an
    // edit or delete, then sync an unrelated message into a reused rowid.
    db.exec(`UPDATE history SET message=json_set(message,'$.body','Updated') WHERE id='1';
      DELETE FROM history WHERE id='1101';
      VACUUM;`);
    resumed.applyPage(device, { ...page, cursor: 3, messages: [{ ...received, id: 'new', body: 'replacement' }] });
    assert.deepEqual(collect('hey'), []);
    assert.equal(collect('updated')[0].id, '1');
    assert.equal(collect('common').length, 99);
    assert.equal(collect('replacement')[0].id, 'new');
    await resumed.forget();
    assert.equal(db.prepare('SELECT count(*) AS n FROM search_items').get().n, 0);
  } finally { hooks.deregister(); }
});

test('an already-indexed caption gains a bare link in search and the profile on upgrade', async () => {
  const body = 'peppermessenger.com coming soon https://example.org/ peppermessenger.com';
  const message = { ...received, id: '2', image: { width: 5, height: 3 }, body };
  mail.applyPage(device, { ...page, cursor: 2, messages: [message, { ...received, id: '3', body: 'example.net' }] });
  assert.equal(mail.sharedCounts(peer.id).links, 3);
  db.exec(`DELETE FROM shared_items WHERE kind='links' AND url!='https://example.org/';
    UPDATE shared_items SET ordinal=1 WHERE kind='links';
    UPDATE search_items SET kinds=0 WHERE id='3';
    PRAGMA user_version=0;`);
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?bare-domain-upgrade');
    assert.equal(upgraded.sharedCounts(peer.id).links, 3);
    assert.equal(upgraded.sharedCounts(peer.id).photos, 1);
    assert.deepEqual(upgraded.sharedPage(peer.id, 'links').items.map(item => item.url),
      ['https://example.net/', 'https://example.org/', 'https://peppermessenger.com/']);
    assert.deepEqual(upgraded.searchPage('example.net', 'links').messages.map(m => m.id), ['3']);
  } finally { hooks.deregister(); }
});

test('profile pages cover old messages, isolate reused group IDs, and stay current across edits and deletes', () => {
  const photo = { ...received, image: { width: 4, height: 3 }, body: 'https://example.com/1 https://example.com/2' };
  const repeated = Array.from({ length: 209 }, (_, i) => ({ ...photo, id: String(i + 1) }));
  mail.applyPage(device, { ...page, cursor: 2, messages: repeated });
  const post = { ...photo, recipient: room.id, image: { ...photo.image, kind: 'gif' } };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  const { sharedPage, sharedCounts } = mail.snapshot().history;
  assert.equal(sharedCounts(peer.id).photos, 209);
  assert.equal(sharedCounts(peer.id).links, 418);
  assert.equal(sharedCounts(room.id).gifs, 1);
  assert.deepEqual(sharedPage(room.id, 'gifs').items[0].message, post);
  const all = [];
  let next;
  do {
    const batch = sharedPage(peer.id, 'links', next, 37);
    all.push(...batch.items.map(item => [item.message.id, item.url]));
    next = batch.next;
  } while (next);
  assert.deepEqual(all, repeated.reverse().flatMap(m => [[m.id, 'https://example.com/2'], [m.id, 'https://example.com/1']]));
  const own = { ...received, sender: account.id, recipient: peer.id, status: 'sent', body: 'https://example.com/old' };
  mail.accepted(device, own);
  const before = sharedCounts(peer.id);
  const body = 'https://example.com/new';
  mail.applyEdit(device, own, body, { ...own, body, editedAt: 20 });
  mail.applyPage(device, { ...page, cursor: 3, messages: [own] });
  assert.notEqual(sharedCounts(peer.id), before);
  assert.equal(sharedPage(peer.id, 'links').items[0].url, body);
  mail.applyDeletion(device, photo);
  assert.equal(sharedCounts(peer.id).photos, 208);
  assert.equal(sharedCounts(peer.id).links, 417);
  assert.equal(sharedCounts(room.id).gifs, 1);
  mail.applyGroupPage(device, { ...groupPage, cursor: 8, groups: [] });
  assert.equal(sharedCounts(room.id).gifs, 0);
});

test('profile upgrade resumes without exposing partial counts or restoring deleted items', async () => {
  const messages = Array.from({ length: 240 }, (_, i) => ({
    ...received, id: String(i + 1), attachment: { kind: 'file', name: 'report.pdf', size: 3 },
  }));
  Object.assign(messages[1], { body: href, linkPreview: preview });
  mail.applyPage(device, { ...page, cursor: 2, messages });
  db.exec('DROP TRIGGER shared_erase; DROP TABLE shared_items; DROP TABLE shared_backfill');
  const hooks = installMocks();
  try {
    const upgraded = await import('../mailbox.ts?shared-upgrade');
    assert.equal(upgraded.sharedCounts(peer.id), undefined);
    upgraded.applyDeletion(device, messages[0]);
    const resumed = await import('../mailbox.ts?shared-resume');
    let counts;
    for (let i = 0; i < 10 && !counts; i++) counts = resumed.sharedCounts(peer.id);
    assert.equal(counts.files, 239);
    assert.deepEqual(resumed.sharedPage(peer.id, 'links').items[0].message.linkPreview, preview);
    assert.equal(resumed.sharedPage(peer.id, 'files').items[0].message.id, '240');
    await resumed.forget();
    assert.equal(resumed.sharedCounts(peer.id).files, 0);
  } finally { hooks.deregister(); }
});

test('equal timestamps, live arrivals and reply jumps preserve bounded, peer-scoped pages', () => {
  const other = { id: 'other', name: 'Other' };
  const image = { width: 120, height: 80 };
  const anchor = { sender: peer.id, id: '5' };
  const messages = Array.from({ length: 300 }, (_, i) => ({
    ...received, id: String(i + 2), image: i === 3 || i === 299 ? image : undefined,
    replyTo: i === 299 ? anchor : undefined,
  }));
  mail.applyPage(device, { ...page, contacts: [peer, other], cursor: 2,
    messages: [...messages, { ...received, sender: other.id, id: '5', image }] });
  const searched = useConversationHistory(mail.snapshot(), peer.id, anchor);
  assert.equal(searched.messages[4].id, anchor.id);
  assert.ok(searched.hasNewer);
  const missing = useConversationHistory(mail.snapshot(), peer.id, { sender: other.id, id: '5' });
  assert.equal(missing.messages.at(-1).id, '301');
  assert.equal(missing.hasNewer, false);
  selection = {};
  const read = () => useConversationHistory(mail.snapshot(), peer.id);
  const ids = view => view.messages.map(m => Number(m.id));
  const range = (start, length) => Array.from({ length }, (_, i) => start + i);
  const first = read();
  assert.deepEqual(ids(first), range(252, 50));
  assert.equal(first.before.id, '251');
  assert.equal(first.after, undefined);
  assert.deepEqual(first.gallery().map(m => m.id), ['5', '301']);
  assert.deepEqual(first.resolve(anchor), { ...received, id: '5', image });
  assert.equal(first.jumpTo({ sender: other.id, id: '5' }), false);

  first.setReadingBack(true);
  mail.applyPage(device, { ...page, cursor: 3, messages: [{ ...received, id: '302' }] });
  assert.deepEqual(ids(read()), ids(first));
  assert.ok(read().hasNewer);
  for (let i = 0; i < 4; i++) read().loadOlder();
  assert.deepEqual(ids(read()), range(52, 200));
  assert.equal(read().before.id, '51');
  assert.equal(read().after.id, '252');
  read().loadNewer();
  assert.deepEqual(ids(read()), range(102, 200));
  assert.ok(read().jumpTo(anchor));
  assert.equal(read().messages[4].id, anchor.id);
  assert.equal(read().hasOlder, false);
  assert.ok(read().hasNewer);
  read().latest();
  assert.deepEqual(ids(read()), range(253, 50));
  assert.equal(read().hasNewer, false);

  const draft = mail.enqueue(device, peer.id, 'Local');
  assert.deepEqual(mail.snapshot().messages.map(m => m.id), ['302', draft.id]);
  assert.equal(read().messages.at(-1).id, draft.id);
  assert.equal(mail.nextReceipts().some(r => r.seen), false);
});

test('Mac keeps the measured unread page when releasing the last group message to the live edge', () => {
  const messages = Array.from({ length: 300 }, (_, i) => ({
    ...received, recipient: room.id, id: String(i + 1), createdAt: i + 1,
  }));
  mail.applyGroupPage(device, { ...groupPage, cursor: 300, messages });
  mail.reconcileUnread({ [room.id]: 1 }, 1, { [room.id]: ['300'] });
  const first = mail.firstUnread(room.id);
  selection = {};
  const read = () => useConversationHistory(mail.snapshot(), room.id, undefined, true);
  // Resume from a distant page so the unread jump must load its own window.
  assert.ok(read().jumpTo(messages[0]));
  assert.ok(read().jumpTo(first));
  const anchored = read();
  assert.ok(anchored.hasOlder && !anchored.hasNewer);
  assert.equal(anchored.rows.at(-1).id, first.id);
  anchored.setReadingBack(false);
  assert.deepEqual(read().rows.map(m => m.id), anchored.rows.map(m => m.id));
  const next = { ...messages.at(-1), id: '301', createdAt: 301 };
  mail.applyGroupPage(device, { ...groupPage, cursor: 301, messages: [next] });
  assert.equal(read().rows.at(-1).id, next.id);
  read().loadOlder();
  assert.ok(read().rows.some(m => m.id === anchored.before.id));
});

test('acknowledged drafts remain visible when reading back and returning to the live end', () => {
  selection = {};
  const read = () => useConversationHistory(mail.snapshot(), peer.id);
  const drafts = Array.from({ length: 50 }, () => mail.enqueue(device, peer.id, 'Retry'));
  read().setReadingBack(true);
  const sent = drafts.map((m, i) => ({ ...m, id: 'ack' + i, status: 'sent', createdAt: 2 }));
  mail.applyPage(device, { ...page, cursor: 2, messages: sent });
  assert.deepEqual(read().messages.map(m => m.submissionId), drafts.map(m => m.id));
  read().setReadingBack(false);
  const late = { ...received, id: 'late', createdAt: sent.at(-1).createdAt + 1 };
  mail.applyPage(device, { ...page, cursor: 3, messages: [late] });
  assert.equal(read().messages.at(-1).id, late.id);
  assert.deepEqual(mail.snapshot().messages, [late]);
  const failed = mail.enqueue(device, peer.id, 'Old attempt');
  mail.markFailed(failed.id, true);
  const latest = { ...late, id: 'newer', createdAt: failed.createdAt + 1 };
  mail.applyPage(device, { ...page, cursor: 4, messages: [latest] });
  assert.equal(mail.snapshot().messages.at(-1).id, latest.id);
  assert.equal(read().messages.at(-2).status, 'failed');
});

test('a restored archive can rewind a matching cursor without discarding drafts, history or read state', () => {
  const queued = mail.enqueue(device, peer.id, 'Unsent');
  mail.markRead(peer.id, [received.id]);
  mail.ackReceipts(mail.nextReceipts());
  const rewind = { ...page, rewindFrom: 1, cursor: 0, more: true, messages: [] };
  assert.throws(() => mail.applyPage(device, { ...rewind, rewindFrom: undefined }));
  assert.throws(() => mail.applyPage(device, { ...rewind, rewindFrom: 2 }));
  assert.throws(() => mail.applyPage(device, { ...rewind, account: peer }));
  assert.throws(() => mail.applyPage(device, { ...rewind, messages: [received] }));
  assert.equal(mail.cursor(), 1);
  mail.applyPage(device, rewind);
  assert.equal(mail.cursor(), 0);
  assert.equal(thread().length, 2);
  mail.applyPage(device, page);
  assert.equal(mail.cursor(), 1);
  assert.deepEqual(mail.nextReceipts(), []);
  assert.equal(mail.nextDraft().id, queued.id);
  assert.equal(thread().length, 2);
});

test('desktop alert IDs follow local partial reads before the node acknowledges them', async t => {
  const os = Platform.OS;
  Platform.OS = 'windows';
  t.after(() => { Platform.OS = os; });
  const newer = { ...received, id: 'second', createdAt: 2 };
  const unreadIds = { peer: [newer.id, received.id] };
  const alerts = [];
  observeSync = value => { if (value?.device === device && value.unreadIds) alerts.push(value.unreadIds); };
  respond = ({ path }) => ({ status: 200, body: path === '/v1/activity' ? { ok: true } : {
    ...page, messages: [received, newer], cursor: 2, unreadRevision: 2, unreadCount: 2, unreadByPeer: { peer: 2 }, unreadIds,
  } });
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(alerts.at(-1), unreadIds);
  chat.markRead(peer.id, [received.id]);
  assert.deepEqual(alerts.at(-1), { peer: [newer.id] });
});

test('Mac waits for unread reconciliation across a delayed delivery ACK and a group revision retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const os = Platform.OS;
  Platform.OS = 'macos';
  t.after(() => { Platform.OS = os; });
  mail.ackReceipts(mail.nextReceipts());
  const ack = Promise.withResolvers(), retry = Promise.withResolvers();
  const incoming = { ...received, id: '2', createdAt: 2 };
  const post = { ...incoming, recipient: room.id, id: '3', createdAt: 3 };
  const baseline = { ...page, messages: [], canGroups: true, unreadRevision: 1, unreadCount: 0, unreadByPeer: {} };
  let phase = 'idle';
  respond = ({ path, body }) => {
    if (path === '/v1/activity') return ack.promise;
    if (path === '/v1/groups') {
      if (body.action === 'delivered') return { status: 200, body: { ok: true } };
      if (phase === 'idle') return { status: 200, body: { ...groupPage, unreadByPeer: {}, unreadRevision: 1 } };
      const messages = phase === 'arrival' ? [post] : [];
      phase = 'retry';
      return { status: 200, body: { ...groupPage, cursor: 8, unreadRevision: 3, messages } };
    }
    if (phase === 'retry') return retry.promise;
    return { status: 200, body: phase === 'idle' ? baseline : {
      ...baseline, messages: [incoming], cursor: 2, unreadRevision: 2, unreadCount: 1, unreadByPeer: { peer: 1 },
      unreadIds: { peer: [incoming.id] },
    } };
  };
  const transitions = [];
  let arriving;
  observeSync = (value, previous) => {
    if (value?.[peer.id]?.id || previous?.[peer.id]?.id) arriving = value?.[peer.id];
    if (typeof value === 'boolean' && typeof previous === 'boolean' && value !== previous) transitions.push(value);
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  assert.equal(chat.unreadPending, false);
  await setImmediate();
  transitions.length = 0;
  const poll = async () => { t.mock.timers.tick(1200); await setImmediate(); };
  await poll();
  assert.deepEqual(transitions, []);
  phase = 'arrival';
  await poll();
  assert.equal(published.at(-1), incoming.id);
  assert.equal(mail.firstUnread(peer.id), undefined);
  const rows = useConversationHistory(mail.snapshot(), peer.id).rows;
  assert.deepEqual(useArrivalDivider(true, peer.id, rows, 0, mail.firstUnread, arriving),
    { sender: peer.id, id: incoming.id });
  assert.equal(useArrivalDivider(true, peer.id, rows, 0, mail.firstUnread), undefined);
  assert.deepEqual(transitions, [true]);
  ack.resolve({ status: 200, body: { ok: true } });
  await setImmediate();
  assert.equal(published.at(-1), post.id);
  assert.equal(mail.firstUnread(room.id), undefined);
  assert.deepEqual(transitions, [true]);
  retry.resolve({ status: 200, body: {
    ...baseline, cursor: 2, unreadRevision: 3, unreadCount: 2, unreadByPeer: { peer: 1 },
    unreadIds: { peer: [incoming.id], [room.id]: [post.id] },
  } });
  await setImmediate();
  assert.deepEqual(transitions, [true, false]);
  assert.equal(arriving, undefined);
  assert.equal(mail.firstUnread(peer.id).id, incoming.id);
  assert.equal(mail.firstUnread(room.id).id, post.id);
});

test('a read during group sync clears immediately, survives offline relaunch and keeps the next arrival unread', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456 });
  const post = { ...received, recipient: room.id };
  const later = { ...post, id: 'later', createdAt: 2 };
  mail.applyGroupPage(device, { ...groupPage, messages: [post] });
  while (mail.nextReceipts().length) mail.ackReceipts(mail.nextReceipts());
  const stale = Promise.withResolvers();
  let online = true, seen = false;
  const totals = [], receipts = [];
  observeSync = value => { if (typeof value === 'number') totals.push(value); };
  const direct = { ...page, messages: [], canReadTime: true, canGroups: true,
    unreadByPeer: { peer: 1 }, unreadCount: 2, unreadRevision: 1, unreadIds: { peer: ['1'], [room.id]: ['1'] } };
  const groups = { ...groupPage, unreadRevision: 1 };
  let waiting = false;
  respond = ({ path, body }) => {
    if (!online) throw new Error('Offline');
    if (path.startsWith('/v1/sync?')) return { status: 200, body: seen ? {
      ...direct, unreadRevision: 3, unreadIds: { peer: ['1'], [room.id]: ['later'] },
    } : direct };
    if (body.action === 'read') {
      receipts.push(body);
      seen = true;
      return { status: 200, body: { ok: true } };
    }
    if (waiting) return stale.promise;
    return { status: 200, body: seen ? { ...groups, unreadRevision: 3, cursor: 8, messages: [later] } : groups };
  };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(totals, [2]);
  waiting = true;
  t.mock.timers.tick(1200);
  await setImmediate();
  const readAt = Date.now();
  chat.markRead(room.id, [post.id]);
  assert.deepEqual(totals, [2, 1]);
  online = false;
  stale.resolve({ status: 200, body: groups });
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.deepEqual(totals, [2, 1]);
  unmount();
  const restored = useMailbox(device, assert.fail, () => {}, {});
  assert.deepEqual(restored.unreadByPeer, { peer: 1 });
  await setImmediate();
  online = true;
  waiting = false;
  connected();
  await setImmediate();
  assert.deepEqual(receipts, [{ action: 'read', group: room.id, ids: ['1'], readAt: { 1: readAt } }]);
  assert.deepEqual(mail.unreadState().unreadByPeer, { peer: 1, [room.id]: 1 });
  restored.markRead(room.id, [later.id]);
  assert.deepEqual(mail.unreadState().unreadByPeer, { peer: 1 });
});

test('reading the original post offline cannot acknowledge a first bot alert issued while disconnected', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456 });
  mail.ackReceipts(mail.nextReceipts());
  const report = { ...received, recipient: room.id, botAuthorName: 'FV Bot' };
  const reply = { ...received, id: 'reply', recipient: room.id };
  mail.applyGroupPage(device, { ...groupPage, messages: [report, reply] });
  mail.markRead(room.id, [report.id, reply.id]);
  const reads = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: {
      ...page, messages: [], canGroups: true, canReadEditAlerts: true, canReadTime: true,
    } };
    if (body.action === 'read') {
      reads.push(body);
      return { status: 200, body: { ok: true } };
    }
    return { status: 200, body: groupPage };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].ids.sort(), [report.id, reply.id].sort());
  // For an original post, a timestamp after the unseen edit would make
  // the node's fallback for older apps clear the new alert on every device.
  assert.deepEqual(reads[0].readAt, { [reply.id]: 123456 });
});

test('offline bot report reads acknowledge the exposed entry only on nodes supporting it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456 });
  mail.ackReceipts(mail.nextReceipts());
  const reads = [];
  for (const supported of [true, false]) {
    const report = { ...received, recipient: room.id, botAuthorName: 'FV Bot', alertEntry: supported ? 42 : 44 };
    mail.applyGroupPage(device, { ...groupPage, messages: [report] });
    mail.markRead(room.id, albums.albumReadIds(report));
    respond = ({ path, body }) => {
      if (path.startsWith('/v1/sync?')) return { status: 200, body: {
        ...page, messages: [], canGroups: true, canReadEditAlerts: supported || undefined,
      } };
      if (body.action === 'read') {
        reads.push(body);
        return { status: 200, body: { ok: true } };
      }
      return { status: 200, body: groupPage };
    };
    useMailbox(device, assert.fail, () => {}, {});
    await setImmediate();
    unmount();
  }
  const read = { action: 'read', group: room.id, ids: ['1'] };
  assert.deepEqual(reads, [{ ...read, alertEntries: { 1: 42 } }, read]);
});

test('idle sync reuses exact unread IDs and falls back to the legacy query after a downgrade', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  const paths = [];
  const same = { ...page, messages: [], unreadCount: 1, unreadByPeer: { peer: 1 } };
  respond = ({ path }) => {
    paths.push(path);
    if (paths.length === 1) return { status: 200, body: { ...same, unreadRevision: 5, unreadIds: { peer: ['1'] } } };
    if (paths.length === 2) return { status: 200, body: { ...same, unreadRevision: 5 } };
    if (paths.length === 3) return { status: 400 };
    return { status: 200, body: same };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(1200);
    await setImmediate();
  }
  const plain = '/v1/sync?after=1';
  assert.deepEqual(paths, [plain, plain + '&unreadRevision=5', plain + '&unreadRevision=5', plain, plain]);
});

test('offline reaction reads survive restart and a path change retries only the observed alert', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  mail.ackReceipts(mail.nextReceipts());
  const sender = 'a'.repeat(64);
  const first = { sender, peer: sender, entry: 5, emoji: '🙌' };
  mail.rememberReactionAlerts([first]);
  respond = () => { throw new Error('Offline'); };
  const chat = useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  chat.markReactionsSeen(sender);
  await setImmediate();
  unmount();
  const observed = [];
  respond = ({ path, body }) => {
    if (path === '/v1/push') {
      observed.push(body.entries);
      if (observed.length === 1) throw new Error('Lost route');
      return { status: 200, body: { ok: true } };
    }
    return { status: 200, body: {
      ...page, messages: [], reactionAlerts: [first, { ...first, entry: 6, emoji: '👀' }],
    } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.deepEqual(observed, [[5]]);
  connected();
  await setImmediate();
  assert.deepEqual(observed, [[5], [5]]);
  assert.deepEqual(mail.nextReactionReads(), []);
});

test('equal totals with different unread revisions keep the last confirmed snapshot until the next wake', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mail.ackReceipts(mail.nextReceipts());
  mail.reconcileUnread({ peer: 1 }, 1, { peer: ['1'] });
  let polls = 0;
  respond = ({ path }) => {
    if (path.startsWith('/v1/sync?')) {
      polls++;
      return { status: 200, body: {
        ...page, messages: [], canGroups: true, unreadCount: 1, unreadByPeer: {},
        unreadRevision: polls, unreadIds: { [room.id]: [String(polls)] },
      } };
    }
    return { status: 200, body: { ...groupPage, unreadRevision: 3 } };
  };
  useMailbox(device, assert.fail, () => {}, {});
  await setImmediate();
  assert.equal(polls, 2);
  assert.deepEqual(mail.unreadState().unreadByPeer, { peer: 1 });
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(polls, 3);
  assert.deepEqual(mail.unreadState().unreadByPeer, { [room.id]: 1 });
});

test('the current gallery page promotes an existing thumbnail read and releases priority on close', async t => {
  const calls = [];
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers());
  const load = photoDownloads(t, id => {
    calls.push(id);
    return gates[calls.length - 1]?.promise ?? { status: 200, body: photo };
  });
  const item = id => ({ ...received, id, image: { width: 12, height: 8 } });
  const requests = ['a', 'b', 'c', 'tile', 'previous', 'current'].map(id => load(item(id)));
  await setImmediate();
  assert.deepEqual(calls, ['a', 'b', 'c']);
  const releasePrevious = activeChat.prioritizeMedia(galleryKey(item('previous')));
  const releaseCurrent = activeChat.prioritizeMedia(galleryKey(item('current')));
  releasePrevious(); // A closing panel can't clear the new viewer's priority.
  const opened = load(item('current'));
  gates[0].resolve({ status: 200, body: photo });
  await setImmediate();
  assert.deepEqual(calls, ['a', 'b', 'c', 'current']);
  releaseCurrent();
  const close = activeChat.prioritizeMedia(galleryKey(item('previous')));
  close();
  for (const gate of gates.slice(1)) gate.resolve({ status: 200, body: photo });
  await Promise.all(requests);
  assert.equal(await opened, await requests.at(-1));
  assert.deepEqual(calls, ['a', 'b', 'c', 'current', 'tile', 'previous']);
});
