import { useEffect, type ComponentType } from 'react';
import { useAppearance } from '../../../../mobile/appearance';
import { ChatContext } from '../../../../mobile/chatContext';
import { contacts, history } from '../../src/Demo';
import { Inbox } from '../../src/Sidebar';
import { makeChat } from './fixtures';

type Scenario = 'invitation' | 'edit' | 'profile' | 'bio' | 'demo-profile' | 'demo' | 'account' | 'logout'
  | 'github' | 'dark' | 'collapse' | 'support';

function panel(scenario: Scenario) {
  const profile = ['edit', 'bio', 'profile', 'demo-profile'].includes(scenario);
  const demo = ['demo-profile', 'demo', 'github', 'dark', 'collapse'].includes(scenario);
  const chat = makeChat({
    contacts: demo ? contacts : [...contacts, { id: 'me', name: 'Saved Messages', saved: true }],
    messages: history(), unreadByPeer: { jo: 1, milo: 1 },
    connection: demo ? 'demo' : 'online',
    ...(scenario === 'bio' && { account: { id: 'me', name: 'Demo', bio: 'Weekend hikes and coffee by the river.' } }),
    ...(!demo && {
      requests: { incoming: [], outgoing: [], async invite() { return ''; }, async change() {}, add() {}, setSharing() {} },
      setHideSenderByDefault() {}, canSyncForwarding: true,
      setPinsAsRows() {}, canSyncPinLayout: true,
      async updateName() {}, async updatePhoto() {}, canEditBio: true, async setBio() {},
    }),
    people: scenario === 'invitation' ? {
      async invite() { throw new Error('Expanding must never create a grant'); }, async cancel() {},
    } : undefined,
  });
  return function Panel() {
    const { setMode } = useAppearance();
    useEffect(() => {
      setMode(demo ? 'system' : 'light');
      const steps = ['.win-menu-trigger', profile ? '.win-menu-account' : '.win-menu [aria-keyshortcuts="Control+,"]'];
      if (scenario === 'edit') steps.push('.win-display-name button');
      if (scenario === 'bio') steps.push('.win-profile-bio button');
      if (scenario === 'logout') steps.push('[data-testid="settings-logout"]');
      if (scenario === 'invitation') steps.push('[data-testid="settings-invite"]');
      if (scenario === 'support') steps.push('[data-testid="settings-support"]');
      if (scenario === 'github' || scenario === 'dark' || scenario === 'collapse') {
        steps.push('[data-testid="open-themes"]', '[data-testid="theme-githubLight"]');
        if (scenario !== 'github') steps.push('[data-testid="theme-oneDark"]');
        if (scenario === 'collapse') steps.push('[data-testid="open-themes"]');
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
          frame = requestAnimationFrame(() => control?.closest('section,details')?.scrollIntoView({ block: 'end' }));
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

export const cases: Record<string, ComponentType> = {
  91: panel('invitation'), 92: panel('invitation'),
  107: panel('edit'), 108: panel('edit'), 109: panel('profile'), 110: panel('profile'),
  111: panel('demo-profile'), 112: panel('demo'), 113: panel('account'), 114: panel('account'),
  115: panel('logout'), 116: panel('logout'), 117: panel('demo'),
  134: panel('github'), 135: panel('demo'), 136: panel('dark'),
  137: panel('github'), 138: panel('demo'), 139: panel('dark'), 140: panel('collapse'),
  'support-375': panel('support'), 'support-930': panel('support'),
  'bio-375': panel('bio'), 'bio-930': panel('bio'),
};
