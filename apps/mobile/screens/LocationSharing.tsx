import { requireNativeView } from 'expo';
import { useContext, useEffect, useReducer, useRef, useState } from 'react';
import { ActivityIndicator, Clipboard, Linking, Modal, Platform, Pressable, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { useLocationSharing } from '../liveLocation';
import { canShareLiveLocation, googleMapsScheme, isLiveLocation, locationCoordinates, locationLabel, locationMapsUrl, locationDirectionsUrl,
  type LocationFix, type SharedLocation } from '../location';
import { cancelLocationRequest, hasMapPreview, requestLocation } from '../locationNative';
import { subscribeReconnect } from '../subscribeReconnect';
import { MediaCopyActions } from '../MessagePhoto';
import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { AttachedSheet, useSheetMotion } from './AttachedSheet';
import { MapMarker } from './InteractiveMap';
import { BubbleTime } from './MessageMotion';
import { MapPresentation } from './MapPresentation';
import { NodeRouteMarker, ScreenProvider } from './Screen';
import { SymbolView, type SFSymbol } from './symbols';
import { actionSize, mediaControl, themedStyles } from './theme';
import { Avatar, ButtonFace, dayLabel, timeLabel } from './ui';

function useCountdown(until?: number) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!until) return;
    const remaining = until - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setTick(n => n + 1),
      remaining > 60_000 ? remaining % 60_000 || 60_000 : Math.min(1000, remaining));
    return () => clearTimeout(timer);
  }, [until, tick]);
  // A new fix can arrive between countdown ticks. Always evaluate it against the current clock.
  // eslint-disable-next-line react-hooks/purity
  return Date.now();
}

function remaining(until: number, now: number, compact = false) {
  const suffix = compact ? '' : ' left';
  const seconds = Math.ceil((until - now) / 1000);
  if (seconds < 60) return seconds + 's' + suffix;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes + (compact ? 'm' : ' min left');
  return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '') + suffix;
}

const distance = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const feet = /-(US|LR|MM)(-|$)/i.test(distance.resolvedOptions().locale);

function precision(fix: LocationFix) {
  if (!fix.accuracy) return 'Dropped pin';
  return 'Accurate to ' + lengthLabel(fix.accuracy);
}

function lengthLabel(metres: number) {
  const milesOrKm = feet ? metres / 1609.344 : metres / 1000;
  // Round up so a coarse fix never looks more precise than it is.
  return milesOrKm >= 1
    ? distance.format(Math.ceil(milesOrKm * 10) / 10) + (feet ? ' mi' : ' km')
    : distance.format(Math.ceil(feet ? metres / 0.3048 : metres)) + (feet ? ' ft' : ' m');
}

export function LiveLocationBanner({ contacts, peer }: { contacts: Person[]; peer?: string }) {
  const { active, stop } = useLocationSharing();
  const { s, color, base } = useStyles();
  const now = useCountdown(active?.expiresAt);
  if (!active || active.expiresAt <= now || (peer && peer !== active.peer)) return null;
  const name = contacts.find(p => p.id === active.peer)?.name;
  return (
    <View style={s.banner}>
      <SymbolView name="location.circle.fill" size={26} tintColor={color.primary} />
      <View style={s.detail}>
        <Text numberOfLines={1} style={s.bannerTitle}>{name ? 'Sharing with ' + name : 'Sharing live location'}</Text>
        <Text style={base.note}>Live location · {remaining(active.expiresAt, now)}</Text>
      </View>
      <Pressable accessibilityRole="button" testID="stop-live-location" accessibilityLabel="Stop sharing live location"
        style={({ pressed }) => [s.stop, pressed && base.pressed]} onPress={stop}>
        <Text style={s.danger}>Stop</Text>
      </Pressable>
    </View>
  );
}

// Older binaries may receive this JS through an OTA update. Keep the
// coordinates and existing interactive viewer functional on those builds.
const Preview = hasMapPreview ? requireNativeView<ViewProps & {
  scene: { latitude: number; longitude: number; dark: boolean };
}>('PepperLocation', 'LocationPreview') : null;

