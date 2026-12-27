import { Camera, CameraView } from 'expo-camera';
import { SymbolView } from './symbols';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { classifyInvitationLink } from '../invitationLink';
import { signInFirst } from '../mobileInvitation';
import { themedStyles } from './theme';

type CameraState = 'permission' | 'starting' | 'ready' | 'denied' | 'unavailable';

type ScanTarget = { onInvitation: (url: string) => void } | { onDesktop: (endpoint: string) => void };

export function PairScanner(target: ScanTarget) {
  const desktop = 'onDesktop' in target;
  const { base, color, s } = useStyles();
  const camera = useRef<CameraView>(null);
  const accepted = useRef(false);
  const [state, setState] = useState<CameraState>('permission');
  const [hint, setHint] = useState('');

  // This component mounts only after the user taps Scan QR code. Recheck
  // permission on return from Settings and release the camera on background.
  useEffect(() => {
    let generation = 0;
    async function check(ask: boolean) {
      const attempt = ++generation;
      try {
        const permission = await (ask ? Camera.requestCameraPermissionsAsync() : Camera.getCameraPermissionsAsync());
        if (attempt !== generation) return;
        if (!permission.granted) setState('denied');
        else setState(previous => previous === 'ready' ? 'ready' : 'starting');
      } catch {
        if (attempt === generation) setState('unavailable');
      }
    }
    void check(true);
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') void check(false);
      if (next === 'background') {
        generation++;
        setState('permission');
      }
    });
    return () => { generation++; subscription.remove(); };
  }, []);

  useEffect(() => {
    if (state !== 'starting') return;
    const timer = setTimeout(() => setState('unavailable'), 7000);
    return () => clearTimeout(timer);
  }, [state]);

  async function ready() {
    const view = camera.current;
    if (!view) return;
    // Expo's web-only isAvailableAsync cannot detect a phone without
    // an available camera. The native preview can report ready with no lens.
    if (Platform.OS === 'ios') {
      const lenses = await view.getAvailableLensesAsync().catch(() => []);
      if (camera.current !== view) return;
      if (!lenses.length) return setState('unavailable');
    }
    setState('ready');
  }

  function scan({ data }: { data: string }) {
    if (accepted.current || !camera.current) return;
    const link = classifyInvitationLink(data);
    if (desktop) {
      if (link.type !== 'desktop') return setHint('Scan the sign-in code in Pepper on your computer.');
      accepted.current = true;
      return target.onDesktop(link.endpoint);
    }
    if (link.type === 'desktop') return setHint(signInFirst);
    if (link.type === 'node' || link.type === 'contact') {
      accepted.current = true;
      return target.onInvitation(link.url);
    }
    setHint('Unrecognized QR code. Try the code on your node’s setup page.');
  }

  if (state === 'unavailable' || state === 'denied') {
    const denied = state === 'denied';
    return (
      <View style={s.fallback}>
        <SymbolView name="camera.fill" size={38} tintColor={color.primary} />
        <Text accessibilityRole="header" style={[base.heading, s.center]}>
          {denied ? 'Camera access is off' : 'Camera unavailable'}
        </Text>
        <Text style={[base.copy, s.center]}>
          {desktop ? 'Use your phone’s Camera app to scan the code, or sign in directly on your computer with a passkey.'
            : denied ? 'Allow camera access in Settings to scan a QR code, or paste your node link.'
            : 'Paste your node link to connect without a camera.'}
        </Text>
        {denied && <Pressable accessibilityRole="button" style={({ pressed }) => [s.settings, pressed && base.pressed]}
          onPress={() => Linking.openSettings().catch(() => setHint('Open Settings → Apps → Pepper → Camera.'))}>
          <Text style={[base.title, { color: color.onPrimary }]}>Open Settings</Text>
        </Pressable>}
        {denied && hint ? <Text style={base.copy}>{hint}</Text> : null}
      </View>
    );
  }
  return (
    <>
      <Text accessibilityRole="header" style={[base.heading, s.center]}>{desktop ? 'Link desktop' : 'Scan your node’s QR code'}</Text>
      <Text style={[base.copy, s.guide, s.center]}>
        {desktop ? 'Scan the QR code in Pepper on your own computer.'
          : 'Center the QR code from the node’s setup page in the frame.'}
      </Text>
      <View style={s.preview}>
        {state !== 'permission' && <CameraView style={StyleSheet.absoluteFill} ref={camera} facing="back" mute
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={scan}
          onCameraReady={ready} onMountError={() => setState('unavailable')} />}
        {state !== 'ready' ? <ActivityIndicator color={color.primary} size="large" /> : (
          <View pointerEvents="none" style={s.frame}>
            <View style={[s.corner, s.topLeft]} />
            <View style={[s.corner, s.topRight]} />
            <View style={[s.corner, s.bottomLeft]} />
            <View style={[s.corner, s.bottomRight]} />
          </View>
        )}
      </View>
      {hint ? <Text accessibilityRole="alert" style={[base.copy, s.warning, s.center]}>{hint}</Text> : null}
    </>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  center: { textAlign: 'center' },
  guide: { marginVertical: 18, maxWidth: 310, alignSelf: 'center' },
  fallback: { gap: 16, alignItems: 'center' },
  settings: { width: '100%', padding: 16, alignItems: 'center', backgroundColor: color.primary, borderRadius: 17 },
  warning: { marginTop: 18, color: color.warning },
  preview: { aspectRatio: 1, width: '100%', maxWidth: 360, alignSelf: 'center', alignItems: 'center',
    justifyContent: 'center', borderRadius: 28, overflow: 'hidden', backgroundColor: color.surface },
  frame: { position: 'absolute', inset: 24 },
  corner: { position: 'absolute', height: 38, width: 38, borderColor: color.primary },
  topLeft: { top: 0, left: 0, borderTopLeftRadius: 15, borderLeftWidth: 4, borderTopWidth: 4 },
  topRight: { top: 0, right: 0, borderTopRightRadius: 15, borderRightWidth: 4, borderTopWidth: 4 },
  bottomLeft: { bottom: 0, left: 0, borderBottomLeftRadius: 15, borderLeftWidth: 4, borderBottomWidth: 4 },
  bottomRight: { bottom: 0, right: 0, borderBottomRightRadius: 15, borderRightWidth: 4, borderBottomWidth: 4 },
}));
