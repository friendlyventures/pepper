import { useState } from 'react';
import { flushSync } from 'react-dom';
import { ChatContext } from '../../../../mobile/chatContext';
import type { CallActions, LiveCall } from '../../../../mobile/calling';
import { prepareCallAudio } from '../../../../mobile/prepareCallAudio';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

const log: string[] = [];
const presentations: string[] = [];
const calls: CallActions = {
  presented: id => presentations.push(id),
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
  screen: (id, on) => log.push('screen/' + id + '/' + on),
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
  const callback = () => get('.chat-call-event button');
  const click = (selector: string, label: string) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(selector + ' button')];
    const button = buttons.find(b => b.getAttribute('aria-label') === label || b.textContent?.trim() === label);
    if (!button) throw Error(`Missing ${label} among ${buttons.map(b => b.textContent)}`);
    button.click();
  };
  if (get('.win-menu').textContent?.includes('Calls')) throw Error('Unexpected call history');
  get('.win-menu-trigger').click();
  update(calls);
  await settle();
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const waitSlide = async () => {
    await Promise.allSettled((get('.call-history')?.getAnimations() ?? []).map(a => a.finished));
    await settle();
  };
  const fromMenu = () => {
    click('.win-menu', 'Calls · 2 missed');
    update({ ...calls, historyOpen: true });
  };
  // update() commits synchronously. Inspect motion before a background
  // compositor can advance the entire transition between two frames.
  fromMenu();
  if (log.join() !== 'history' || get('dialog[open]')) throw Error('Calls should cover the menu');
  if (motion && !get('.call-history').getAnimations().length) throw Error('Missing Calls push');
  await waitSlide();
  if (!document.activeElement?.matches('[aria-label="Back to menu"]')) throw Error('Calls did not take keyboard focus');
  if (!get('.call-record').textContent?.includes('1:12')) throw Error('Expected most recent call first');
  const longHistory = { ...calls, historyOpen: true, history: Array.from({ length: 78 }, (_, i) =>
    ({ ...calls.history[i % 2], id: 'call' + i, startedAt: 1000 + i })) };
  update(longHistory);
  await settle();
  const recordsList = () => get('.call-records');
  recordsList().scrollTop = 1415;
  click('.call-history', 'Missed');
  await settle();
  recordsList().scrollTop = 1079;
  click('.call-history', 'Back to menu');
  if (log.pop() !== 'close') throw Error('Back did not leave history');
  update({ ...longHistory, historyOpen: false });
  if (motion && !get('.call-history')?.getAnimations().length) throw Error('Missing Calls pop');
  await waitSlide();
  if (!get('.win-menu[open]') || !document.activeElement?.matches('[data-calls]')) throw Error('Back lost the menu');
  click('.win-menu', 'Calls · 2 missed');
  log.pop();
  update(longHistory);
  await settle();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
  if (log.pop() !== 'close') throw Error('Escape did not interrupt history');
  update({ ...longHistory, historyOpen: false });
  await settle();
  update(longHistory);
  await waitSlide();
  if (get('dialog[open]') || !get('.call-history')) throw Error('Interrupted pop reactivated the drawer');
  if (document.querySelectorAll('.call-contact').length !== 39 || recordsList().scrollTop !== 1079)
    throw Error('Reopening Calls lost the missed filter or scroll position');
  click('.call-history', 'All');
  await settle();
  if (recordsList().scrollTop !== 1415) throw Error('Switching call filters lost the all calls position');
  update({ ...calls, historyOpen: true });
  await settle();
  click('.call-history', 'Missed');
  await settle();
  if (document.querySelectorAll('.call-contact').length !== 1) throw Error('Expected only missed calls');
  get('.call-contact').click();
  await settle();
  if (log.pop() !== 'close') throw Error('History must close on navigation');
  update(calls);
  await waitSlide();
  if (get('.win-menu[open]')) throw Error('Choosing a conversation returned to the menu');
  get('.chat-head [aria-label="Back to Calls"]').click();
  await settle();
  if (log.pop() !== 'history') throw Error('Conversation lost its Calls origin');
  update({ ...calls, historyOpen: true });
  await waitSlide();
  if (!get('.call-history [aria-label="Back to menu"]') ||
    !get('.call-history .win-segments[data-missed=true]')) throw Error('Back lost the Calls filter or menu');
  get('.call-contact').click();
  await settle();
  if (log.pop() !== 'close') throw Error('Re-entering chat did not close history');
  update(calls);
  await waitSlide();
  if (get('.chat-head [aria-label="Call River Park"]') || !get('.chat-head .chat-find')) throw Error('Expected profile entry, no handset');
  const editor = get('textarea[aria-label="Message"]') as HTMLTextAreaElement;
  editor.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Keep my draft');
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const list = get('.chat-scroll');
  list.scrollTop = 95;
  await settle();
  const records = list.querySelectorAll<HTMLElement>('.chat-call-event');
  if (records.length !== 2 || !records[0].textContent?.includes('Missed voice call') ||
      !records[1].textContent?.includes('Outgoing video call · 1:12')) throw Error('Transcript call history out of order');
  records[0].querySelector('button')!.click();
  await settle();
  if (!get('dialog[open]').textContent?.includes('Voice call')) throw Error('Call back must open the chooser');
  (get('dialog[open]') as HTMLDialogElement).requestClose();
  await settle();
  if (document.activeElement !== editor || list.scrollTop !== 95 || editor.value !== 'Keep my draft' ||
      log.join() !== 'history') throw Error('Transcript call back disturbed the conversation');
  callback().click();
  await settle();
  if (!document.activeElement?.matches('button[aria-label="Cancel"]') ||
      get('.call-choices').textContent !== 'Voice callVideo call') throw Error('Expected only voice and video with safe focus');
  update({ ...calls, busy: true });
  await settle();
  click('dialog[open]', 'Voice call');
  await settle();
  if (!get('dialog[open] [role=alert]')) throw Error('Missing busy reason');
  update(calls);
  await settle();
  get('dialog[open] button[aria-label="Cancel"]').click();
  await settle();
  if (log.length !== 1 || get('dialog[open]')) throw Error('Availability change started a call');
  const call: LiveCall = { id: 'abc', peer: 'river', kind: 'video', phase: 'incoming', muted: false, minimized: false };
  function live(fields: Partial<LiveCall>) {
    update({ ...calls, video: true, busy: true, current: { ...call, ...fields } });
  }
  editor.focus();
  const video = document.createElement('video');
  const pauses: string[] = [];
  video.pause = () => pauses.push('pause');
  document.body.appendChild(video);
  // The renderer still receives calls while the shell is locked. Unlocking
  // should only acknowledge the invitation that's actually on screen.
  function hidden(value: boolean) {
    document.documentElement.toggleAttribute('data-window-hidden', value);
    document.dispatchEvent(new Event('pepper-window-visibility'));
  }
  hidden(true);
  live({ id: 'cancelled' });
  await settle();
  await settle();
  if (presentations.length) throw Error('Hidden invitation reported as shown');
  hidden(false);
  live({});
  await settle();
  await settle();
  hidden(true);
  hidden(false);
  live({});
  await settle();
  await settle();
  if (presentations.join() !== 'abc') throw Error('Unexpected presentations: ' + presentations);
  if (get('.voice-call .answer').getBoundingClientRect().bottom > innerHeight) throw Error('Answer missing');
  video.dispatchEvent(new Event('play'));
  if (pauses.length) throw Error('Incoming ring interrupted playback');
  if (get('.voice-call .answer').textContent !== 'Audio only' ||
      document.querySelectorAll('.voice-call .answer').length !== 1 || log.length !== 1) throw Error('Incoming privacy');
  click('.voice-call', 'Audio only');
  await prepareCallAudio();
  if (pauses.join() !== 'pause') throw Error('Answer did not pause video');
  live({ phase: 'connecting' });
  video.dispatchEvent(new Event('play'));
  video.muted = true;
  video.dispatchEvent(new Event('play'));
  video.remove();
  if (pauses.join() !== 'pause,pause') throw Error('Call must block audible playback only');
  if (get('.call-output')) throw Error('Output picker available before connection');
  live({ phase: 'active', connectedAt: Date.now(), route: 'direct', audioRoute: 'wired' });
  const output = get('.call-output');
  if (output.getAttribute('aria-label') !== 'Audio output, Headphones' || output.scrollWidth > output.clientWidth) throw Error('Audio route missing or clipped');
  output.focus();
  output.click();
  if (log.pop() !== 'output/abc') throw Error('Wrong call for output picker');
  click('.voice-call', 'Mute');
  const endPosition = () => get('.voice-call .end').getBoundingClientRect().left;
  const endBeforeSharing = endPosition();
  const visual = { ready: true, local: 'off', remote: 'off', camera: true, screen: true } as const;
  live({ phase: 'active', route: 'direct', visual: { ...visual, pending: true, pendingSource: 'screen' } });
  if (!get('.voice-call section').textContent?.includes('Preparing to share')) throw Error('Missing share preparation');
  live({ phase: 'active', route: 'direct', visual: { ...visual, local: 'screen' } });
  if (!get('.voice-call section').textContent?.includes('Sharing your screen') ||
      !get('.voice-call header [aria-label="Direct call"]')) throw Error('Missing sharing state or route');
  if (endPosition() !== endBeforeSharing) throw Error('Sharing moved End');
  click('.voice-call', 'Stop sharing');
  if (log.pop() !== 'screen/abc/false') throw Error('Wrong share stopped');
  live({ phase: 'reconnecting', muted: true, route: 'direct' });
  if (endPosition() !== endBeforeSharing) throw Error('Reconnecting moved End');
  if (get('.call-output')) throw Error('Stale picker during reconnect');
  if (get('.voice-call [aria-label="Direct call"]')) throw Error('Stale call route');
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
  live({ phase: 'failed', failure: 'No answer', visual: { ...visual, local: 'screen' } });
  await settle();
  if (get('.voice-call [role=alert]').textContent !== 'No answer' || document.querySelectorAll('.voice-call button').length !== 1)
    throw Error('Failed call must only offer Close');
  get('.voice-call button[aria-label="Close"]').click();
  if (log.pop() !== 'end/abc') throw Error('Failed call was minimized');
  update(calls);
  await settle();
  if (get('.voice-call')) throw Error('Failure followed by a second end confirmation');
  editor.focus();
  live({ phase: 'failed', minimized: true, failure: 'Call declined' });
  if (document.activeElement !== editor || !get('.call-strip [role=alert]').textContent?.includes('Call declined') ||
      document.querySelectorAll('.call-strip button').length !== 1) throw Error('Minimized failure stole focus or retained controls');
  update(calls);
  await settle();
  callback().click();
  await settle();
  click('dialog[open]', 'Video call');
  await settle();
  if (!get('dialog[open] [role=alert]') || log.length !== 1) throw Error('No renderer must not start a call');
  click('dialog[open]', 'Voice call');
  await settle();
  get('.chat-person').click();
  await settle();
  const actions = [...document.querySelectorAll('.profile-call-actions button')].map(node => node.textContent);
  if (actions.join() !== 'Voice,Video,Search') throw Error('Missing profile actions: ' + actions);
  click('.profile-call-actions', 'Video');
  await settle();
  if (!get('.win-profile-body [role=alert]') || get('dialog[open]')) throw Error('Unavailable video must explain without placing a call');
  click('.profile-call-actions', 'Voice');
  await settle();
  if (get('.profile-call-actions') || list.scrollTop !== 95 || editor.value !== 'Keep my draft' ||
      document.activeElement !== editor) throw Error('Profile call did not return to the existing transcript');
  if (log.join() !== 'history,river/voice,river/voice') throw Error('Unexpected call dispatch ' + log);
  update({ ...calls, historyOpen: true });
  await settle();
  get('.call-record [aria-label="Call River Park"]').click();
  await settle();
  click('.call-choices', 'Voice call');
  if (log.slice(-2).join() !== 'river/voice,close') throw Error('Redial left history open');
  update(calls);
  await settle();
  if (get('dialog[open]') || list.scrollTop !== 95 || editor.value !== 'Keep my draft') throw Error('Redial disturbed the transcript');
}

function Calls() {
  const [actions, update] = useState<CallActions>();
  Object.assign(window, { verifyCalls: () => exercise(value => flushSync(() => update(value))) });
  return <ChatContext.Provider value={{ ...chat, calls: actions }}>
    <Inbox focused invitation={null} dismiss={() => {}} />
  </ChatContext.Provider>;
}

export const cases = { 'calls-375': Calls, 'calls-540': Calls, 'calls-930': Calls };
