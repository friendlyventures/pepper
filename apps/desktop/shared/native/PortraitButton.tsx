import React, { createContext, useContext, useRef } from 'react';
import { Pressable, type View } from 'react-native';
import type { groupRun } from '../../../mobile/groups';
import { portraitMotion } from '../../../mobile/portraitMotion';
import { avatarSize } from '../transcript';

export const continuationGap = 3;

export const PortraitStage = createContext<React.RefObject<View | null> | null>(null);

// The native scroll anchors move the image without changing its layout
// frame. Hit-test the dock or the final resting position only on release.
// Across a cell boundary either half of the circle belongs to the same author.
export function PortraitButton({ run, open, inset, reduced }: {
  run: NonNullable<ReturnType<typeof groupRun>>;
  open?: (id: string) => void;
  inset: number;
  reduced: boolean;
}) {
  const stage = useContext(PortraitStage);
  const region = useRef<View>(null);
  if (!open || !run.canOpenProfile) return null;
  return <Pressable ref={region} accessible={run.last} focusable={run.last}
    accessibilityRole="button" accessibilityLabel={'Open profile for ' + run.author.name}
    style={{ position: 'absolute', zIndex: 1, width: avatarSize, left: 0, top: 0, bottom: run.last ? 0 : -continuationGap }}
    onPress={({ nativeEvent }) => {
      if (nativeEvent?.pageY || nativeEvent?.locationY) {
        const bounds = region.current?.getBoundingClientRect?.();
        const viewport = stage?.current?.getBoundingClientRect?.();
        if (!bounds || !viewport) return;
        const dock = viewport.bottom - inset - 8;
        const bottom = run.last ? Math.min(bounds.bottom, dock) : dock;
        const pose = run.first ? portraitMotion(bottom - bounds.top, avatarSize, reduced) : undefined;
        const y = bounds.top + nativeEvent.locationY;
        if (pose?.opacity === 0 || y < bottom - avatarSize * (pose?.scale ?? 1) || y > bottom) return;
      }
      open(run.author.id);
    }} />;
}
