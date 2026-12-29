import { useState } from 'react';
import { flushSync } from 'react-dom';
import { ChatContext } from '../../../../mobile/chatContext';
import type { CallActions, LiveCall } from '../../../../mobile/calling';
import { prepareCallAudio } from '../../../../mobile/prepareCallAudio';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const log: string[] = [];
const notice = 'Your contact can see your IP address. Either person’s node can forward encrypted audio if needed.';
const calls: CallActions = {
  connectionNotice: notice,
  canCall: id => id === 'river', busy: false, missed: 2,
  start: (id, kind) => log.push(id + '/' + kind),
  openHistory: () => log.push('history'),
  closeHistory: () => log.push('close'),
  historyOpen: false,
  history: [
    { id: '1', peer: 'river', kind: 'voice', incoming: true, startedAt: 1000, durationMs: 0, outcome: 'missed' },
    { id: '2', peer: 'river', kind: 'video', incoming: false, startedAt: 2000, durationMs: 72000, outcome: 'completed' },
  ],
  answer: (id, kind) => log.push('answer/' + id + '/' + kind),
  end: id => log.push('end/' + id),
  mute: (id, on) => log.push('mute/' + id + '/' + on),
  chooseAudioRoute: id => log.push('output/' + id),
  minimize: (id, on) => log.push('mini/' + id + '/' + on),
};
const chat = makeChat({
  connection: 'online',
  messages: Array.from({ length: 48 }, (_, i) => ({
    id: 'row' + i, recipient: 'me', sender: 'river', createdAt: Date.now() - (50 - i) * 1000,
    status: 'received', body: 'Message ' + i,
  })),
});

async function settle() {
  await new Promise(requestAnimationFrame);
  await document.activeViewTransition?.finished;
}