function MapPreview({ point, held }: { point: SharedLocation; held: boolean }) {
  const { navigation } = useStyles();
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const ready = revision > 0;
  useEffect(() => {
    // Dismissing the sheet reveals the conversation during the drag. Keep
    // loaded tiles mounted, but defer new pins and retries until the return.
    if (held) return;
    // Skip rows passing through during a fling. Retry visible pins if the
    // device regains service while the chat remains open.
    const timeout = ready ? undefined : setTimeout(refresh, 120);
    const remove = subscribeReconnect(refresh);
    return () => { clearTimeout(timeout); remove(); };
  }, [held, ready]);
  const { latitude, longitude } = point;
  return Preview && ready ? <Preview key={revision} style={StyleSheet.absoluteFill}
    scene={{ latitude, longitude, dark: navigation.dark }} /> : null;
}

export function LocationCard({ point, sender, width, outgoing, joinTop, onOpen, preview, time }: {
  point: SharedLocation; sender?: Person; width: number; outgoing: boolean; joinTop: boolean; time?: string; onOpen: () => void; preview?: 'visible' | 'held';
}) {
  const actions = useContext(MediaCopyActions);
  const { base, s } = useStyles();
  const now = useCountdown(!point.stoppedAt ? point.expiresAt : undefined);
  const live = isLiveLocation(point, now);
  const freshness = point.expiresAt ? timeLabel(point.timestamp) : undefined;
  const subtitle = point.expiresAt && live
    ? remaining(point.expiresAt, now) + ' · Updated ' + freshness
    : point.expiresAt ? 'Last update ' + freshness : precision(point);
  const size = Math.max(9, Math.min(width, 302));
  // Keep the timestamp clear of the provider's attribution on very narrow rows.
  const overlayClock = size >= 182;
  return (
    <Pressable {...actions} accessibilityLabel={[locationLabel(point, now), subtitle, locationCoordinates(point), time].filter(Boolean).join(', ')}
      accessibilityHint="View on map" accessibilityRole="button" onPress={onOpen}
      style={({ pressed }) => [{ minWidth: size }, pressed && base.pressed]}>
      <View style={[s.preview, joinTop ? s.underHeader : s.standalone, outgoing ? s.sent : s.received,
        { height: Math.max(130, Math.round(size / 2) + 2) }]} pointerEvents="none">
        <Text style={s.coordinates} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.5}>{locationCoordinates(point)}</Text>
        {preview && Preview && Math.abs(point.latitude) < 85 &&
          <MapPreview key={point.latitude + ':' + point.longitude} point={point} held={preview === 'held'} />}
        <View style={s.previewMarker}><MapMarker sender={point.expiresAt ? sender : undefined} /></View>
        {!!point.expiresAt && <View style={[s.badge, { maxWidth: Math.max(48, size / 2 - 38) }]}>
          <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.25} style={s.state}>
            {!live ? 'Ended' : size < 230 ? 'Live' : 'Live · ' + remaining(point.expiresAt, now, true)}
          </Text>
        </View>}
        {time && overlayClock && <BubbleTime time={time} outgoing={outgoing} media />}
      </View>
      {time && !overlayClock && <BubbleTime time={time} outgoing={outgoing} />}
    </Pressable>
  );
}

function Option({ icon, title, note, onPress, disabled, danger }: {
  icon: SFSymbol; title: string; note?: string; onPress: () => void; disabled?: boolean; danger?: boolean;
}) {
  const { color, s, base } = useStyles();
  const ink = danger ? color.error : color.primary;
  return (
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
      style={({ pressed }) => [s.option, (disabled || pressed) && base.pressed]} onPress={onPress}>
      <View style={s.icon}><SymbolView name={icon} size={icon === 'location.circle.fill' ? 40 : 24}
        tintColor={icon === 'location.circle.fill' ? color.online : ink} /></View>
      <View style={s.detail}>
        <Text style={[base.title, { color: ink }]}>{title}</Text>
        {!!note && <Text style={base.note}>{note}</Text>}
      </View>
    </Pressable>
  );
}

function isStaleFix(fix: LocationFix) {
  return Date.now() - fix.timestamp > 60_000;
}

function locationError(error: unknown) {
  switch ((error as { code?: string })?.code) {
    case 'ERR_LOCATION_PERMISSION': return 'Allow location access in Settings to share your position.';
    case 'ERR_LOCATION_TIMEOUT': return 'Finding your location took too long. Try again with a clearer view of the sky.';
    case 'ERR_LOCATION_ACTIVE': return 'Stop your current live location before starting another.';
    case 'ERR_LOCATION_EXPIRED': return 'This location is out of date. Refresh it and try again.';
    default: return error instanceof Error && !('code' in error)
      ? error.message : 'Location is unavailable. Check Location Services and try again.';
  }
}

