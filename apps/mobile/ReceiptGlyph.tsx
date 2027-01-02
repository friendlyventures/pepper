import React from 'react';
import { PixelRatio, Platform, View, type ViewStyle } from 'react-native';
import { receiptChecks } from './receiptChecks';

const { width, height, stroke } = receiptChecks;
// A fractional thickness makes diagonal strokes jagged on 1× Macs.
const thickness = Platform.OS === 'macos' && PixelRatio.get() === 1 ? Math.round(stroke) : stroke;

// Offset from the center rather than a leading edge. The row can switch
// direction in RTL, but the tick itself should never be mirrored.
function segment([x1, y1, x2, y2]: readonly number[]): ViewStyle {
  return {
    position: 'absolute', height: thickness, borderRadius: thickness / 2,
    width: Math.hypot(x2 - x1, y2 - y1) + stroke,
    transform: [
      { translateX: (x1 + x2 - width) / 2 },
      { translateY: (y1 + y2 - height) / 2 },
      { rotate: Math.atan2(y2 - y1, x2 - x1) + 'rad' },
    ],
  };
}

const single = receiptChecks.single.map(segment);
const double = receiptChecks.double.map(segment);

export function ReceiptGlyph({ doubleCheck, color }: { doubleCheck: boolean; color: string }) {
  return <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
    {(doubleCheck ? double : single).map((style, i) =>
      <View key={i} style={[style, { backgroundColor: color }]} />)}
  </View>;
}