async function exercise(update: (value: CallActions) => void) {
  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const handset = () => get('button[aria-label="Call River Park"]');
  const click = (selector: string, label: string) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(selector + ' button')];
    const button = buttons.find(b => b.textContent?.trim() === label);
    if (!button) throw Error(`Missing ${label} among ${buttons.map(b => b.textContent)}`);
    button.click();
  };
  if (get('.win-menu').textContent?.includes('Calls')) throw Error('Unexpected call history');
  get('.win-menu-trigger').click();
  update(calls);
  await settle();
  click('.win-menu', 'Calls · 2 missed');
  await Promise.allSettled(get('.win-menu').getAnimations({ subtree: true }).map(a => a.finished));
  await settle();
  if (log.join() !== 'history' || get('dialog[open]')) throw Error('History must open after the menu closes');
  update({ ...calls, historyOpen: true });
  await settle();
  if (!get('.call-record').textContent?.includes('1:12')) throw Error('Expected most recent call first');
  click('.call-history', 'Missed');
  await settle();
  if (document.querySelectorAll('.call-contact').length !== 1) throw Error('Expected only missed calls');
  get('.call-contact').click();
  if (log.pop() !== 'close') throw Error('History must close on navigation');
  update(calls);
  await settle();
  if (!handset().nextElementSibling?.matches('.chat-find')) throw Error('Missing handset before Search');
  const editor = get('textarea[aria-label="Message"]') as HTMLTextAreaElement;
  editor.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Keep my draft');
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const list = get('.chat-scroll');
  list.scrollTop = 95;
  await settle();
  handset().click();
  await settle();
  if (get('dialog[open]').textContent?.includes('Video call')) throw Error('Unimplemented camera advertised');
  if (!get('dialog[open]').textContent?.includes(notice)) throw Error('No disclosure before calling');
  (get('dialog[open]') as HTMLDialogElement).requestClose();
  await settle();
  if (document.activeElement !== editor || editor.value !== 'Keep my draft' || list.scrollTop !== 95 ||
      log.join() !== 'history') throw Error('Cancel changed draft, focus, position or call state');
  handset().focus();
  handset().click();
  await settle();
  update({ ...calls, busy: true });
  await settle();
  if (!handset() || get('dialog[open]')) throw Error('Stale chooser or missing handset during an active call');
  handset().click();
  await settle();
  if (!get('dialog[open] [role=status]') || get('dialog[open]').textContent?.includes('Voice call')) throw Error('Missing busy reason');
  update(calls);
  await settle();
  click('dialog[open]', 'OK');
  await settle();
  if (log.length !== 1 || get('dialog[open]')) throw Error('Availability changed the meaning of OK');
  const call: LiveCall = { id: 'abc', peer: 'river', kind: 'video', phase: 'incoming', muted: false, minimized: false };
  function live(fields: Partial<LiveCall>) {
    update({ ...calls, video: true, busy: true, current: { ...call, ...fields } });
  }
  editor.focus();
  const video = document.createElement('video');
  const pauses: string[] = [];
  video.pause = () => pauses.push('pause');
  document.body.appendChild(video);
  live({});
  if (!get('.voice-call').textContent?.includes(notice) ||
      get('.voice-call .answer').getBoundingClientRect().bottom > innerHeight) throw Error('Disclosure or answer missing');
  video.dispatchEvent(new Event('play'));
  if (pauses.length) throw Error('Incoming ring interrupted playback');
  if (get('.voice-call .answer').textContent !== 'Audio only' ||
      document.querySelectorAll('.voice-call .answer').length !== 1 || log.length !== 1) throw Error('Incoming privacy');
  click('.voice-call', 'Audio only');
  const decisions: string[] = [];
  const privacy = {
    incoming: true, peer: call.peer, title: 'Before your first call', message: 'Check the disclosure',
    cancel: () => decisions.push('cancel'), continue: () => decisions.push('continue'),
  };
  // A controller on the previous privacy flow still requests confirmation.
  update({ ...calls, connectionNotice: undefined, current: call, privacy, busy: true });
  if (!get('.call-privacy')?.textContent?.includes('River Park') || document.activeElement?.textContent !== 'Cancel')
    throw Error('Expected the named call disclosure with safe initial focus');
  const back = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  get('.call-privacy').dispatchEvent(back);
  live({});
  if (!back.defaultPrevented || !get('.voice-call .answer') || decisions.join() !== 'cancel' || pauses.length)
    throw Error('Escape must cancel only the disclosure and keep ringing');
  update({ ...calls, connectionNotice: undefined, current: call, privacy, busy: true });
  click('.call-privacy', 'Continue');
  if (decisions.join() !== 'cancel,continue') throw Error('Continue lost the synchronous click');
  await prepareCallAudio();
  if (pauses.join() !== 'pause') throw Error('Answer did not pause video');
  live({ phase: 'connecting' });
  if (get('.voice-call').textContent?.includes(notice)) throw Error('Lingering disclosure');
  video.dispatchEvent(new Event('play'));
  video.muted = true;
  video.dispatchEvent(new Event('play'));
  video.remove();
  if (pauses.join() !== 'pause,pause') throw Error('Call must block audible playback only');
  if (get('.call-output')) throw Error('Output picker available before connection');
  live({ phase: 'active', connectedAt: Date.now(), route: 'direct', audioRoute: 'wired' });
  const output = get('.call-output');
  if (output.textContent !== 'Headphones' || output.scrollWidth > output.clientWidth) throw Error('Audio route missing or clipped');
  output.focus();
  output.click();
  if (log.pop() !== 'output/abc') throw Error('Wrong call for output picker');
  click('.voice-call', 'Mute');
  live({ phase: 'reconnecting', muted: true, route: 'direct' });
  if (get('.call-output')) throw Error('Stale picker during reconnect');
  if (get('.voice-call').textContent?.includes('Direct')) throw Error('Stale call route');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  get('.voice-call').dispatchEvent(escape);
  if (!escape.defaultPrevented) throw Error('Escape can close another dialog under the call');
  await settle();
  live({ phase: 'active', minimized: true, muted: true });
  await settle();
  if (document.activeElement !== editor) throw Error('Minimizing lost the draft focus');
  if (list.getBoundingClientRect().top < get('.call-strip').getBoundingClientRect().bottom) throw Error('Call covers messages');
  get('.call-strip .end').click();
  update(calls);
  await settle();
  if (get('.voice-call') || get('.call-strip') || editor.value !== 'Keep my draft' || list.scrollTop !== 95)
    throw Error('Minimized end moved the chat');
  if (log.splice(1).join() !== 'answer/abc/voice,mute/abc/true,mini/abc/true,end/abc') throw Error('Unexpected call action');
  live({ phase: 'ringing', kind: 'voice' });
  update({ ...calls, video: true });
  if (!get('.voice-call').textContent?.includes('Call ended')) throw Error('Missing end confirmation');
  (get('.voice-call') as HTMLDialogElement).requestClose();
  await settle();
  await settle();
  handset().click();
  await settle();
  if (get('dialog[open]').textContent?.includes('Video call')) throw Error('Video needs a native renderer');
  click('dialog[open]', 'Voice call');
  await settle();
  get('.chat-person').click();
  await settle();
  click('.win-peer-profile', 'Call');
  await settle();
  if (!get('dialog[open]').textContent?.includes(notice)) throw Error('Profile bypassed disclosure');
  if (get('dialog[open]').textContent?.includes('Video call')) throw Error('Profile offered an unsupported call');
  click('dialog[open]', 'Voice call');
  if (log.join() !== 'history,river/voice,river/voice') throw Error('Unexpected call dispatch ' + log);
}

function Calls() {
  const [actions, update] = useState<CallActions>();
  Object.assign(window, { verifyCalls: () => exercise(value => flushSync(() => update(value))) });
  return <ChatContext.Provider value={{ ...chat, calls: actions }}>
    <Inbox focused invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}

export const cases = { 'calls-375': Calls, 'calls-540': Calls, 'calls-930': Calls };