function distanceAway(a: LocationFix, b: LocationFix) {
  const radians = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * radians / 2) ** 2 +
    Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) *
    Math.sin((a.longitude - b.longitude) * radians / 2) ** 2;
  return lengthLabel(12_742_000 * Math.asin(Math.sqrt(Math.min(h, 1)))) + ' away';
}

function Place({ point, sender, user, now, recenter, details, showDetails, more }: {
  details?: { google: boolean }; showDetails: () => void; more?: React.ReactNode;
  point: SharedLocation; sender: Person; user?: LocationFix; now: number; recenter?: () => void;
}) {
  const { base, color, s } = useStyles();
  const [copied, setCopied] = useState('');
  const coords = locationCoordinates(point);
  const live = isLiveLocation(point, now);
  const day = dayLabel(point.timestamp);
  const time = (day === 'Today' ? '' : day + ' ') + timeLabel(point.timestamp);
  const subtitle = point.expiresAt
    ? 'Updated ' + time + ' · ' + (live ? remaining(point.expiresAt, now, true) + ' left' : 'Sharing ended')
    : time + ' · ' + (user ? distanceAway(point, user) : precision(point));
  const provider = Platform.OS === 'ios' ? 'apple' : 'google';
  const open = (url: string) => {
    void Linking.openURL(url).catch(() => {
      if (!details) void showDetails();
      showAlert('Couldn’t open Maps', 'You can copy the coordinates instead.');
    });
  };
  return <>
    <View style={s.row}>
      <Pressable style={({ pressed }) => [s.sender, pressed && base.pressed]} disabled={!recenter}
        accessibilityRole={recenter ? 'button' : 'text'}
        accessibilityHint={recenter && 'Center the map on this location'} onPress={recenter}>
        {point.expiresAt ? <Avatar person={sender} size={40} /> : <View style={s.pin}>
          <SymbolView name="mappin.and.ellipse" size={22} tintColor={color.onPrimary} />
        </View>}
        <View style={s.detail}>
          <Text style={s.cardTitle} numberOfLines={1}>{point.expiresAt ? sender.name : 'Location'}</Text>
          <Text style={base.note}>{subtitle}</Text>
          {!!point.expiresAt && user && <Text style={base.note}>{distanceAway(point, user)}</Text>}
          {details && <Text style={base.note}>{point.expiresAt ? precision(point) : 'From ' + sender.name}</Text>}
        </View>
      </Pressable>
      {more}
    </View>
    {details && <>
      <Option icon={copied === coords ? 'checkmark' : 'doc.on.doc'} title={copied === coords ? 'Copied' : 'Copy coordinates'}
        note={coords} onPress={() => { Clipboard.setString(coords); setCopied(coords); }} />
      <Option icon="map" title={details.google ? 'Open in Apple Maps' : 'Open in Maps'}
        onPress={() => open(locationMapsUrl(point, provider))} />
      {details.google && <Option icon="map" title="Open in Google Maps"
        onPress={() => open(locationMapsUrl(point, 'google-ios'))} />}
    </>}
    <Pressable accessibilityRole="button" testID="location-directions" onPress={() => open(locationDirectionsUrl(point, provider))}
      style={({ pressed }) => [s.directions, pressed && base.pressed]}>
      <Text style={s.directionsText}>Get Directions</Text>
    </Pressable>
  </>;
}

type LocationProps = {
  person: Person;
  viewing?: { point: SharedLocation; sender: Person };
  liveAllowed: boolean;
  close: () => void;
  sent: () => void;
};

type Focus = 'pin' | 'user' | 'all';

