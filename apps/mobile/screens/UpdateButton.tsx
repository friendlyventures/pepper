import { requireOptionalNativeModule } from 'expo';
import { ApplicationReleaseType, getAppleStoreEnvironmentAsync, getInstallationTimeAsync,
  getIosApplicationReleaseTypeAsync, nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import Storage from 'expo-sqlite/kv-store';
import { useNavigation } from 'expo-router';
import * as Updates from 'expo-updates';
import { createContext, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Keyboard, Linking, Platform, Pressable, StyleSheet, Text } from 'react-native';
import { showAlert } from '../showAlert';

import { hasPendingDraft } from '../mailbox';
import { subscribeReconnect } from '../subscribeReconnect';
import { createUpdateLifecycle, deferAutomaticUpdate, type UpdateState } from '../updateLifecycle';
import type { NodeUpdates } from '../nodeUpdates';
import { useNodeReleaseHint } from '../useNodeReleaseHint';
import { useReleaseUpdates } from '../useReleaseUpdates';
import { appleReleaseLine, storeLine, type ReleaseLine } from '../releases';
import { testFlightTester } from '../testFlight';
import { SymbolView } from './symbols';
import { actionSize, themedStyles, useTheme } from './theme';
import { ButtonFace, useLiquidGlass } from './ui';

const enabled = !__DEV__ && (Platform.OS === 'ios' || Platform.OS === 'android') && Updates.isEnabled;

// Distribution belongs to this installation, not to the chat account. Only
// TestFlight decides whether the signed-in Apple ID can install a build.
async function detectLine() {
  if (Platform.OS === 'android') return storeLine(nativeApplicationVersion);
  if (Platform.OS !== 'ios') return;
  const environment = await getAppleStoreEnvironmentAsync().catch(() => null);
  const storeSigned = environment !== 'production' &&
    await getIosApplicationReleaseTypeAsync() === ApplicationReleaseType.APP_STORE;
  return appleReleaseLine(nativeApplicationVersion, environment, storeSigned);
}

// Recheck after an unverified transaction. Never persist a store choice across installs.
let detection: Promise<ReleaseLine | undefined> | undefined;
function resolveLine() {
  return detection ??= detectLine().catch(() => undefined).then(line => {
    if (!line) detection = undefined;
    return line;
  });
}

const installation = __DEV__ ? undefined : {
  build: nativeBuildVersion,
  version: nativeApplicationVersion,
  resolveLine,
  isInternalTester: Platform.OS === 'ios' && nativeBuildVersion
    ? testFlightTester(nativeBuildVersion, getInstallationTimeAsync, Storage) : undefined,
};

// iOS grants limited background time only to a transfer begun while active.
const iosUpdates = enabled && Platform.OS === 'ios'
  ? requireOptionalNativeModule<{ stage(): Promise<void> }>('PepperUpdates') : null;

async function download() {
  if (!iosUpdates) return (await Updates.fetchUpdateAsync()).isNew || Updates.latestContext.isUpdatePending;
  await iosUpdates.stage();
  // Expo's native completion can run just before its download state event.
  if (Updates.latestContext.isDownloading) {
    return new Promise<boolean>(resolve => {
      const subscription = Updates.addUpdatesStateChangeListener(({ context }) => {
        if (context.isDownloading) return;
        subscription.remove();
        resolve(context.isUpdatePending);
      });
    });
  }
  return Updates.latestContext.isUpdatePending;
}

function hasPendingSend() {
  try {
    return hasPendingDraft();
  } catch {
    // Protected storage may still be locked after waking.
    return true;
  }
}

function confirmRestart() {
  return new Promise<boolean>(resolve => {
    showAlert('Update Pepper?', 'You may lose unsent changes.', [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Update anyway', style: 'destructive', onPress: () => resolve(true) },
    ], { onDismiss: () => resolve(false) });
  });
}

const UpdateContext = createContext<{
  label: string; busy: boolean; disabled: boolean; press: (focused: () => boolean) => void;
} | null>(null);

export function UpdateProvider({ nodeUpdates, deferAutomatic, hasWork, children }: {
  nodeUpdates?: NodeUpdates; deferAutomatic: boolean; hasWork: boolean; children: ReactNode;
}) {
  const { binary, node } = useReleaseUpdates(nodeUpdates?.current, undefined, installation);
  useNodeReleaseHint(nodeUpdates, node);
  const ordering = !!nodeUpdates?.ordering;
  const updatingNode = ordering || !!nodeUpdates?.installing;
  const orderError = nodeUpdates?.orderError;
  const { color } = useTheme();
  const [state, render] = useState<UpdateState>('hidden');
  const blocked = !!nodeUpdates?.visible || updatingNode;
  const [ota] = useState(() => createUpdateLifecycle({
    check: async () => (await Updates.checkForUpdateAsync()).isAvailable,
    download,
    pending: () => Updates.latestContext.isUpdatePending,
    safe: () => AppState.currentState === 'active' && !Updates.latestContext.isRestarting,
    keyboardVisible: () => Keyboard.isVisible(),
    hasPendingSend,
    confirmRestart,
    nextFrame: () => new Promise(resolve => requestAnimationFrame(() => resolve())),
    reload: () => Updates.reloadAsync({
      reloadScreenOptions: { backgroundColor: color.background, spinner: { enabled: false } },
    }),
    render,
  }));
  useLayoutEffect(() => {
    ota.block(blocked ? 'all' : hasWork ? 'confirm' : deferAutomatic || orderError ? 'automatic' : undefined);
    return () => ota.block('all');
  }, [blocked, hasWork, deferAutomatic, orderError, ota]);
  useEffect(() => {
    if (!enabled) return;
    const link = Linking.addEventListener('url', deferAutomaticUpdate);
    const listener = AppState.addEventListener('change', ota.change);
    const unsubscribe = subscribeReconnect(ota.reconnect);
    if (AppState.currentState) void ota.change(AppState.currentState);
    return () => {
      link.remove();
      unsubscribe();
      listener.remove();
      void ota.change('inactive');
    };
  }, [ota]);

  const app = !!binary || state !== 'hidden';
  // The owner may navigate away, open a draft, or lose the store offer while
  // the node restarts. Resolve the client action against the latest render.
  const client = useRef<((focused: () => boolean) => void) | undefined>(undefined);
  useLayoutEffect(() => {
    if (!app || updatingNode || state === 'updating') return;
    client.current = focused => {
      if (!focused() || AppState.currentState !== 'active') return;
      if (binary) {
        void Linking.openURL(binary.url).catch(() => showAlert('Couldn’t open ' + binary.store,
          'Open it directly to update Pepper.'));
        return;
      }
      void ota.install(focused)
        .then(result => {
          if (result === 'failed') showAlert('Couldn’t update Pepper', 'Check your connection and try again.');
        });
    };
    return () => { client.current = undefined; };
  }, [app, binary, updatingNode, ota, state]);

  const origin = useRef<{ focused: () => boolean; ready: boolean } | undefined>(undefined);
  useEffect(() => {
    const request = origin.current;
    if (ordering || !request) return;
    origin.current = undefined;
    const { focused, ready } = request;
    if (!focused() || AppState.currentState !== 'active') return;
    // The handoff can time out before the node finishes. Keep showing
    // progress rather than offering a client action that is still blocked.
    if (updatingNode) return;
    if (orderError) {
      showAlert('Node update paused', orderError, app ? [
        { text: 'Update app only', onPress: () => client.current?.(focused) },
        { text: 'Cancel', style: 'cancel' },
      ] : undefined);
    } else if (ready && !blocked) {
      client.current?.(focused);
    }
  }, [app, orderError, ordering, blocked, updatingNode]);

  function press(focused: () => boolean) {
    if (updatingNode || !app) return nodeUpdates?.show();
    if (!nodeUpdates?.available || orderError) return client.current?.(focused);
    const request = { focused, ready: false };
    origin.current = request;
    // Wait for the committed render where ordering has cleared.
    if (!nodeUpdates.disabled) nodeUpdates.show();
    nodeUpdates.orderClient(() => {
      nodeUpdates.close();
      request.ready = true;
    });
  }
  const label = updatingNode ? 'Updating node…' : state === 'updating' ? 'Updating' :
    !app ? 'Node update' : orderError ? 'Update app' : 'Update';
  const disabled = state === 'updating';
  const value = app || nodeUpdates?.available || updatingNode ? { label, busy: updatingNode || disabled, disabled, press } : null;
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function UpdateButton({ compact }: { compact?: boolean }) {
  const glass = useLiquidGlass();
  const update = use(UpdateContext);
  const navigation = useNavigation();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const { base, color, s } = useStyles();
  if (!update) return null;
  const { label, busy, disabled } = update;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label === 'Updating' ? 'Updating Pepper' : label === 'Update' ? 'Update available' : label}
      accessibilityHint={busy && !disabled ? 'Shows node update progress' : undefined}
      accessibilityState={{ busy, disabled }} testID="update-available" disabled={disabled}
      onPress={() => update.press(() => active.current && navigation.isFocused())}
      style={({ pressed }) => [s.button, compact && { width: actionSize }, !glass && pressed && base.pressed]}>
      <ButtonFace style={[s.pill, compact && s.icon]} radius={17} fallback={color.selection} disabled={disabled}>
        {busy ? <ActivityIndicator size="small" color={color.primary} /> :
          <SymbolView name="arrow.down.circle.fill" size={compact ? 20 : 16} tintColor={color.primary} />}
        {!compact && <Text style={s.text} numberOfLines={1} maxFontSizeMultiplier={1.2}>
          {label}
        </Text>}
      </ButtonFace>
    </Pressable>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  button: { minHeight: actionSize, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  pill: { height: 34, paddingHorizontal: 11, gap: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  icon: { width: 34, paddingHorizontal: 0 },
  text: { color: color.primary, fontSize: 13, fontWeight: '600' },
}));
