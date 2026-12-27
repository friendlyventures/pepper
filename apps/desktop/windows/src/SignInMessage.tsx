import { type AdminSignIn, displayCode, signInSubtitle, signInTitle, signInWarning } from '../../../mobile/adminSignIn';
import { localTime } from '../../../mobile/localClock';
import { useCopySignInCode } from '../../../mobile/useSignInMessage';
import { Mark } from './Avatar';
import { Dialog } from './Dialog';
import { Glass } from './Glass';
import { SystemNotice } from './SystemNotice';
import './signInMessage.css';

export function SignInEntry({ show, dismiss, rail, floating }: {
  show: () => void; dismiss: () => void; rail?: boolean; floating?: boolean;
}) {
  if (rail) return <button className="win-code-rail" data-glass="control"
    onClick={show} aria-live="polite" aria-label={'Pepper · ' + signInTitle} title={signInTitle}>
    <Glass />
    <Mark size={32} />
  </button>;
  return <SystemNotice title={signInTitle} subtitle={signInSubtitle} open={show} dismiss={dismiss} floating={floating} />;
}

export function SignInMessage({ message, close }: { message: AdminSignIn; close: () => void }) {
  const { copy, feedback, label } = useCopySignInCode(message, digits => navigator.clipboard.writeText(digits));
  return <Dialog dismiss={close} className="win-code-card" aria-label={'Pepper · ' + signInTitle}>
    <Mark size={48} />
    <h2>Pepper</h2>
    <small>{signInTitle}</small>
    <strong>{message.origin}</strong>
    <button type="button" className="win-code-copy" aria-label={label} title="Copy sign-in code" onClick={copy}>
      {displayCode(message)}
    </button>
    <small aria-live="polite">{feedback || 'Expires at ' + localTime(message.expiresAt)}</small>
    <p>{signInWarning}</p>
    <button className="win-action primary" onClick={close} data-initial-focus="true">Done</button>
  </Dialog>;
}
