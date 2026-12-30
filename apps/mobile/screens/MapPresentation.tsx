import { useState, type ComponentProps, type ReactNode } from 'react';
import { ActionSheetIOS, ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { showAlert } from '../showAlert';
import { InteractiveMap } from './InteractiveMap';
import { useScreen } from './Screen';
import { SymbolView, type SFSymbol } from './symbols';
import { actionSize, themedStyles } from './theme';
import { ButtonFace, ControlSurface, noScrollIndicators, useLiquidGlass } from './ui';

type MapProps = ComponentProps<typeof InteractiveMap>;
const layers = ['standard', 'satellite', 'hybrid'] as const;
const names = ['Map', 'Satellite', 'Hybrid'];

function MapButton({ name, label, onPress, disabled, pending, single }: {
  name: SFSymbol; label: string; onPress: () => void; disabled?: boolean; pending?: boolean; single?: boolean;
}) {
  const { base, color, s } = useStyles();
  const glass = useLiquidGlass();
  const content = pending ? <ActivityIndicator color={color.primary} /> : <SymbolView name={name} size={21} tintColor={color.text} />;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled || pending}
    accessibilityState={{ disabled: disabled || pending, busy: pending }} android_ripple={{ foreground: true }}
    onPress={onPress} style={({ pressed }) => [base.action, single && !glass && s.surface,
      (disabled || (pressed && (!single || !glass))) && base.pressed]}>
    {single ? <ButtonFace style={base.action} radius={actionSize / 2} disabled={disabled || pending} fallback={color.surface}>
      {content}
    </ButtonFace> : content}
  </Pressable>;
}