export function LocationSheet({ person, viewing, liveAllowed, close, sent }: LocationProps) {
  const { base, color, s } = useStyles();
  const { active, sendLocation, start, stop } = useLocationSharing();
  const [device, setDevice] = useState<LocationFix>();
  const [pin, move] = useState<LocationFix>();
  const [finding, setFinding] = useState(!viewing);
  const [moving, setMoving] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<unknown>();
  const [details, setDetails] = useState<{ google: boolean }>();
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState(false);
  const [camera, focus] = useReducer<{ revision: number; focus: Focus }, [Focus]>(
    (c, target) => ({ revision: c.revision + 1, focus: target }),
    { revision: 0, focus: 'pin' },
  );
  const busy = useRef(false);
  const android = Platform.OS === 'android';
  const motion = useSheetMotion(android, close);
  const point = viewing?.point ?? pin ?? device;
  // While already sharing with this contact, use our own live fixes for
  // distance and Show All without starting another location request.
  const liveFix = viewing && viewing.sender.id === person.id && active?.peer === person.id
    ? active.fix : undefined;
  const ownFix = liveFix && (!device || liveFix.timestamp > device.timestamp) ? liveFix : device;
  const now = useCountdown(viewing?.point.stoppedAt ? undefined : viewing?.point.expiresAt);
  const canLive = canShareLiveLocation(person);
  // Opening a received share never starts GPS. Only the picker, Locate or
  // an explicit request to share back can ask for a device fix.
  const viewer = !!viewing;
  useEffect(() => {
    if (!finding) return;
    let cancelled = false;
    let settled = false;
    requestLocation().then(fix => {
      if (cancelled) return;
      setDevice(fix);
      move(undefined);
      focus(viewer ? 'user' : 'pin');
    }, reason => {
      if (cancelled) return;
      setError(reason);
      setChoosing(false);
    }).finally(() => {
      settled = true;
      if (!cancelled) setFinding(false);
    });
    return () => {
      cancelled = true;
      if (!settled) void cancelLocationRequest().catch(() => {});
    };
  }, [finding, viewer, focus]);
  function refresh() {
    setError(undefined);
    if (liveFix && !isStaleFix(liveFix)) {
      focus('user');
      return;
    }
    setFinding(true);
  }
  async function showDetails() {
    // Resolve the menu before expanding the card. Never probe with a location.
    const google = Platform.OS === 'ios' && await Linking.canOpenURL(googleMapsScheme).catch(() => false);
    setDetails({ google });
  }
  function chooseLive() {
    setChoosing(true);
    if (!device || isStaleFix(device)) refresh();
  }
  function dismiss() {
    if (busy.current) return;
    if (choosing) setChoosing(false);
    else if (android) motion.dismiss();
    else close();
  }
  async function share(minutes?: 15 | 60 | 480) {
    // A displayed message or dropped pin must never become the initial
    // position of a live session. Live shares always use a fresh GPS fix.
    if (busy.current || motion.closing.get() || moving || finding || !device || (viewer && !minutes) ||
        (minutes && (!canLive || !liveAllowed || active))) return;
    if ((minutes || !pin) && isStaleFix(device)) {
      setChoosing(false);
      setError({ code: 'ERR_LOCATION_EXPIRED' });
      return;
    }
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (minutes) await start(person.id, device, minutes);
      else sendLocation(person.id, pin ?? device);
      sent();
    } catch (reason) {
      setError(reason);
      setChoosing(false);
      busy.current = false;
      setPending(false);
    }
  }
  const stopHere = active?.peer === person.id;
  const shareRow = stopHere ? (
    <Option icon="stop.fill" title="Stop sharing my live location" danger onPress={() => { stop(); close(); }} />
  ) : canLive && (viewer || device) && (
    <Option icon="location.circle.fill" title="Share My Live Location…" disabled={!liveAllowed || pending || !!active || finding || moving}
      note={active ? 'Stop your other live location first.' : !liveAllowed ? 'Reconnect to share live location.' : 'Updated in real time as you move'}
      onPress={chooseLive} />
  );
  const inHeader = viewing && !viewing.point.expiresAt && !ownFix;
  const more = viewing && !choosing && (
    <Pressable accessibilityRole="button" accessibilityLabel="Location details" accessibilityState={{ expanded: !!details }}
      onPress={() => details ? setDetails(undefined) : void showDetails()} style={({ pressed }) => pressed && base.pressed}>
      <ButtonFace style={base.action} radius={actionSize / 2} fallback={color.surface}>
        <SymbolView name="ellipsis" size={20} tintColor={color.text} />
      </ButtonFace>
    </Pressable>
  );
  const denied = (error as { code?: string })?.code === 'ERR_LOCATION_PERMISSION';
  const content = (
    <ScreenProvider>
      <MapPresentation trailing={inHeader && more}
        title={viewing ? isLiveLocation(viewing.point, now) ? 'Live location' : 'Location' : 'Share location'} close={dismiss} pending={pending} finding={finding}
        retry={unavailable ? () => setUnavailable(false) : undefined}
        fit={() => focus('all')} locate={refresh}
        map={point && {
          point, user: ownFix, ...camera,
          sender: viewing?.point.expiresAt ? viewing.sender : undefined,
          onPick: viewer ? undefined : move, onMoving: setMoving, onUnavailable: () => setUnavailable(true),
        }}>
        {finding && <View style={s.row}><ActivityIndicator color={color.primary} />
          <Text style={base.copy}>Finding your location…</Text></View>}
        {!!error && <>
          <Text style={s.danger} accessibilityRole="alert">{locationError(error)}</Text>
          <Option icon="arrow.clockwise" title="Refresh location" onPress={refresh} />
          {denied && <Option icon="gearshape" title="Open Settings" onPress={() => void Linking.openSettings().catch(setError)} />}
        </>}
        {choosing ? <>
          <Text style={base.title}>Share with {person.name} for…</Text>
          <Text style={base.copy}>Your device updates your location in the background. Updates may pause without service. Stop anytime. The last pin stays in the chat.</Text>
          {!liveAllowed && !pending && <Text style={s.danger}>Reconnect to start sharing live location.</Text>}
          {([15, 60, 480] as const).map(minutes => <Option key={minutes} icon="clock"
            disabled={pending || !liveAllowed || finding || !device || moving || !!active}
            title={minutes === 15 ? '15 minutes' : minutes === 60 ? '1 hour' : '8 hours'} onPress={() => void share(minutes)} />)}
          {pending ? <ActivityIndicator /> : <Option icon="chevron.left" title="Back" onPress={dismiss} />}
        </> : viewing ? <>
          <Place {...viewing} user={ownFix} now={now} details={details} showDetails={showDetails} more={!inHeader && more}
            recenter={unavailable ? undefined : () => focus('pin')} />
          {(stopHere || details || !!viewing.point.expiresAt) && shareRow}
        </> : <>
          <View style={s.target}>
            <Avatar person={person} size={28} />
            <Text style={[base.copy, s.detail]} numberOfLines={2}>To {person.name}</Text>
          </View>
          {point && <Option icon={pin ? 'mappin.and.ellipse' : 'location.fill'} disabled={pending || moving || finding}
            title={pin ? 'Send this location' : 'Send my current location'} note={pin ? locationCoordinates(pin) : precision(point)}
            onPress={() => void share()} />}
          {shareRow}
        </>}
      </MapPresentation>
      {android && <NodeRouteMarker />}
    </ScreenProvider>
  );
  if (android) return <Modal transparent statusBarTranslucent navigationBarTranslucent hardwareAccelerated onRequestClose={dismiss}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AttachedSheet motion={motion} fullHeight locked={pending || choosing}>{content}</AttachedSheet>
    </GestureHandlerRootView>
  </Modal>;
  return <Modal visible presentationStyle="pageSheet" animationType="slide"
    allowSwipeDismissal={!pending && !choosing} onRequestClose={dismiss}>{content}</Modal>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  detail: { flex: 1, gap: 2 },
  icon: { ...base.center, width: 40 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 52 },
  pin: { ...base.center, width: 40, height: 40, borderRadius: 20, backgroundColor: color.primary },
  sender: { flex: 1, flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 52 },
  directions: { ...base.center, minHeight: 44, borderRadius: 22, backgroundColor: color.primary, marginTop: 3 },
  directionsText: { color: color.onPrimary, fontWeight: '600', fontSize: 16 },
  preview: { overflow: 'hidden', backgroundColor: color.surface, margin: 1.5 },
  sent: { borderBottomLeftRadius: 16, borderBottomRightRadius: 5 },
  received: { borderBottomLeftRadius: 5, borderBottomRightRadius: 16 },
  badge: { position: 'absolute', top: 8, left: 8, backgroundColor: mediaControl.fill,
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 14 },
  state: { color: mediaControl.ink, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  underHeader: { marginTop: 7 },
  standalone: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  coordinates: { ...base.note, position: 'absolute', left: 8, right: 8, top: '64%', textAlign: 'center' },
  previewMarker: { position: 'absolute', left: '50%', top: '50%' },
  cardTitle: { ...base.title, fontSize: 16 },
  target: { ...base.bar, minHeight: 30, paddingHorizontal: 4 },
  option: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingVertical: 7, gap: 10 },
  banner: { ...base.bar, marginHorizontal: 12, marginBottom: 6, paddingRight: 4, borderRadius: 18, backgroundColor: color.surface },
  bannerTitle: { ...base.title, fontSize: 15 },
  stop: { ...base.center, minHeight: 48, paddingHorizontal: 12 },
  danger: { ...base.copy, color: color.error, fontWeight: '600' },
}));
