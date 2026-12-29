import React, { useLayoutEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { maxScreenZoom, panScreen, presentationFrame, presentationKey, type ScreenZoom } from '../../shared/presentation';
import { CallVideo } from './CallVideo';
import { Glyph, MacPressable, s } from './ui';

export type ScreenKey = React.RefObject<((key: string) => boolean) | null>;
export const screenKeys = [
  ...['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map(key => ({ key })),
  { key: '+', shiftKey: true }, { key: '=', shiftKey: true },
];

// Keep drag updates local to the stage. The shared screen is one continuous
// native video surface, including while waiting for its first measured frame.
export function Presentation({ callId, name, width, height, screenKey, saved }: {
  callId: string; name: string; width: number; height: number;
  screenKey: ScreenKey; saved: React.RefObject<ScreenZoom>;
}) {
  const [port, resize] = useState({ width: 0, height: 0 });
  const [zoom, update] = useState(() => saved.current);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const image = { width, height };
  const frame = presentationFrame(port, image, zoom);
  const zoomed = zoom.scale > 1;
  useLayoutEffect(() => {
    drag.current = null;
    // Clamp the saved focal point too. Once an axis is letterboxed, a
    // later zoom must start at its visible center, not a stale edge.
    if (port.width && port.height) saved.current = panScreen(port, { width, height }, saved.current, 0, 0);
    update(saved.current);
  }, [saved, width, height, port]);

  function move(next: ScreenZoom) {
    saved.current = next;
    update(next);
  }

  function command(key: string) {
    if (!frame) return false;
    const next = presentationKey(port, image, saved.current, key);
    if (!next) return false;
    drag.current = null;
    move(next);
    return true;
  }
  useLayoutEffect(() => {
    screenKey.current = command;
    return () => { screenKey.current = null; };
  });
  if (!CallVideo) return null;
  function button(key: string, label: string, enabled: boolean, symbol?: string) {
    return <MacPressable focusable={enabled} accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={key === '+' ? 'Plus to zoom in. Use arrow keys to pan.' : key === '-' ? 'Minus to zoom out.' : 'Press zero to fit.'}
      disabled={!enabled} accessibilityState={{ disabled: !enabled }} onPress={() => command(key)}
      highlight="#ffffff36" style={[s.center, { minWidth: 36, height: 32, borderRadius: 16, paddingHorizontal: 10,
        backgroundColor: '#ffffff16', cursor: enabled ? 'pointer' : 'default', opacity: enabled ? 1 : 0.45 }]}>
      {symbol ? <Glyph name={symbol} size={14} color="white"/> : <Text style={{ fontSize: 13, color: 'white' }}>Fit</Text>}
    </MacPressable>;
  }
  return <>
    <View style={[s.fill, { overflow: 'hidden', backgroundColor: 'black', cursor: zoomed ? 'grab' : 'default' }]}
      onLayout={({ nativeEvent: { layout } }) => {
        resize({ width: layout.width, height: layout.height });
      }}
      onStartShouldSetResponder={() => zoomed}
      onResponderGrant={({ nativeEvent: e }) => { drag.current = { x: e.pageX, y: e.pageY }; }}
      onResponderMove={({ nativeEvent: e }) => {
        const last = drag.current;
        if (!last) return;
        drag.current = { x: e.pageX, y: e.pageY };
        move(panScreen(port, image, saved.current, e.pageX - last.x, e.pageY - last.y));
      }}
      onResponderRelease={() => { drag.current = null; }}
      onResponderTerminate={() => { drag.current = null; }}>
      <CallVideo callId={callId} local={false} contentFit="contain" pointerEvents="none"
        accessibilityLabel={name + ' shared screen'} accessibilityHint="Use plus and minus to zoom, arrow keys to pan, and zero to fit."
        style={frame ? { position: 'absolute', ...frame } : s.fill}/>
    </View>
    <View style={[s.row, { justifyContent: 'center', paddingTop: 8 }]}>
      {button('-', 'Zoom out', zoomed, 'minus')}
      <Text style={{ width: 48, fontVariant: ['tabular-nums'], color: 'white', textAlign: 'center', fontSize: 13 }}>
        {Math.round(zoom.scale * 100)}%
      </Text>
      {button('+', 'Zoom in', !!frame && zoom.scale < maxScreenZoom, 'plus')}
      {button('0', 'Fit shared screen to window', zoomed)}
    </View>
  </>;
}
