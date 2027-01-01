import React, { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { DeviceEventEmitter, NativeEventEmitter, NativeModules, processColor, View } from 'react-native';

import * as attachmentIO from './attachmentIO';
import { safeFileName } from '../../../mobile/attachments';
import { AnimationVisible } from '../../../mobile/animationVisibility';
import { ChatContext } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import { type DesktopActivity, useDesktopPresence } from '../../../mobile/desktopPresence';
import { discardFile } from '../../../mobile/largeFiles';
import { hasQueuedUpload, remember, restore } from '../../../mobile/mailbox';
import type { Device } from '../../../mobile/model';
import { nodeIndicatorState, useNodeIndicator } from '../../../mobile/nodeIndicator';
import { irohId } from '../../../mobile/pairing';
import { showAlert } from '../../../mobile/showAlert';
import { useMailbox } from '../../../mobile/useMailbox';
import { CallVideo } from './CallVideo';
import { useNodeReleaseHint } from '../../../mobile/useNodeReleaseHint';
import { useReleaseUpdates } from '../../../mobile/useReleaseUpdates';
import { useInvitations } from '../../shared/useInvitations';
import { desktopNodeUpdate, showOrderedNodeUpdate } from '../../shared/nodeUpdate';
import { Demo } from './Demo';
import { Inbox } from './Inbox';
import { observeSavedShares, type SavedShare, type SavedShareInbox } from './savedShares';
import { SignIn } from './SignIn';
import { Button, Mark, Note, s, TitleBarHeight, useColors, useTitleBarHeight } from './ui';

const noop = () => {};
type NativeInbox = SavedShareInbox & ConstructorParameters<typeof NativeEventEmitter>[0];
const shares: NativeInbox | undefined = NativeModules.PepperSavedShares;

async function waitForChanges(device: Device, revision: number): Promise<boolean> {
  const id = irohId(device.url);
  return id ? NativeModules.PepperIroh.waitForChanges(id, device.token, revision) : false;
}

function Session({ device, disconnect, invitation, dismiss, focused, notify }: {
  device: Device; disconnect: () => void; invitation: Invitation | null; dismiss: () => void; focused: boolean;
  notify: (message: string) => void;
}) {
  const [visible, setVisible] = useState(true);
  const subscribe = useCallback((listener: (state: DesktopActivity) => void) => {
    const activity = DeviceEventEmitter.addListener('PepperDesktopActivity', listener);
    const visibility = DeviceEventEmitter.addListener('PepperWindowVisible', setVisible);
    NativeModules.MacWindow.observeActivity(true);
    return () => {
      activity.remove();
      visibility.remove();
      NativeModules.MacWindow.observeActivity(false);
    };
  }, []);
  const present = useDesktopPresence(subscribe);
  const chat = useMailbox(device, disconnect, noop, { add: noop, setSharing: noop }, !!CallVideo, waitForChanges, present, attachmentIO);
  const route = useNodeIndicator() && chat.connection !== 'revoked'
    ? nodeIndicatorState(chat.connection, chat.nodePath) : undefined;
  useEffect(() => {
    NativeModules.MacWindow.setNodeRoute?.(route?.label ?? '', processColor(route?.color ?? 'transparent'), route?.kind === 'relay');
  }, [route]);
  useEffect(() => () => NativeModules.MacWindow.setNodeRoute?.('', processColor('transparent'), false), []);
  const releases = useReleaseUpdates(chat.nodeUpdates?.current, chat.nodeUpdates && !chat.nodeUpdates.unsupported ? undefined : false);
  useNodeReleaseHint(chat.nodeUpdates, releases.node);
  const nodeID = irohId(device.url);
  const self = device.account.id;
  const scope = nodeID && chat.connection !== 'revoked' && chat.account.id === self &&
    chat.contacts.some(p => p.saved && p.id === self && !p.deleted) ? nodeID + self : null;
  const enqueue = useEffectEvent((item: SavedShare) => {
    if (item.account !== scope) throw new Error('The sharing account changed.');
    const file = item.file && { ...item.file, name: safeFileName(item.file.name) };
    chat.sendShare(item.id, self, item.text, item.media, file);
  });
  useEffect(() => {
    if (!shares) return;
    if (!scope) {
      void shares.setAccount(null, false).catch(noop);
      return;
    }
    const events = new NativeEventEmitter(shares);
    return observeSavedShares(shares, scope, wake => events.addListener('PepperSavedShare', wake), enqueue, notify,
      { largeFiles: !!chat.canSendLargeFiles, hasQueuedUpload, discardFile });
  }, [scope, notify, chat.canSendLargeFiles]);
  const { orderError } = chat.nodeUpdates ?? {};
  const { updating, hint } = desktopNodeUpdate(chat.nodeUpdates);
  const orderClient = useEffectEvent((command: string) => {
    if (!command.startsWith('nodeFirst:') || !chat.nodeUpdates) return;
    if (updating) return chat.nodeUpdates.show();
    const token = command.slice('nodeFirst:'.length);
    showOrderedNodeUpdate(chat.nodeUpdates, () => NativeModules.MacWindow.finishNodeUpdate(token));
  });
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PepperCommand', orderClient);
    return () => {
      sub.remove();
      NativeModules.MacWindow.finishNodeUpdate('');
      NativeModules.MacWindow.setNodeUpdate('', false, '');
    };
  }, [device]);
  useEffect(() => {
    NativeModules.MacWindow.setNodeUpdate(hint, updating, orderError ?? '');
  }, [device, hint, updating, orderError]);
  useEffect(() => {
    if (orderError) showAlert('Node update paused', orderError);
  }, [orderError]);
  if (chat.connection === 'revoked') {
    return <View style={s.page}>
      <Note error>Couldn’t clear the local archive on this Mac.</Note>
      <Button label="Retry cleanup" onPress={() => void chat.endSession('forget')} />
    </View>;
  }
  return <ChatContext.Provider value={chat}>
    <AnimationVisible.Provider value={visible}>
      <Inbox focused={focused} invitation={invitation} dismiss={dismiss} />
    </AnimationVisible.Provider>
  </ChatContext.Provider>;
}

