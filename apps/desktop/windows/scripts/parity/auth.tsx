import { useEffect, useLayoutEffect, useState, type ComponentType } from 'react';
import { desktopLink, type DesktopLinkState } from '../../../../mobile/desktopLink';
import type { NodeLink } from '../../../../mobile/nodeLink';
import { requireNativeModule } from '../../src/adapters/expo';
import { PhoneLink, SignIn } from '../../src/SignIn';
import { runtime } from '../../src/bridge';

const id = 'e14e'.repeat(16);
const noop = () => {};

function phone(state: Partial<DesktopLinkState>) {
  return () => <PhoneLink link={{ busy: false, refresh: noop, ...state }} manual={noop} tryDemo={noop} />;
}

// Each scenario loads in a fresh, isolated renderer. Trigger the real registration
// challenge through the local test transport, without asking Windows for a passkey.
function account(step: 'link' | 'join' | 'create' | 'password' | 'recover' | 'providers') {
  return function Account() {
    const [node, setNode] = useState<NodeLink | null>(step === 'link' ? null
      : step === 'recover' ? { id } : { id, code: 'a'.repeat(43) });
    useLayoutEffect(() => {
      if (step === 'providers') runtime.passkeyProviders = async () => ({
        reported: 1, providers: [{ name: 'Windows Hello', id: 'hello', locked: false }],
      });
    }, []);
    useEffect(() => {
      if (step === 'link') {
        document.querySelector<HTMLButtonElement>('.win-link-options button')!.click();
      } else if (step === 'create' || step === 'password') {
        document.querySelector<HTMLButtonElement>('form .primary')!.click();
        if (step === 'password') {
          const transport = requireNativeModule<{ request: () => Promise<string> }>('PepperIroh');
          transport.request = async () => JSON.stringify({ status: 403 });
          requestAnimationFrame(() => {
            const field = document.querySelector<HTMLInputElement>('input[aria-label="Display name"]')!;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Demo');
            field.dispatchEvent(new Event('input', { bubbles: true }));
            requestAnimationFrame(() => field.form!.requestSubmit());
          });
        }
      }
    }, []);
    return <SignIn node={node} setNode={setNode} invitation={null} setInvitation={noop}
      connect={async () => {}} tryDemo={noop} />;
  };
}

export const cases: Record<string, ComponentType> = {
  'auth-providers-375': account('providers'),
  'auth-signin-dark': account('link'),
  'auth-connecting-930': phone({ busy: true }),
};
for (const [index, scenario] of [
  phone({ url: desktopLink(id) }), phone({ code: '123456' }), account('create'),
  phone({ error: 'Sign-in expired. Scan a new code.' }), account('join'), account('link'),
  account('password'), account('recover'),
].entries()) {
  cases[118 + index * 2] = cases[119 + index * 2] = scenario;
}
