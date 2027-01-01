import '../../mobileLargeFiles';
import { requireNativeModule } from 'expo';
import { Stack, ThemeProvider, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type Dispatch, type SetStateAction, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ActivityIndicator, Button, Linking, Platform, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { useReducedMotion } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import * as attachmentIO from '../../attachmentIO';
import { ChatContext } from '../../chatContext';
import { LocationProvider } from '../../liveLocation';
import { type Invitation, noInvitation, receiveInvitation } from '../../mobileInvitation';
import { restorePendingInvitation, savePendingInvitation } from '../../pendingInvitation';
import { remember, restore } from '../../mailbox';
import { showAlert } from '../../showAlert';
import type { ChatsProps, Device, SessionAction } from '../../model';
import { nodeIndicatorState, useNodeIndicator } from '../../nodeIndicator';
import { PairScreen } from '../../screens';
import { AssistantSheet, useAssistantInbox } from '../../screens/AssistantSheet';
import { SheetHost } from '../../screens/AttachedSheet';
import { CallCoverProvider } from '../../screens/CallMenu';
import { CallAudio } from '../../screens/CallAudio';
import { CallStrip, VoiceCall } from '../../screens/VoiceCall';
import { ChatSearchProvider } from '../../screens/ChatSearch';
import { useChatPanes } from '../../screens/ChatSidebar';
import { DesktopSignIn } from '../../screens/DesktopSignIn';
import { PhotoLightboxProvider } from '../../screens/PhotoLightbox';
import { NavigationInsets, NodeRouteContext, NodeRouteMarker, ScreenProvider, useScreen } from '../../screens/Screen';
import { ShareSheet, useUnpairedSharing } from '../../screens/ShareSheet';
import { AddContact } from '../../screens/contacts';
import { useTheme } from '../../screens/theme';
import { NodeUpdateSheet } from '../../screens/NodeUpdateSheet';
import { UpdateProvider } from '../../screens/UpdateButton';
import { useCallDisplay } from '../../useCallDisplay';
import { useDemo } from '../../useDemo';
import { useMailbox } from '../../useMailbox';
import { useWidgets, type WidgetTap } from '../../useWidgets';
import { widgetTarget } from '../../widgetDirectory';
import { widgets } from '../../widgets';
import { CallVideo } from '../../screens/CallVideo';

function showDesktop(current: Invitation | null, endpoint: string): Invitation {
  // A camera link can complete the open scanner, never replace a code under review.
  if (current && (current.type !== 'desktop' || current.value)) return current;
  return { type: 'desktop', value: endpoint };
}

type Invitations = {
  notice: string;
  invitation: Invitation | null;
  setInvitation: Dispatch<SetStateAction<Invitation | null>>;
  setSharing: (busy: boolean) => void;
};

function ChatStack({ value, invitations }: { value: ChatsProps; invitations?: Invitations }) {
  const { base, color, navigation } = useTheme();
  const sidebar = useChatPanes();
  const reduced = useReducedMotion();
  useCallDisplay(value.calls?.current);
  const [sheetOpen, setSheetOpen] = useState(false);
  const { vertical } = useScreen();
  return (
    <GestureHandlerRootView style={base.screen}>
      <KeyboardProvider>
        <ChatContext.Provider value={value}>
          <CallAudio.Provider value={value.calls?.audioClaimed === true}>
          <CallCoverProvider key={value.account.id}>
          <SheetHost status={setSheetOpen}>
          <ChatSearchProvider>
            <PhotoLightboxProvider>{(viewingPhoto, hideStatus) => {
              // The minimized strip covers the top status area, but the
              // Duo's vertical indicators still sit over the transcript.
              const call = value.calls?.current;
              const overlay = sheetOpen || viewingPhoto || (!!call && !(vertical && call.minimized));
              return <ThemeProvider value={navigation}>
              {/* Native stack styles the activity. React Native also updates
                  open Android dialog windows and restores the theme on pop. */}
              {Platform.OS === 'android' && overlay && <StatusBar style="light" />}
              {value.calls?.current?.minimized && <CallStrip call={value.calls.current} calls={value.calls} />}
              <NavigationInsets belowStatusBar={!!value.calls?.current?.minimized}>
              <Stack screenOptions={{
                // On a vertical bar UIKit keeps the items stationary during a
                // push or interactive pop. The chat still lays out edge to edge.
                headerShown: vertical,
                headerTransparent: vertical,
                headerTitle: '',
                // The Duo rail has no titles for UIKit's history menu. Keep
                // the native chevron, but don't expand it into an empty menu.
                // Native-stack's "minimal" mode bypasses the menu override.
                headerBackButtonMenuEnabled: vertical ? false : undefined,
                headerBackButtonDisplayMode: vertical ? 'default' : 'minimal',
                headerTintColor: color.primary,
                statusBarStyle: overlay || navigation.dark ? 'light' : 'dark',
                statusBarHidden: hideStatus,
                contentStyle: { backgroundColor: color.background },
              }}>
                <Stack.Screen name="index" />
                {['profile', 'calls', 'contacts', 'settings'].map(name =>
                  <Stack.Screen key={name} name={name} options={{ animation: reduced ? 'fade' : 'default' }} />)}
                <Stack.Screen name="conversation" options={({ route }) => ({
                  // Selecting another chat in place preserves the sidebar.
                  // Opening one from a menu replaces the visible surface.
                  animation: route.params && 'fromMenu' in route.params
                    ? reduced ? 'fade' : 'default'
                    : sidebar ? 'none' : 'default',
                })} />
                <Stack.Screen name="chat-info" options={({ route }) =>
                  Platform.OS === 'android' && route.params && 'fromHeader' in route.params ? { animation: 'none' } : {}} />
                <Stack.Screen name="news" options={{ animation: sidebar ? 'none' : 'default' }} />
              </Stack>
              </NavigationInsets>
              </ThemeProvider>;
            }}</PhotoLightboxProvider>
          </ChatSearchProvider>
          {value.calls?.current && <VoiceCall key={value.calls.current.id} call={value.calls.current} calls={value.calls} />}
          </SheetHost>
          </CallCoverProvider>
          </CallAudio.Provider>
          {value.requests && invitations?.invitation?.type === 'contact' && (
            <AddContact link={invitations.invitation.value} requests={value.requests} notice={invitations.notice}
              change={value => invitations.setInvitation({ type: 'contact', value })}
              close={() => invitations.setInvitation(null)} />
          )}
          {value.nodeUpdates?.visible && <NodeUpdateSheet />}
        </ChatContext.Provider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

function Chats({ device, disconnect, setBusy, invitations, deferAutomatic, hasWork, newGuest, assistant, widget }: {
  assistant: ReturnType<typeof useAssistantInbox>;
  widget?: WidgetTap;
  newGuest: boolean;
  device: Device; disconnect: (action: SessionAction) => void; setBusy: ChatsProps['setBusy'];
  invitations: Invitations; deferAutomatic: boolean; hasWork: boolean;
}) {
  const { base } = useTheme();
  const showRoute = useNodeIndicator();
  const value = useMailbox(device, disconnect, setBusy, {
    add: () => invitations.setInvitation({ type: 'contact', value: '' }), setSharing: invitations.setSharing,
  }, !!CallVideo, undefined, undefined, attachmentIO);
  useWidgets(device, value, widget, hasWork, assistant.allowsWidget);
  // The authenticated first sync supplies the host contact. Never infer a
  // profile from invitation text or interrupt another route while offline.
  const waiting = useRef(newGuest);
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (!waiting.current) return;
    if (invitations.invitation || path !== '/' || value.connection === 'revoked') {
      waiting.current = false;
      return;
    }
    const host = value.contacts.find(person => person.id === device.nodeId && !person.deleted);
    if (host) {
      waiting.current = false;
      router.navigate({ pathname: '/conversation', params: { peer: host.id } });
    }
  }, [value.contacts, device.nodeId, invitations.invitation, path, router, value.connection]);
  if (value.connection === 'revoked') {
    return <SafeAreaView style={[base.screen, base.center]}>
      <Text style={base.copy}>Couldn’t clear local data on this device.</Text>
      <Button title="Retry cleanup" onPress={() => void value.endSession('forget')} />
    </SafeAreaView>;
  }
  const linkDesktop = () => invitations.setInvitation({ type: 'desktop', value: '' });
  return <NodeRouteContext.Provider value={showRoute ? nodeIndicatorState(value.connection, value.nodePath) : undefined}>
    <UpdateProvider nodeUpdates={value.nodeUpdates} deferAutomatic={deferAutomatic} hasWork={hasWork}>
      <LocationProvider book={value}>
        <ChatStack value={{ ...value, linkDesktop, nodeId: device.nodeId }} invitations={invitations} />
      </LocationProvider>
      <ShareSheet book={value} device={device}>
        {sharing => assistant.request && <AssistantSheet request={assistant.request} book={value} close={assistant.close}
          hidden={sharing || !!value.calls?.current || !!invitations.invitation || !!value.nodeUpdates?.visible} />}
      </ShareSheet>
    </UpdateProvider>
    {invitations.invitation?.type === 'desktop' &&
      <DesktopSignIn notice={invitations.notice} device={device} account={value.account} endpoint={invitations.invitation.value}
        scanned={endpoint => invitations.setInvitation(current => current && showDesktop(current, endpoint))}
        close={() => invitations.setInvitation(null)} />}
    <NodeRouteMarker root />
  </NodeRouteContext.Provider>;
}

function Demo({ exit }: { exit: () => void }) {
  return <ChatStack value={useDemo(exit)} />;
}

function LinkNotice({ notice }: { notice: string }) {
  const { base, color } = useTheme();
  const { paddingTop, paddingLeft, paddingRight } = useScreen();
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: paddingTop + 8, left: paddingLeft + 16, right: paddingRight + 16 }}>
      <Text testID="join-notice" accessibilityRole="alert"
        style={[base.copy, { color: color.text, padding: 14, borderRadius: 15, backgroundColor: color.surface }]}>
        {notice}
      </Text>
    </View>
  );
}

