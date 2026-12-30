import React from 'react';
import { Text, View } from 'react-native';
import { maxScreenZoom } from '../../shared/presentation';
import { usePresentation, type PresentationProps } from '../../shared/usePresentation';
import { useCameraPreview, type PreviewCorner } from '../../shared/useCameraPreview';
import { previewSize } from '../../../mobile/callPreview';
import { SelfPreview } from './CameraStage';
import { CallVideo } from './CallVideo';
import { GlassButton } from './Glass';
import { Glyph, s } from './ui';

export type { ScreenKey } from '../../shared/usePresentation';
export const screenKeys = [
  ...['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map(key => ({ key })),
  { key: '+', shiftKey: true }, { key: '=', shiftKey: true },
];

// Keep drag updates local to the stage. The shared screen is one continuous
// native video surface, including while waiting for its first measured frame.
export function Presentation(props: PresentationProps & { camera?: boolean; preview?: boolean; corner: PreviewCorner }) {
  const { callId, name } = props;
  const { zoom, frame, resize, command, zoomed, begin, pan, end } = usePresentation(props);
  const preview = useCameraPreview(props.corner, !!props.preview && !zoomed);
  const [size, measure] = React.useState({ width: 0, height: 0 });
  const face = previewSize(size, true);
  const left = !preview.rect || preview.rect.x + preview.rect.width / 2 >= size.width / 2;
  if (!CallVideo) return null;
  function button(key: string, label: string, enabled: boolean, symbol?: string) {
    return <GlassButton dark radius={16} label={label}
      accessibilityHint={key === '+' ? 'Plus to zoom in. Use arrow keys to pan.' : key === '-' ? 'Minus to zoom out.' : 'Press zero to fit.'}
      disabled={!enabled} onPress={() => command(key)}
      style={{ minWidth: 36, height: 32, paddingHorizontal: 10 }}>
      {symbol ? <Glyph name={symbol} size={14} color="white"/> : <Text style={{ fontSize: 13, color: 'white' }}>Fit</Text>}
    </GlassButton>;
  }
  return <>
    <View style={[s.fill, { overflow: 'hidden', backgroundColor: 'black', cursor: zoomed ? 'grab' : 'default' }]}
      onLayout={({ nativeEvent: { layout } }) => {
        const size = { width: layout.width, height: layout.height };
        resize(size);
        measure(size);
        preview.resize(size);
      }}
      onStartShouldSetResponder={() => zoomed}
      onResponderGrant={({ nativeEvent: e }) => begin(e.pageX, e.pageY)}
      onResponderMove={({ nativeEvent: e }) => pan(e.pageX, e.pageY)}
      onResponderRelease={end} onResponderTerminate={end}>
      <CallVideo callId={callId} local={false} contentFit="contain"
        accessibilityLabel={name + ' shared screen'} accessibilityHint="Use plus and minus to zoom, arrow keys to pan, and zero to fit."
        style={frame ? { position: 'absolute', ...frame } : s.fill}/>
      {props.camera && !zoomed && size.width >= face.width * 2 + 36 && size.height >= face.height + 24 &&
        <View pointerEvents="none" style={{ position: 'absolute', ...face, bottom: 12, left: left ? 12 : undefined,
          right: left ? undefined : 12, borderRadius: 12, overflow: 'hidden', backgroundColor: 'black' }}>
          <CallVideo callId={callId} local={false} cameraOnly contentFit="cover"
            style={s.fill} accessibilityLabel={name + ' camera'}/>
        </View>}
      <SelfPreview callId={callId} preview={preview}/>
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
