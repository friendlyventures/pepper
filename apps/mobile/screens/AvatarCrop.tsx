import { useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';

import { avatarCrop } from '../avatarPhoto';
import { NodeRouteMarker, Screen, ScreenProvider } from './Screen';
import { type CropRequest, pickAvatar } from './pickAvatar';
import { useTheme } from './theme';
import { noScrollIndicators } from './ui';

export function useAvatarPicker() {
  const [request, setRequest] = useState<CropRequest>();
  function finish(crop?: ReturnType<typeof avatarCrop>) {
    setRequest(undefined);
    request?.finish(crop);
  }
  return {
    pick: () => pickAvatar(setRequest),
    editor: request && <FullWindowOverlay unstable_accessibilityContainerViewIsModal>
      <ScreenProvider>
        <Screen>
          <Editor request={request} finish={finish} />
        </Screen>
        <NodeRouteMarker />
      </ScreenProvider>
    </FullWindowOverlay>,
  };
}

type Props = { request: CropRequest; finish: CropRequest['finish'] };

function Editor({ request, finish }: Props) {
  const { base, color } = useTheme();
  const selectedRef = useRef(avatarCrop(request));
  const [side, setSide] = useState(0);
  return <View style={{ flex: 1, padding: 16, gap: 16 }} onAccessibilityEscape={() => finish()}>
    <Text accessibilityRole="header" style={[base.title, { textAlign: 'center' }]}>Move and zoom</Text>
    <View style={[base.center, { flex: 1 }]} onLayout={({ nativeEvent: { layout } }) => {
      const next = Math.floor(Math.min(layout.width, layout.height, 540));
      if (side !== next) {
        selectedRef.current = avatarCrop(request);
        setSide(next);
      }
    }}>
      {side > 0 && <Viewport key={side} side={side} request={request} selectedRef={selectedRef} />}
    </View>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
      <Pressable accessibilityRole="button" onPress={() => finish()} style={base.center}>
        <Text style={[base.title, { color: color.primary, padding: 12 }]}>Cancel</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={!side} onPress={() => finish(selectedRef.current)}
        style={({ pressed }) => [{ backgroundColor: color.primary, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 12 },
          pressed && base.pressed]}>
        <Text style={[base.title, { color: color.onPrimary }]}>Choose</Text>
      </Pressable>
    </View>
  </View>;
}

function Viewport({ side, request, selectedRef }: { side: number; request: CropRequest; selectedRef: { current: ReturnType<typeof avatarCrop> } }) {
  const scale = side / Math.min(request.width, request.height);
  const width = request.width * scale, height = request.height * scale;
  return <View style={{ width: side, height: side, borderRadius: side / 2, overflow: 'hidden' }}>
    <ScrollView {...noScrollIndicators} bounces={false} bouncesZoom={false}
      contentContainerStyle={{ width, height }}
      contentInsetAdjustmentBehavior="never" maximumZoomScale={6} scrollEventThrottle={16}
      contentOffset={{ x: (width - side) / 2, y: (height - side) / 2 }}
      onScroll={({ nativeEvent: { contentOffset, zoomScale } }) => {
        selectedRef.current = avatarCrop(request, zoomScale, contentOffset.x / side, contentOffset.y / side);
      }}>
      <Image source={{ uri: request.uri }} style={{ width, height }} />
    </ScrollView>
  </View>;
}