export default function Layout() {
  const { color, navigation } = useTheme();
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // In edge-to-edge mode Android draws the three-button bar. Keep its
    // icon contrast in sync with the palette, including a temporary preview.
    const actions = requireNativeModule<{ setNavigationBarDark?: (dark: boolean) => Promise<void> }>('PepperActions');
    void actions.setNavigationBarDark?.(navigation.dark);
  }, [navigation.dark]);
  const [device, setDevice] = useState<Device | null>();
  const assistant = useAssistantInbox(device);
  const clearAssistant = assistant.close;
  useUnpairedSharing(device === null);
  const [widget, setWidget] = useState<WidgetTap>();
  useEffect(() => {
    if (device === null) void widgets?.clear().catch(() => {});
  }, [device]);
  const [demo, setDemo] = useState(false);
  const [newGuest, setNewGuest] = useState(false);
  // A draft may be underneath a profile sheet on a wide display. Closing the
  // sheet must not let an OTA reload discard the still-open draft.
  const [blockers, setBlockers] = useState(0);
  const [passive, setPassive] = useState(0);
  const setBusy = useCallback<ChatsProps['setBusy']>((active, scope) => {
    const adjust = scope === 'automatic' ? setPassive : setBlockers;
    adjust(count => Math.max(0, count + (active ? 1 : -1)));
  }, []);
  // Remount the pairing screen with an opaque counter, never a secret URL as a React key.
  const [links, setLinks] = useState(noInvitation);
  const { invitation, notice } = links;
  const setInvitation: Invitations['setInvitation'] = useCallback(next => {
    setLinks(previous => ({ ...previous, notice: '',
      invitation: typeof next === 'function' ? next(previous.invitation) : next }));
  }, []);
  const reviewing = useRef(false);
  const pairing = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setLinks(current => ({ ...current, notice: '' })), 5500);
    return () => clearTimeout(timer);
  }, [notice]);

  const receive = useEffectEvent((url: string, restored: Device | null, initial: boolean) => {
    const current = device === undefined ? restored : device;
    const busy = reviewing.current || pairing.current;
    const target = widgetTarget(url);
    if (target) {
      if (current && (!initial || current === restored) && !busy && !demo && widgets) {
        setWidget({ device: current, target, expires: Date.now() + 5000 });
      }
      return;
    }
    setLinks(previous => receiveInvitation(previous, url, { paired: !!current, reviewing: busy, demo, nodeId: current?.nodeId }));
  });

  useEffect(() => {
    let active = true;
    const ready = restore().then(async saved => {
      const pending = await restorePendingInvitation(saved);
      if (active) {
        setLinks(pending);
        setDevice(saved);
      }
      return saved;
    }).catch(() => { if (active) setError(true); });
    // Check the Keychain before accepting an invitation on cold launch.
    function open(url: string | null | undefined, initial = false) {
      if (url) ready.then(saved => { if (active && saved !== undefined) receive(url, saved, initial); });
    }
    Linking.getInitialURL().then(url => open(url, true)).catch(() => {});
    const sub = Linking.addEventListener('url', event => open(event.url));
    return () => { active = false; sub.remove(); };
  }, [attempt]);

  useEffect(() => {
    if (device !== undefined) void savePendingInvitation(links, device);
  }, [links, device]);

  const setReviewing = useCallback((active: boolean) => {
    if (reviewing.current === active) return;
    reviewing.current = active;
    if (!active) setLinks(previous => previous.node ? { ...previous, node: '' } : previous);
  }, []);

  const disconnect = useCallback((action: SessionAction) => {
    clearAssistant();
    setReviewing(false);
    setLinks({ ...noInvitation, notice: action === 'delete' ? 'Account deleted. You can remove its passkey from your password manager.'
      : action === 'forget' ? 'Chat history on this device was cleared.' : '' });
    setSharing(false);
    setBlockers(0);
    setPassive(0);
    void savePendingInvitation(noInvitation, null);
    setWidget(undefined);
    setNewGuest(false);
    setDevice(null);
    setDemo(false);
  }, [clearAssistant, setReviewing]);

  async function connect(authenticate: () => Promise<Device>, initialPhoto?: string, created = false) {
    if (pairing.current || device) return;
    pairing.current = true;
    try {
      const paired = await authenticate();
      const photoSaved = await remember(paired, initialPhoto);
      await savePendingInvitation({ ...links, node: '' }, paired);
      setReviewing(false);
      setNewGuest(created && !!paired.nodeId && paired.nodeId !== paired.account.id);
      setDevice(paired);
      if (!photoSaved) showAlert('Couldn’t save your photo', 'You can add it later in My Profile.');
    } finally {
      pairing.current = false;
    }
  }

  return (
    <ScreenProvider>
      <StatusBar style={navigation.dark ? 'light' : 'dark'} />
      {device === undefined ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          {error ? <>
            <Text style={{ color: color.text }}>Could not open your local archive.</Text>
            <Button title="Try again" onPress={() => { setError(false); setAttempt(a => a + 1); }} />
          </> : <ActivityIndicator color={color.primary} />}
        </View>
      ) : device ? (
        <Chats device={device} widget={widget} newGuest={newGuest} disconnect={disconnect} setBusy={setBusy} assistant={assistant}
          hasWork={!!blockers || sharing || invitation !== null || !!assistant.request}
          deferAutomatic={!!passive || !!notice}
          invitations={{ invitation, notice, setInvitation, setSharing }} />
      ) : demo ? (
        <Demo exit={() => setDemo(false)} />
      ) : <PairScreen key={links.serial} initialLink={links.node} connect={connect} setReviewing={setReviewing} tryDemo={() => setDemo(true)}
        contactLink={invitation?.type === 'contact' ? invitation.value : undefined} dismissInvitation={() => setInvitation(null)}
        onInvitation={value => setLinks(previous => receiveInvitation(previous, value, { paired: false, reviewing: false, demo: false }))} />}
      {!!notice && !(device && invitation) && <LinkNotice notice={notice} />}
    </ScreenProvider>
  );
}
