import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { previewKeys, useCameraPreview, type PreviewCorner } from '../../shared/useCameraPreview';
import { CallVideo } from './CallVideo';
import { focusMacControl, s } from './ui';

export function CameraStage({ callId, name, remote, local, corner, top, fill, toggle, hidden }: {
  callId: string; name: string; remote: boolean; local: boolean; corner: PreviewCorner;
  top: number; fill: boolean; toggle?: () => void; hidden: boolean;
}) {
  const preview = useCameraPreview(corner, remote && local);
  const canvas = React.useRef<View>(null);
  // A previous toolbar action must not keep keyboard focus while hidden.
  React.useLayoutEffect(() => { if (hidden) focusMacControl(canvas.current); }, [hidden]);
  if (!CallVideo) return null;
  const label = hidden ? 'Show call controls' : 'Hide call controls';
  return <View style={StyleSheet.absoluteFill}>
    <CallVideo key={remote ? 'remote' : 'local'} callId={callId} local={!remote} contentFit={fill ? 'cover' : 'contain'}
      style={s.fill} accessibilityLabel={remote ? name + ' camera' : 'Your camera'}/>
    {toggle && <Pressable ref={canvas} accessibilityLabel={label} accessibilityRole="button" focusable enableFocusRing
      mouseDownCanMoveWindow={false} style={StyleSheet.absoluteFill} onPress={toggle} onBlur={hidden ? toggle : undefined}/>}
    <View style={[StyleSheet.absoluteFill, { top: top + 52, bottom: 64 }]} pointerEvents="box-none"
      onLayout={({ nativeEvent: { layout } }) => preview.resize(layout)}>
      <SelfPreview callId={callId} preview={preview}/>
    </View>
  </View>;
}

export function SelfPreview({ callId, preview }: { callId: string; preview: ReturnType<typeof useCameraPreview> }) {
  const { rect } = preview;
  if (!CallVideo || !rect) return null;
  return <View accessible focusable enableFocusRing mouseDownCanMoveWindow={false} accessibilityRole="button"
    accessibilityLabel={preview.label} accessibilityHint="Drag or use arrow keys to move to a corner."
    onAccessibilityTap={preview.cycle}
    keyDownEvents={[...previewKeys, 'Enter', ' '].map(key => ({ key }))}
    onKeyDown={event => {
      const e = event.nativeEvent;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === 'Enter' || e.key === ' ') preview.cycle();
      else if (!preview.key(e.key)) return;
      event.stopPropagation();
    }}
    onStartShouldSetResponder={() => true}
    onResponderGrant={({ nativeEvent: e }) => preview.begin(e.pageX, e.pageY)}
    onResponderMove={({ nativeEvent: e }) => preview.pan(e.pageX, e.pageY)}
    onResponderRelease={preview.end} onResponderTerminate={preview.cancel}
    style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height,
      cursor: preview.dragging ? 'grabbing' : 'grab', borderRadius: 12, overflow: 'hidden',
      borderColor: '#ffffff66', borderWidth: 1, backgroundColor: '#1b191f' }}>
    <CallVideo style={s.fill} local callId={callId} contentFit="cover"/>
  </View>;
}
