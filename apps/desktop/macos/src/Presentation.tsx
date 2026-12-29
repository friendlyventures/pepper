import React from 'react';
import { Text, View } from 'react-native';
import { maxScreenZoom } from '../../shared/presentation';
import { usePresentation, type PresentationProps } from '../../shared/usePresentation';
import { CallVideo } from './CallVideo';
import { Glyph, MacPressable, s } from './ui';

export type { ScreenKey } from '../../shared/usePresentation';
export const screenKeys = [
  ...['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map(key => ({ key })),
  { key: '+', shiftKey: true }, { key: '=', shiftKey: true },
];

// Keep drag updates local to the stage. The shared screen is one continuous
// native video surface, including while waiting for its first measured frame.
export function Presentation(props: PresentationProps) {
  const { callId, name } = props;
  const { zoom, frame, resize, command, zoomed, begin, pan, end } = usePresentation(props);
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
      onResponderGrant={({ nativeEvent: e }) => begin(e.pageX, e.pageY)}
      onResponderMove={({ nativeEvent: e }) => pan(e.pageX, e.pageY)}
      onResponderRelease={end} onResponderTerminate={end}>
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
