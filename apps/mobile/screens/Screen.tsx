import { requireNativeView } from 'expo';
import { createContext, type ReactNode, use, useMemo, useState } from 'react';
import { Modal, type NativeSyntheticEvent, Platform, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import type { nodeIndicatorState } from '../nodeIndicator';
import { actionSize, cameraControl, useTheme } from './theme';
import { IconButton } from './ui';

type Geometry = {
  side: number; extent: number; top: number; bottom: number; inset: number;
  foldStart: number; foldEnd: number;
  barCenter?: number; barLeft?: number; barRight?: number;
};
const Probe = Platform.OS === 'ios' && parseFloat(String(Platform.Version)) >= 27.1
  ? requireNativeView<ViewProps & { onGeometry: (event: NativeSyntheticEvent<Geometry>) => void }>('PepperLayout')
  : null;

function useGeometry(layout?: Geometry) {
  const safe = useSafeAreaInsets();
  const { base } = useTheme();
  const vertical = !!layout?.side;
  const left = layout?.side === -1;
  const extent = layout ? layout.extent + layout.inset : 0;
  const paddingLeft = Math.max(safe.left, vertical && left ? extent : 0);
  const paddingRight = Math.max(safe.right, vertical && !left ? extent : 0);
  const paddingTop = vertical ? safe.top : Math.max(safe.top, layout?.top ?? 0);
  // Only bars can use the space beside the status indicators. Content without
  // a bar (including custom modal layouts) still needs the full safe area.
  const topBar = !vertical && layout?.barCenter !== undefined ? {
    marginTop: Math.max(0, layout.barCenter - base.bar.minHeight / 2),
    marginLeft: Math.max(0, (layout.barLeft ?? 0) - paddingLeft - base.bar.paddingHorizontal),
    marginRight: Math.max(0, (layout.barRight ?? 0) - paddingRight - base.bar.paddingHorizontal),
  } : undefined;
  // Floating controls already have a gutter. Keep the profile aligned with
  // the bubbles at the sidebar divider and reserve space on the status side.
  const chatBar = topBar && layout?.barCenter !== undefined ? {
    marginTop: Math.max(0, layout.barCenter - actionSize / 2 - 8),
    marginLeft: topBar.marginLeft > topBar.marginRight ? topBar.marginLeft : 0,
    marginRight: topBar.marginRight > topBar.marginLeft ? topBar.marginRight : 0,
  } : undefined;
  return {
    vertical, paddingLeft, paddingRight, paddingTop, topBar, chatBar, bottom: safe.bottom,
    fold: layout?.foldStart ? { start: layout.foldStart - paddingLeft, gap: layout.foldEnd - layout.foldStart } : null,
    rail: vertical && layout ? {
      top: Math.max(layout.top, safe.top) + 8, bottom: Math.max(layout.bottom, safe.bottom),
      width: layout.extent, ...(left ? { left: layout.inset } : { right: layout.inset }),
    } : null,
  };
}

// A moving native-stack scene gets progressively larger safe-area insets as
// it leaves the window. Measure once per presentation, outside that transition.
const ScreenContext = createContext<(ReturnType<typeof useGeometry> & { belowStatusBar?: boolean }) | null>(null);

function Presentation({ children }: { children: ReactNode }) {
  const [layout, setLayout] = useState<Geometry>();
  const screen = useGeometry(layout);
  return (
    <ScreenContext.Provider value={screen}>
      {Probe && <Probe style={StyleSheet.absoluteFill} pointerEvents="none"
        onGeometry={({ nativeEvent }) => setLayout(nativeEvent)} />}
      {children}
    </ScreenContext.Provider>
  );
}

export function ScreenProvider({ children }: { children: ReactNode }) {
  const { base } = useTheme();
  return <SafeAreaProvider style={base.screen}><Presentation>{children}</Presentation></SafeAreaProvider>;
}

export function useScreen() {
  const screen = use(ScreenContext);
  if (!screen) throw new Error('Missing screen provider');
  return screen;
}

// A strip above the navigator already paid the top safe area. Keep the
// window inset for full-screen overlays that sit outside the route bounds.
export function NavigationInsets({ belowStatusBar, children }: { belowStatusBar: boolean; children: ReactNode }) {
  const screen = useScreen();
  const value = useMemo(() => belowStatusBar ? {
    ...screen, belowStatusBar, topBar: undefined, chatBar: undefined,
    rail: screen.rail ? { ...screen.rail, top: 8 } : null,
  } : screen, [belowStatusBar, screen]);
  return <ScreenContext.Provider value={value}>{children}</ScreenContext.Provider>;
}

// The route belongs to this paired session. Opaque modal windows cover the
// root marker, so they also render it using their own presentation's insets.
export const NodeRouteContext = createContext<ReturnType<typeof nodeIndicatorState>>(undefined);

export function NodeRouteMarker({ root = false }: { root?: boolean }) {
  const route = use(NodeRouteContext);
  const { paddingLeft, paddingTop, vertical } = useScreen();
  if (!route) return null;

  // On a vertical Duo the status bar moves to the side. Follow the
  // leading gutter down past the rounded corner and clear of the title.
  const position = { left: paddingLeft + 2, top: vertical ? Math.max(paddingTop + 1, 40) : paddingTop + 1 };
  const marker = <View testID="node-route" pointerEvents="none" accessible accessibilityRole="image"
    accessibilityLabel={route.label} style={[indicator.rim, position]}>
    <View style={[indicator.dot, { backgroundColor: route.color }]}>
      {route.kind === 'relay' && <View style={indicator.hole} />}
    </View>
  </View>;
  if (root && Platform.OS === 'ios') {
    return <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>{marker}</FullWindowOverlay>;
  }
  return marker;
}

const indicator = StyleSheet.create({
  rim: { position: 'absolute', width: 12, height: 12, borderRadius: 6, backgroundColor: cameraControl.backdrop,
    borderWidth: 1, borderColor: cameraControl.ink, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  hole: { width: 4, height: 4, borderRadius: 2, backgroundColor: cameraControl.backdrop },
});

type Props = {
  children: ReactNode; title?: string; navigation?: ReactNode;
  extendBottom?: boolean; extendTop?: boolean;
};

export function Screen({ children, title, navigation, extendBottom, extendTop }: Props) {
  const screen = useScreen();
  const { base } = useTheme();
  const { paddingLeft, paddingRight, bottom, rail, topBar } = screen;
  const bar = title || (!rail && navigation);
  const paddingTop = screen.belowStatusBar || (topBar && (bar || extendTop)) ? 0 : screen.paddingTop;
  return (
    <View style={base.screen}>
      <View style={[base.screen, { paddingTop, paddingLeft, paddingRight, paddingBottom: extendBottom ? 0 : bottom }]}>
        {!!bar && <View style={[base.bar, topBar]}>
          {!rail && navigation}
          {title && <Text accessibilityRole="header" numberOfLines={2} style={[base.title, { flex: 1, textAlign: 'center' }]}>{title}</Text>}
          {title && !rail && !!navigation && <View style={{ width: actionSize }} />}
        </View>}
        {children}
      </View>
      {rail && navigation && <View testID="navigation-rail" pointerEvents="box-none"
        style={[rail, { position: 'absolute', alignItems: 'center' }]}>
        <View style={{ gap: 8, paddingVertical: 4 }}>
          {navigation}
        </View>
      </View>}
    </View>
  );
}

export function Sheet({ title, close, back, pending, children }: {
  title: string; close: () => void; back?: () => void; pending?: boolean; children: ReactNode;
}) {
  const dismiss = back ?? close;
  return (
    <Modal visible presentationStyle="pageSheet" animationType="slide" allowSwipeDismissal={!pending && !back}
      onRequestClose={() => { if (!pending) dismiss(); }}>
      <ScreenProvider>
        <Screen title={title} navigation={<IconButton name={back ? 'chevron.left' : 'xmark'}
          label={back ? 'Back' : 'Close'} onPress={dismiss} disabled={pending} compact />}>
          {children}
        </Screen>
        {Platform.OS === 'android' && <NodeRouteMarker />}
      </ScreenProvider>
    </Modal>
  );
}
