import { useEffect, type ComponentType } from 'react';
import { webAdmin } from '../../../../mobile/adminSignIn';
import { settingsTitles, type SettingsSection } from '../../../../mobile/settingsSections';
import { useAppearance } from '../../../../mobile/appearance';
import { ChatContext } from '../../../../mobile/chatContext';
import { contacts, history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

type Scenario = 'invitation' | 'edit' | 'profile' | 'bio' | 'demo-profile' | 'demo' | 'account' | 'logout'
  | 'github' | 'dark' | 'back' | 'support' | 'navigation';

function panel(scenario: Scenario, section?: SettingsSection) {
  const profile = ['edit', 'bio', 'profile', 'demo-profile'].includes(scenario);
  const demo = ['demo-profile', 'demo', 'github', 'dark', 'back'].includes(scenario);
  const chat = makeChat({
    contacts: demo ? contacts : [...contacts, { id: 'me', name: 'Saved Messages', saved: true }],
    messages: history(), unreadByPeer: { jo: 1, milo: 1 },
    connection: demo ? 'demo' : 'online',
    ...(scenario === 'bio' && { account: { id: 'me', name: 'Demo', bio: 'Weekend hikes and coffee by the river.' } }),
    ...(!demo && {
      requests: { incoming: [], outgoing: [], async invite() { return ''; }, async change() {}, add() {}, setSharing() {} },
      setHideSenderByDefault() {}, canSyncForwarding: true,
      notifications: { enabled: true, previews: true, busy: false, supported: true, offer: scenario === 'navigation', change() {}, dismiss() {} },
      setPhotoQuality() {}, setVideoQuality() {}, canSyncMediaQuality: true,
      nodePath: 'direct' as const, nodeVersion: '1.1.2',
      setPinsAsRows() {}, canSyncPinLayout: true,
      async updateName() {}, async updatePhoto() {}, canEditBio: true, async setBio() {},
    }),
    news: section === 'chats' ? { subscribed: false, readThrough: 0 } : undefined,
    webAdmin: section === 'node' ? webAdmin('owner') : undefined,
    people: scenario === 'invitation' || section === 'node' ? {
      async invite() { throw new Error('Expanding must never create a grant'); }, async cancel() {},
    } : undefined,
  });
  return function Panel() {
    const { setMode } = useAppearance();
    useEffect(() => {
      setMode(demo || scenario === 'navigation' ? 'system' : 'light');
      const steps = scenario === 'navigation' ? ['.win-footer button'] :
        ['.win-menu-trigger', profile ? '.win-menu-account' : '.win-menu [aria-keyshortcuts="Control+,"]'];
      if (section) steps.push(section === 'media' ? '[data-testid="open-media-quality"]' : '[data-testid="settings-' + section + '"]');
      if (scenario === 'edit') steps.push('.win-display-name button');
      if (scenario === 'bio') steps.push('.win-profile-bio button');
      if (scenario === 'logout') steps.push('[data-testid="settings-account"]', '[data-testid="settings-logout"]');
      if (scenario === 'invitation') steps.push('[data-testid="settings-node"]', '[data-testid="settings-invite"]');
      if (scenario === 'support') steps.push('[data-testid="settings-support"]');
      if (scenario === 'github' || scenario === 'dark' || scenario === 'back') {
        steps.push('[data-testid="settings-appearance"]', '[data-testid="theme-githubLight"]');
        if (scenario !== 'github') steps.push('[data-testid="theme-oneDark"]');
        if (scenario === 'back') steps.push('.win-close[aria-label="Back"]');
      }
      let frame: number;
      function next() {
        const control = document.querySelector<HTMLElement>(steps[0]);
        if (control) {
          steps.shift();
          control.click();
        }
        if (steps.length) frame = requestAnimationFrame(next);
        else if (scenario === 'invitation' || scenario === 'support') {
          frame = requestAnimationFrame(() => control?.closest('.win-setting-invite,details')?.scrollIntoView({ block: 'end' }));
        }
      }
      frame = requestAnimationFrame(next);
      return () => cancelAnimationFrame(frame);
    }, [setMode]);
    return <ChatContext.Provider value={chat}>
      <Inbox focused invitation={null} dismiss={() => {}} />
    </ChatContext.Provider>;
  };
}

async function verifySettings() {
  async function settle() {
    await new Promise(requestAnimationFrame);
    await document.activeViewTransition?.finished;
  }
  const escape = () => document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  if (!document.querySelector('.win-alert-settings')?.checkVisibility()) throw Error('Setup missed Notifications');
  escape();
  await settle();
  const index = document.querySelector<HTMLElement>('.win-settings')!;
  const rows = index.querySelectorAll<HTMLButtonElement>('.win-setting-destination');
  const controls = ['[data-testid="pins-as-rows"]', '[data-testid="open-themes"]', '.win-alert-settings',
    '[data-testid="photo-quality-high"]', '[data-testid="settings-logout"]', '[data-testid="node-version"]'];
  if (rows.length !== controls.length) throw Error('Missing Settings destinations');
  index.querySelector<HTMLElement>('[data-testid="settings-support"]')!.click();
  index.scrollTop = 120;
  const offset = index.scrollTop;
  if (!offset) throw Error('Expected a scrolled Settings index');
  const scheme = () => document.documentElement.style.colorScheme;
  const system = scheme();
  for (const [i, row] of rows.entries()) {
    row.focus({ preventScroll: true });
    row.click();
    await settle();
    const control = document.querySelector<HTMLElement>(controls[i]);
    if (!control?.checkVisibility() || index.checkVisibility()) throw Error('Failed to open ' + row.innerText);
    if (control.dataset.testid === 'open-themes') {
      const timestamps = document.querySelector<HTMLInputElement>('[data-testid="show-timestamps"]')!;
      timestamps.click();
      await settle();
      if (document.querySelectorAll('.win-conversation-sample .chat-timestamp').length !== (timestamps.checked ? 2 : 0)) {
        throw Error('Chat preview missed a timestamp change');
      }
      timestamps.click();
      document.querySelector<HTMLButtonElement>('[data-testid="theme-oneDark"]')!.click();
      await settle();
      if (scheme() !== 'dark') throw Error('Dark preview missing');
    }
    if (control.dataset.testid === 'settings-logout') {
      control.click();
      await settle();
      if (!document.querySelector('.win-logout-confirm')) throw Error('Missing logout confirmation');
      escape();
      await settle();
      if (document.activeElement?.getAttribute('data-testid') !== 'settings-logout') throw Error('Escape left Account');
    }
    if (i % 2) escape();
    else document.querySelector<HTMLButtonElement>('.win-close[aria-label="Back"]')!.click();
    await settle();
    if (scheme() !== system) throw Error('Theme preview persisted after leaving Appearance');
    if (document.activeElement !== row || index.scrollTop !== offset) throw Error('Lost selection after ' + row.innerText);
  }
  const saved = index.querySelector<HTMLButtonElement>('[data-testid="settings-saved"]')!;
  saved.focus({ preventScroll: true });
  saved.click();
  await settle();
  if (!document.querySelector('[aria-label="Back to Settings"]') || index.checkVisibility()) {
    throw Error('Saved Messages lost its Settings origin');
  }
  escape();
  await settle();
  if (!index.checkVisibility() || document.activeElement !== saved || index.scrollTop !== offset) {
    throw Error('Saved Messages reset its Settings parent');
  }
  escape();
  await settle();
  if (document.querySelector('dialog[open]')) throw Error('Direct Settings opened a stale drawer');
  document.querySelector<HTMLButtonElement>('.win-menu-trigger')!.click();
  const menu = document.querySelector<HTMLDialogElement>('.win-menu[open]')!;
  const contacts = menu.querySelector<HTMLButtonElement>('[data-target="contacts"]')!;
  contacts.click();
  await Promise.allSettled(menu.getAnimations({ subtree: true }).map(a => a.finished));
  await settle();
  const person = document.querySelector<HTMLButtonElement>('.win-member')!;
  person.focus({ preventScroll: true });
  person.click();
  await settle();
  if (!document.querySelector('[aria-label="Back to Contacts"]')) throw Error('Contact lost its origin');
  escape();
  await settle();
  if (document.activeElement !== person || !person.checkVisibility()) throw Error('Contacts lost its place');
  escape();
  await settle();
  if (!document.querySelector('.win-menu[open]') || !document.activeElement?.matches('[data-target="contacts"]')) {
    throw Error('Contacts did not restore its drawer item');
  }
}
Object.assign(window, { verifySettings });

export const cases: Record<string, ComponentType> = {
  ...Object.fromEntries((Object.keys(settingsTitles) as SettingsSection[]).flatMap(section =>
    [375, 930].map(width => ['detail-' + section + '-' + width, panel('account', section)]))),
  'settings-nav-375': panel('navigation'), 'settings-nav-930': panel('navigation'),
  91: panel('invitation'), 92: panel('invitation'),
  107: panel('edit'), 108: panel('edit'), 109: panel('profile'), 110: panel('profile'),
  111: panel('demo-profile'), 112: panel('demo'), 113: panel('account'), 114: panel('account'),
  115: panel('logout'), 116: panel('logout'), 117: panel('demo'),
  134: panel('github'), 135: panel('demo'), 136: panel('dark'),
  137: panel('github'), 138: panel('demo'), 139: panel('dark'), 140: panel('back'),
  'support-375': panel('support'), 'support-930': panel('support'),
  'bio-375': panel('bio'), 'bio-930': panel('bio'),
};
