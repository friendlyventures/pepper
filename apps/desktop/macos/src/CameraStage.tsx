import React from 'react';
import { View } from 'react-native';
import { previewKeys, useCameraPreview, type PreviewCorner } from '../../shared/useCameraPreview';
import { CallVideo } from './CallVideo';
import { s } from './ui';

export function CameraStage({ callId, name, remote, local, corner }: {
  callId: string; name: string; remote: boolean; local: boolean; corner: PreviewCorner;
}) {
  const preview = useCameraPreview(corner, remote && local);
  const rect = preview.rect;
  if (!CallVideo) return null;
  return <View style={[s.fill, { backgroundColor: 'black', overflow: 'hidden' }]}
    onLayout={({ nativeEvent: { layout } }) => preview.resize(layout)}>
    <CallVideo key={remote ? 'remote' : 'local'} callId={callId} local={!remote} contentFit="cover"
      style={s.fill} accessibilityLabel={remote ? name + ' camera' : 'Your camera'}/>
    {rect && <View accessible focusable enableFocusRing mouseDownCanMoveWindow={false} accessibilityRole="button"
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
    </View>}
  </View>;
}