export default function App() {
  const c = useColors();
  const titleBar = useTitleBarHeight();
  // Match exposed canvas during live resize, including a temporary preview.
  useEffect(() => {
    NativeModules.MacWindow.setCanvasColor?.(processColor(c.background));
  }, [c.background]);
  const [device, setDevice] = useState<Device | null>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [demo, setDemo] = useState(false);
  const [focused, setFocused] = useState<boolean>(() => NativeModules.MacWindow.isKey);
  const { node, invitation, notice, setNode, setInvitation, setNotice, openLink } =
    useInvitations(demo ? 'demo' : device ? 'signedIn' : 'signIn', device?.url, device !== undefined);

  useEffect(() => {
    let live = true;
    setFailed(false);
    restore().then(saved => { if (live) setDevice(saved); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [retry]);

  useEffect(() => {
    // During restore the account is unknown. Never erase a cold-launch share
    // until the Keychain actually confirms the Mac is signed out.
    if (device === null) void shares?.setAccount(null, false).catch(noop);
  }, [device]);

  // Register before draining any cold-start URLs, once the Keychain has settled.
  const loaded = device !== undefined;
  useEffect(() => {
    if (!loaded) return;
    const focus = DeviceEventEmitter.addListener('PepperWindowKey', setFocused);
    const open = DeviceEventEmitter.addListener('PepperOpenURL', openLink);
    NativeModules.MacWindow.ready();
    return () => { focus.remove(); open.remove(); };
  }, [loaded, openLink]);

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

  return <TitleBarHeight.Provider value={titleBar}>
    <View style={[s.fill, { backgroundColor: c.background, paddingTop: device || demo ? 0 : titleBar }]}>
    {!loaded ? <View style={[s.page, { gap: 12 }]}>
      <Mark />
      {failed && <>
        <Note error>Couldn’t open your local archive. Check that your keychain is unlocked.</Note>
        <Button label="Try again" onPress={() => setRetry(n => n + 1)} />
      </>}
    </View> : device ? <Session device={device} disconnect={disconnect} focused={focused} notify={setNotice}
      invitation={invitation} dismiss={() => setInvitation(null)} />
    : demo ? <Demo exit={() => setDemo(false)} focused={focused} />
    : <SignIn node={node} setNode={setNode} invitation={invitation} setInvitation={setInvitation}
      connect={connect} tryDemo={() => setDemo(true)} />}
    {!!notice && <View style={[s.center, { padding: 6, backgroundColor: c.selection }]}><Note>{notice}</Note></View>}
    </View>
  </TitleBarHeight.Provider>;
}