// Leave the native map mounted as the bottom card changes. Only pad the camera
// by the measured controls, so at large text sizes the pin stays in view.
export function MapPresentation({ children, trailing, map, title, close, pending, finding, locate, fit, retry }: {
  children: ReactNode; trailing?: ReactNode;
  map?: Omit<MapProps, 'topInset' | 'bottomInset' | 'layer'>;
  retry?: () => void;
  title: string; close: () => void; pending: boolean; finding: boolean;
  locate: () => void; fit: () => void;
}) {
  const { rail, paddingTop, paddingLeft, paddingRight, bottom } = useScreen();
  const window = useWindowDimensions();
  const [frame, setFrame] = useState<{ width: number; height: number }>();
  const { height, width } = frame ?? window;
  const { base, color, s } = useStyles();
  const glass = useLiquidGlass();
  const [layer, setLayer] = useState<MapProps['layer']>('standard');
  const [card, setCard] = useState(160);
  const header = paddingTop + 8;
  const foot = Math.max(bottom, 8);
  const topInset = header + actionSize + 8;
  const bottomInset = foot + card + 8;
  // Let the expanded details fit above the fold while keeping the map tools
  // and the Duo rail's close button clear of the full-width card.
  const available = height - topInset - foot - 8;
  const mapHeight = Math.max(available * 0.3, actionSize * 2, rail ? rail.top + 4 + actionSize - topInset : 0);
  const maxCardHeight = Math.max(96, available - mapHeight);
  const compact = width - paddingLeft - paddingRight < 360;
  const short = height - topInset - bottomInset < actionSize * 2;
  const railRoom = rail && height - bottomInset > rail.top + actionSize * 3 + 16;
  const toolsSide = railRoom ? ('left' in rail ? { left: rail.left } : { right: rail.right })
    : { right: paddingRight + 10 };
  const fitBoth = !retry && !!map?.user && !map.onPick;
  const closeButton = <MapButton single name={Platform.OS === 'android' ? 'chevron.left' : 'xmark'}
    label="Close map" onPress={close} disabled={pending} />;

  function chooseLayer() {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ title: 'Map type', options: [...names, 'Cancel'], cancelButtonIndex: names.length },
        index => { if (layers[index]) setLayer(layers[index]); });
    } else {
      showAlert('Map type', undefined, layers.map((value, index) => ({
        text: names[index], onPress: () => setLayer(value),
      })));
    }
  }

  return <View style={base.screen} onLayout={({ nativeEvent }) => setFrame(nativeEvent.layout)}>
    {retry ? <View style={[s.unavailable, { top: topInset, bottom: bottomInset, paddingLeft, paddingRight }]}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={[s.retryContent, short && s.horizontal]}>
        {!short && <SymbolView name="mappin.and.ellipse" size={42} tintColor={color.muted} />}
        <Text style={[base.title, s.status]} accessibilityRole="alert" accessibilityLiveRegion="polite">Map unavailable</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Retry loading map" onPress={retry}
          style={({ pressed }) => [s.retry, pressed && base.pressed]}>
          <SymbolView name="arrow.clockwise" size={18} tintColor={color.onPrimary} />
          <Text style={s.retryText}>Retry</Text>
        </Pressable>
      </ScrollView>
    </View> : map ? <InteractiveMap {...map} topInset={topInset} bottomInset={bottomInset} layer={layer} />
      : <View style={[base.screen, base.center, { paddingBottom: card }]}>
        {finding ? <ActivityIndicator size="large" color={color.primary} /> :
          <SymbolView name="mappin.and.ellipse" size={52} tintColor={color.muted} />}
      </View>}
    <View style={[s.header, { top: header, left: paddingLeft + 10, right: paddingRight + 10 }]} pointerEvents="box-none">
      {!rail && closeButton}
      <View style={s.slot} pointerEvents="box-none">
        <View style={[s.surface, s.title]}>
          <ControlSurface radius={22} fallback={color.surface} />
          <Text accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.35}
            style={[base.title, compact && { fontSize: 15 }]}>{title}</Text>
        </View>
      </View>
      {fitBoth && <Pressable accessibilityRole="button" accessibilityLabel="Show all locations" onPress={fit}
        style={({ pressed }) => !glass && pressed && base.pressed}>
        <ButtonFace style={s.title} radius={22} fallback={color.surface}>
          <Text style={s.showAll} maxFontSizeMultiplier={1.35}>Show All</Text>
        </ButtonFace>
      </Pressable>}
      {!fitBoth && (trailing || (!rail && <View style={base.action} pointerEvents="none" />))}
    </View>
    {rail && <View style={[rail, s.rail]} pointerEvents="box-none">{closeButton}</View>}
    {!!map && !retry && <View style={[s.surface, s.tools, short && s.horizontal, { bottom: bottomInset }, toolsSide]}>
      <ControlSurface radius={actionSize / 2} fallback={color.surface} />
      <MapButton name="map" label={'Map type, ' + names[layers.indexOf(layer)]} onPress={chooseLayer} />
      <MapButton name="location.fill" label={map.onPick ? 'Return to my location' : 'Find my location'}
        pending={finding} onPress={locate} disabled={pending} />
    </View>}
    <View style={[s.dock, { left: rail ? 8 : paddingLeft + 8, right: rail ? 8 : paddingRight + 8, bottom: foot }]} pointerEvents="box-none">
      <View style={s.card} onLayout={event => setCard(event.nativeEvent.layout.height)}>
        <ControlSurface radius={30} fallback={color.surface} />
        <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled"
          style={{ maxHeight: maxCardHeight }}
          contentContainerStyle={s.content}>
          {children}
          {retry && map?.onPick && <Pressable accessibilityRole="button" onPress={locate} disabled={finding || pending}
            style={s.title}><Text style={s.showAll}>Return to my location</Text></Pressable>}
        </ScrollView>
      </View>
    </View>
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  unavailable: { position: 'absolute', left: 0, right: 0 },
  retryContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, gap: 12 },
  status: { textAlign: 'center', flexShrink: 1 },
  retry: { minHeight: actionSize, borderRadius: actionSize / 2, paddingHorizontal: 20, gap: 8,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', backgroundColor: color.primary },
  retryText: { fontSize: 16, fontWeight: '600', color: color.onPrimary },
  rail: { position: 'absolute', paddingTop: 4, alignItems: 'center' },
  surface: { borderRadius: actionSize / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  header: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 8 },
  slot: { flex: 1, alignItems: 'center' },
  title: { paddingHorizontal: 14, minHeight: actionSize, justifyContent: 'center', alignItems: 'center' },
  showAll: { fontSize: 15, color: color.primary, fontWeight: '600' },
  tools: { position: 'absolute' },
  horizontal: { flexDirection: 'row' },
  dock: { position: 'absolute', alignItems: 'center' },
  card: { borderRadius: 30, width: '100%', maxWidth: 580, overflow: 'hidden' },
  content: { padding: 14, gap: 5 },
}));
