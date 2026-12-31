import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { colorsById, isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { ChatContext } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import { useDesktopPresence } from '../../../mobile/desktopPresence';
import { remember, restore } from '../../../mobile/mailbox';
import type { Device } from '../../../mobile/model';
import { useMailbox } from '../../../mobile/useMailbox';
import { useNodeReleaseHint } from '../../../mobile/useNodeReleaseHint';
import { useReleaseUpdates } from '../../../mobile/useReleaseUpdates';
import { fetchReleases } from './updates';
import { useInvitations } from '../../shared/useInvitations';
import { TitleBar } from './TitleBar';
import { Mark } from './Avatar';
import { waitForChanges } from './bridge';
import { Demo } from './Demo';
import { Inbox } from './Sidebar';
import { restoreNotificationChoice } from './notificationChoice';
import { useNotificationPhotos } from './notifications';
import { SignIn } from './SignIn';
import { onActivity, onOpenURL, setCallScene, setDark } from './shell';
import { isLinux } from './platform';
import './app.css';

const noop = () => {};

function Session({ device, disconnect, invitation, dismiss, focused }: {
  device: Device; disconnect: () => void; invitation: Invitation | null; dismiss: () => void; focused: boolean;
}) {
  const present = useDesktopPresence(onActivity);
  const chat = useMailbox(device, disconnect, noop, { add: noop, setSharing: noop }, !!setCallScene, waitForChanges, present);
  useNotificationPhotos(device, chat.loadImage);
  const releases = useReleaseUpdates(chat.nodeUpdates?.current, chat.nodeUpdates && !chat.nodeUpdates.unsupported ? fetchReleases : false);
  useNodeReleaseHint(chat.nodeUpdates, releases.node);
  if (chat.connection === 'revoked') return <><TitleBar /><main className="win-center">
    <div className="win-form">
      <p role="alert">Couldn’t clear your local messages on this PC.</p>
      <button className="win-action primary" onClick={() => void chat.endSession('forget')}>Retry cleanup</button>
    </div>
  </main></>;
  return <ChatContext.Provider value={chat}>
    <TitleBar node={chat.nodeUpdates} />
    <Inbox focused={focused} invitation={invitation} dismiss={dismiss} />
  </ChatContext.Provider>;
}

function isFocused() {
  // Chromium may still report a focused document after the host locks
  // or the window moves to the tray while background sync is enabled.
  return document.visibilityState === 'visible' && document.hasFocus() &&
    !document.documentElement.hasAttribute('data-window-hidden');
}

function subscribeFocus(refresh: () => void) {
  window.addEventListener('focus', refresh);
  window.addEventListener('blur', refresh);
  document.addEventListener('visibilitychange', refresh);
  document.addEventListener('pepper-window-visibility', refresh);
  return () => {
    window.removeEventListener('focus', refresh);
    window.removeEventListener('blur', refresh);
    document.removeEventListener('visibilitychange', refresh);
    document.removeEventListener('pepper-window-visibility', refresh);
  };
}

export default function App() {
  const { active } = useAppearance();
  const [device, setDevice] = useState<Device | null>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [demo, setDemo] = useState(false);
  // The host can show the window between the first render and subscription.
  const focused = useSyncExternalStore(subscribeFocus, isFocused);
  const { node, invitation, notice, setNode, setInvitation, setNotice, openLink } =
    useInvitations(demo ? 'demo' : device ? 'signedIn' : 'signIn', device?.url, device !== undefined);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const dark = isDarkTheme(active);
    root.style.colorScheme = dark ? 'dark' : 'light';
    for (const [key, value] of Object.entries(colorsById[active])) root.style.setProperty('--' + key, value);
    setDark(dark);
  }, [active]);

  useEffect(() => {
    let live = true;
    setFailed(false);
    restore().then(saved => {
      if (!live) return;
      restoreNotificationChoice(saved?.account.id);
      setDevice(saved);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [retry]);

  useEffect(() => {
    // Let the preload buffer launch URLs until the saved session is known.
    if (device !== undefined) return onOpenURL(openLink);
  }, [device, openLink]);

  const disconnect = useCallback(() => {
    setInvitation(null);
    setNode(null);
    setDevice(null);
  }, [setInvitation, setNode]);

  async function connect(next: Device, initialPhoto?: string) {
    const photoSaved = await remember(next, initialPhoto);
    setNode(null);
    setDevice(next);
    if (!photoSaved) setNotice('Couldn’t save your photo. You can add it later in My Profile.');
  }

  return <div className="win-app">
    {!device && <TitleBar />}
    {device === undefined ? <main className="win-center">
      <div className="win-form win-auth">
        <Mark />
        {failed && <>
          <p role="alert">{isLinux
            ? 'Couldn’t open your archive. Unlock the same desktop keyring you used to sign in, then try again.'
            : 'Couldn’t open your local archive. Check your Windows account and try again.'}</p>
          <button className="win-action primary" onClick={() => setRetry(n => n + 1)}>Try again</button>
        </>}
      </div>
    </main> : device ? <Session device={device} disconnect={disconnect} focused={focused}
      invitation={invitation} dismiss={() => setInvitation(null)} />
    : demo ? <Demo exit={() => setDemo(false)} focused={focused} />
    : <SignIn node={node} setNode={setNode} invitation={invitation} setInvitation={setInvitation}
      connect={connect} tryDemo={() => setDemo(true)} />}
    {notice && <div className="win-notice" role="status">{notice}</div>}
  </div>;
}
