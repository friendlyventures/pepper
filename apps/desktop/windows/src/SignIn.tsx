import { Camera, LoaderCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { desktopAuth, desktopAuthError } from '../../shared/desktopAuth';
import { reviewSignIn } from '../../shared/invitations';
import { wordmarkInk } from '../../../mobile/appearance';
import wordmark from '../../../mobile/assets/wordmark.png';
import type { Invitation } from '../../../mobile/contactLink';
import type { Device } from '../../../mobile/model';
import { enterNode, NodeError } from '../../../mobile/nodeApi';
import type { NodeLink } from '../../../mobile/nodeLink';
import { validDisplayName } from '../../../mobile/pairing';
import { useDesktopLink } from '../../../mobile/useDesktopLink';
import { Avatar, Mark } from './Avatar';
import { PhotoPicker } from './PhotoActions';
import { openExternal } from './shell';
import { useAction } from './useAction';
import { runtime, type PasskeyProvider } from './bridge';
import { isLinux } from './platform';
import './signIn.css';

function SetupButton() {
  const [failed, setFailed] = useState(false);
  return <>
    <button type="button" className="win-action" onClick={() => {
      setFailed(false);
      void openExternal(desktopAuth.setupURL).catch(() => setFailed(true));
    }}>{desktopAuth.setupLabel}</button>
    {failed && <p role="alert">Open {desktopAuth.setupURL} in your browser.</p>}
  </>;
}

export function PhoneLink({ link, request, manual, tryDemo }: {
  link: ReturnType<typeof useDesktopLink>; request?: ReactNode; manual?: () => void; tryDemo: () => void;
}) {
  const { url, code, busy, error, refresh } = link;
  const progress = <LoaderCircle className="win-link-progress" size={22} role="img"
    aria-label={busy ? 'Signing in' : 'Preparing QR code'} />;
  return <main className="win-center win-link">
    <div className="win-form win-auth">
      {request}
      <div className="win-link-status" aria-live="polite" aria-atomic="true">
        <h1>{busy ? 'Signing in…' : code ? 'Check the code' : 'Sign in with your phone'}</h1>
        {error ? <>
          <p>{error}</p>
          <button className="win-action primary" onClick={refresh}>Get a new code</button>
        </> : busy ? progress : code ? <>
          <strong>{code.slice(0, 3)} {code.slice(3)}</strong>
          <p>Only approve if both codes match.</p>
          <button className="win-action" onClick={refresh}>Get a new code</button>
        </> : <>
          <p>{desktopAuth.qrHint}</p>
          <div className="win-link-frame">
            {url ? <QRCodeSVG value={url} title="Phone sign-in QR code" level="M" marginSize={4} /> : progress}
          </div>
        </>}
      </div>
      {!busy && <div className="win-link-options">
        {manual && <button className="win-action" onClick={manual}>Use a passkey or invitation</button>}
        <SetupButton />
        <button data-testid="demo" className="win-action" onClick={tryDemo}>Try a local demo</button>
      </div>}
    </div>
  </main>;
}

export function SignIn({ node, setNode, invitation, setInvitation, connect, tryDemo }: {
  node: NodeLink | null; setNode: (node: NodeLink | null) => void;
  invitation: Invitation | null; setInvitation: (value: Invitation | null) => void;
  connect: (device: Device, initialPhoto?: string) => Promise<void>; tryDemo: () => void;
}) {
  const [manual, setManual] = useState(false);
  const [locked, setLocked] = useState<'unlock' | 'retry' | null>(() =>
    isLinux && !runtime.credentialsAvailable() ? 'unlock' : null);
  const phone = isLinux || (!node && !manual);
  const phoneLink = useDesktopLink(isLinux ? 'linux' : 'windows', phone && !locked, connect);
  const [link, setLink] = useState('');
  const [creating, setCreating] = useState(false);
  const [input, setInput] = useState('');
  const [password, setPassword] = useState<string>();
  const [challenge, setChallenge] = useState(0);
  const [joining, setJoining] = useState(false);
  const { working, perform, feedback } = useAction();
  const [portrait, setPortrait] = useState<{ node: NodeLink; photo: string }>();
  const photo = creating && portrait?.node === node ? portrait?.photo : undefined;
  const busy = joining || working;
  const [providers, setProviders] = useState<PasskeyProvider[]>([]);
  const [reported, setReported] = useState<number>();
  const [refreshCount, setRefreshCount] = useState(0);
  const [provider, setProvider] = useState('');
  const [listing, setListing] = useState(false);
  const [error, setError] = useState('');
  const connecting = useRef(false);
  const name = input.trim();
  const invalid = creating && (!validDisplayName(name) || password === '');

  function review() {
    const target = reviewSignIn({ node, invitation, notice: '' }, link);
    if (target.notice) return setError(target.notice);
    setLink('');
    setError('');
    if (target.node) setNode(target.node);
    else setInvitation(target.invitation);
  }

  async function submit() {
    if (!node || invalid || listing || busy || connecting.current) return;
    connecting.current = true;
    setJoining(true);
    setError('');
    try {
      const device = await enterNode(node, creating ? name : undefined, creating ? password : undefined, provider || undefined);
      try {
        await connect(device, photo);
      } catch {
        setPortrait(undefined);
        setCreating(false);
        setPassword(undefined);
        setError('Couldn’t save the account on this PC. Sign in again with your passkey.');
      }
    } catch (err) {
      if (creating && err instanceof NodeError && err.status === 403) {
        if (password) setError('Incorrect registration password. Try again.');
        setChallenge(count => count + 1);
        setPassword('');
      } else setError(desktopAuthError(err, creating, 'windows'));
    } finally {
      connecting.current = false;
      setJoining(false);
    }
  }

  function back() {
    if (connecting.current || busy) return;
    setPortrait(undefined);
    if (creating) setCreating(false);
    else if (node) setNode(null);
    else setManual(false);
    setPassword(undefined);
    setError('');
  }

  useEffect(() => {
    setCreating(false);
    setPassword(undefined);
    setPortrait(undefined);
    setError('');
    setProvider('');
    setProviders([]);
    setReported(undefined);
  }, [node]);

  useEffect(() => {
    if (!node || isLinux) return;
    let closed = false;
    let pending = false;
    async function refresh() {
      if (connecting.current || pending) return;
      pending = true;
      setListing(true);
      try {
        const discovery = await runtime.passkeyProviders();
        if (closed) return;
        setReported(discovery?.reported);
        if (discovery) {
          setProviders(discovery.providers);
          setProvider(current => discovery.providers.some(p => p.id === current) ? current : '');
        }
      } catch {
        if (!closed) setReported(undefined);
      } finally {
        pending = false;
        if (!closed) setListing(false);
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      closed = true;
      window.removeEventListener('focus', refresh);
    };
  }, [node, refreshCount]);

  useEffect(() => {
    if (phone || busy) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) back();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  });

  const request = invitation && <div className="win-auth-request">
    <p>{desktopAuth.contactHint(invitation.name)}</p>
    <button type="button" className="win-action" disabled={busy || phoneLink.busy}
      onClick={() => setInvitation(null)}>Dismiss</button>
  </div>;

  if (locked) return <main className="win-center">
    <div className="win-form win-auth">
      <Mark />
      <h1>Unlock your keyring</h1>
      <p role="alert">{locked === 'retry'
        ? 'Your keyring is still unavailable. Start GNOME Keyring or KWallet and reopen Pepper.'
        : 'Pepper needs a desktop keyring to save your sign-in. Unlock GNOME Keyring or KWallet and try again.'}</p>
      <button className="win-action primary"
        onClick={() => setLocked(runtime.credentialsAvailable() ? null : 'retry')}>Try again</button>
      <button data-testid="demo" className="win-action" onClick={tryDemo}>Try a local demo</button>
    </div>
  </main>;

  if (phone) return <PhoneLink link={phoneLink} request={<>
    {isLinux && node && <div className="win-auth-request">
      <p>Open the node link on your phone first. Then scan this code to sign in here.</p>
      <button type="button" className="win-action" disabled={phoneLink.busy} onClick={() => setNode(null)}>Dismiss</button>
    </div>}
    {request}
  </>} manual={isLinux ? undefined : () => setManual(true)} tryDemo={tryDemo} />;

  const picker = {
    disabled: busy, perform, label: photo ? 'Change photo…' : 'Add photo (optional)',
    failure: 'Couldn’t open the photo. Try a JPEG, PNG or WebP under 40 MB.',
    pick: async (image: string) => { if (node) setPortrait({ node, photo: image }); return ''; },
  };

  return <main className="win-center win-node-login">
    <form className="win-form win-auth" onSubmit={e => {
      e.preventDefault();
      if (node) void submit();
      else review();
    }}>
      {!creating && <Mark />}
      {!node ? <h1 aria-label="Pepper" className="win-wordmark" style={{
        maskImage: `url("${wordmark}")`, backgroundColor: `light-dark(${wordmarkInk.light}, ${wordmarkInk.dark})`,
      }} /> : <h1>{creating ? 'Create your account' : node.code ? 'Join this node' : 'Welcome back'}</h1>}
      {request}
      {!node ? <>
        <p>{desktopAuth.prompt}</p>
        <input className="win-field" aria-label={desktopAuth.placeholder} placeholder={desktopAuth.placeholder}
          autoFocus value={link} autoComplete="off" spellCheck={false}
          onChange={e => { setLink(e.target.value); setError(''); }} />
        <button className="win-action primary" disabled={!link.trim()}>Continue</button>
        <SetupButton />
        <button className="win-action" type="button" onClick={back}>Sign in with your phone</button>
      </> : <>
        {creating ? <>
          <p>{desktopAuth.profileHint}</p>
          <input key="name" className="win-field" aria-label="Display name" placeholder="Display name" autoFocus
            maxLength={100} disabled={busy} value={input} onChange={e => setInput(e.target.value)} />
          {!!name && !validDisplayName(name) && <p role="alert">Choose a shorter name without special formatting.</p>}
          <div className="win-registration-photo">
            <PhotoPicker {...picker}>
              <span className="win-registration-portrait">
                {name || photo ? <>
                  <Avatar person={{ id: 'profile', name, photo }} size={48} />
                  <span><Camera size={12} aria-hidden /></span>
                </> : <Camera size={22} aria-hidden />}
              </span>
              <b>{picker.label}</b>
            </PhotoPicker>
            {photo && <button type="button" disabled={busy} className="win-action danger"
              onClick={() => setPortrait(undefined)}>Remove</button>}
          </div>
          {feedback}
          {password !== undefined && <>
            <p>This node requires a password to register. Ask its administrator for the password.</p>
            <input className="win-field" aria-label="Registration password" placeholder="Registration password"
              key={challenge} type="password" autoComplete="off" disabled={busy} autoFocus value={password} onChange={e => setPassword(e.target.value)} />
          </>}
        </> : <>
          <p>{node.code ? desktopAuth.inviteHint : desktopAuth.recoveryHint}</p>
          <code>{node.id}</code>
          {node.code && <button type="button" className="win-action primary" disabled={busy}
            onClick={() => { setCreating(true); setError(''); }}>Create account</button>}
        </>}
        {!!providers.length && <select className="win-field" aria-label="Passkey provider"
          value={provider} disabled={busy || listing} onChange={e => { setProvider(e.target.value); setError(''); }}>
          <option value="">Choose in Windows</option>
          {providers.map(p => <option key={p.id} value={p.id}>{p.name}{p.locked ? ' (locked)' : ''}</option>)}
        </select>}
        <button className={'win-action' + (creating || !node.code ? ' primary' : '')} disabled={busy || invalid || listing}>
          {joining ? 'Connecting…' : creating ? 'Save passkey and join' : 'Sign in with passkey'}</button>
        <button type="button" className="win-action" disabled={busy} onClick={back}>Back</button>
        <details className="win-provider-help">
          <summary>Missing a passkey provider?</summary>
          <p aria-live="polite">{listing ? 'Checking Windows…' : reported === undefined
            ? 'Provider lookup unavailable. You can still use the Windows picker.'
            : `Windows returned ${reported}. Pepper listed ${providers.length}.`}</p>
          {reported !== undefined && reported > providers.length &&
            <p>Windows didn’t supply a usable ID for every provider. Try the Windows picker.</p>}
          <p>Enable the provider in Windows passkey settings, then unlock its desktop app.</p>
          <button type="button" className="win-action" disabled={busy || listing}
            onClick={() => setRefreshCount(n => n + 1)}>Refresh providers</button>
        </details>
      </>}
      {error && <p role="alert">{error}</p>}
    </form>
  </main>;
}
