import { type ComponentRef, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Platform, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import type { ChatsProps } from '../model';

type Node = ComponentRef<typeof View>;
type Bounds = ReturnType<Node['getBoundingClientRect']>;
type Drop = 'native' | {
  left: number; top: number; width: number; height: number; scale: number;
  landing: { x: number; y: number; scale: number };
};
type Change = { peer: string; pin: boolean; gridRows: number; before: Map<string, Bounds>; drop?: Drop };
type Motion = {
  peer: string;
  pin: boolean;
  gridShift: number;
  drop?: Drop;
  progress: Animated.Value;
  shifts: Map<string, { x: number; y: number }>;
  departure?: { left: number; top: number; width: number; height: number };
};

// Critically damped response (stiffness 400, damping 40, unit mass).
// One clock for the whole list, including both fades.
function settle(t: number) {
  const phase = t * 0.417 * 20;
  return t === 1 ? 1 : 1 - (1 + phase) * Math.exp(-phase);
}

export function usePinMotion(pinned: ChatsProps['pinned'], setPinned: ChatsProps['setPinned'], gridRows: number) {
  const reduced = useReducedMotion();
  const stage = useRef<Node>(null);
  const nodes = useRef(new Map<string, Node>());
  const pending = useRef<Change | null>(null);
  const [motion, setMotion] = useState<Motion>();
  // UIKit's drop animation can outlast the list animation, even when
  // reduced motion skips the list animation entirely.
  const [drops, setDrops] = useState<Map<string, string>>(() => new Map());
  const mountStage = useCallback((node: Node | null) => {
    stage.current = node;
    // Switching between the rail and the list can unmount the native
    // target before it delivers its completion event.
    if (!node) setDrops(current => current.size ? new Map() : current);
  }, []);
  function landed(dropID: string) {
    setDrops(current => {
      const next = new Map(current);
      next.delete(dropID);
      return next;
    });
  }

  // Measure by peer, not list index. A pin can change virtualized parents
  // when its neighbors wrap onto another line.
  function toggle(peer: string, pin: boolean, drop?: Drop, dropID?: string) {
    if (dropID) setDrops(current => new Map(current).set(dropID, peer));
    if (!reduced && nodes.current.has(peer)) {
      const before = new Map<string, Bounds>();
      for (const [id, node] of nodes.current) {
        const bounds = node.getBoundingClientRect();
        if (bounds.width) before.set(id, bounds);
      }
      pending.current = { peer, pin, gridRows, before, drop };
    }
    setPinned?.(peer, pin);
  }

  useLayoutEffect(() => {
    const change = pending.current;
    pending.current = null;
    if (!change || reduced || !!pinned?.includes(change.peer) !== change.pin) return;
    const { peer, pin, before } = change;
    const viewport = stage.current?.getBoundingClientRect();
    if (!viewport) return;
    const shifts: Motion['shifts'] = new Map();
    for (const [id, old] of before) {
      if (id === peer) continue;
      const next = nodes.current.get(id)?.getBoundingClientRect();
      if (!next?.width) continue;
      const x = old.left - next.left;
      const y = old.top - next.top;
      if (x || y) shifts.set(id, { x, y });
    }
    const source = before.get(peer);
    // Adding/removing a whole grid line also moves the changing chat's
    // regular row. A compact avatar rail has no grid.
    const tile = pin ? nodes.current.get(peer)?.getBoundingClientRect() : source;
    const gridShift = change.gridRows !== gridRows && tile && tile.width < viewport.width ? tile.height : 0;
    const departure = source && {
      left: source.left - viewport.left, top: source.top - viewport.top,
      width: source.width, height: source.height,
    };
    // Commit inverse transforms before paint. From here only
    // transforms and opacity change, without resizing the scroll content.
    setMotion({ peer, pin, gridShift, shifts, progress: new Animated.Value(0), departure, drop: change.drop });
  }, [gridRows, pinned, reduced]);

  useEffect(() => {
    if (!motion) return;
    const animation = Animated.timing(motion.progress, {
      // Android can reapply the last native transform after a cell moves
      // between rows. Keep its offsets in the same commit as the layout.
      duration: 417, toValue: 1, easing: settle, useNativeDriver: Platform.OS !== 'android',
    });
    // Fabric can still be mounting the reordered cells while a native
    // context menu closes. Bind the driver on the first frame of the new
    // layout so the inverse offsets never land on the old row positions.
    const frame = requestAnimationFrame(() => {
      animation.start(({ finished }) => { if (finished) setMotion(undefined); });
    });
    return () => {
      cancelAnimationFrame(frame);
      animation.stop();
    };
  }, [motion]);

  function avatar(id: string) {
    for (const peer of drops.values()) if (peer === id) return { opacity: 0 };
    if (motion?.drop && motion.drop !== 'native' && motion.peer === id) return { opacity: 0 };
  }

  function cell(id: string, fullRow = false) {
    const shift = motion?.shifts.get(id);
    const ref = (node: Node | null) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    };
    const hidden = fullRow && avatar(id);
    if (hidden) return { ref, style: hidden };
    if (motion?.departure && motion.peer === id) {
      if (motion.drop) return { ref, style: fullRow ? undefined : { opacity: motion.progress.interpolate({
        inputRange: [0, 0.7, 1], outputRange: [0, 0, 1],
      }) } };
      const translateY = motion.progress.interpolate({
        inputRange: [0, 1], outputRange: [motion.pin ? 0 : motion.gridShift, 0],
      });
      return { ref, style: { opacity: motion.progress, transform: [{ translateY }] } };
    }
    if (!motion || !shift) return { ref };
    const offset = (from: number) => motion.progress.interpolate({ inputRange: [0, 1], outputRange: [from, 0] });
    return { ref, style: { transform: [{ translateX: offset(shift.x) }, { translateY: offset(shift.y) }] } };
  }

  function departing(render: (id: string, wasTile: boolean) => ReactNode) {
    if (!motion?.departure) return null;
    const { departure, progress, peer, pin, drop } = motion;
    // UIKit carries the live preview to the row. Android continues the
    // lifted tile's movement from the release point on the list's clock.
    if (drop === 'native') return null;
    if (drop) {
      const to = (from: number, end: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, end] });
      const { left, top, width, height, landing } = drop;
      return <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', left, top, width, height,
          transform: [{ translateX: to(0, landing.x - left - width / 2) },
            { translateY: to(0, landing.y - top - height / 2) }, { scale: to(drop.scale, landing.scale) }] }}>
        {render(peer, true)}
      </Animated.View>;
    }
    const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
    const clip = (distance: number) => progress.interpolate({
      inputRange: [0, 1], outputRange: [0, pin ? distance : 0],
    });
    return (
      <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', ...departure, overflow: 'hidden', opacity,
          transform: [{ translateY: clip(motion.gridShift - departure.height) }] }}>
        <Animated.View style={{ transform: [{ translateY: clip(departure.height) }] }}>
          {render(peer, !pin)}
        </Animated.View>
      </Animated.View>
    );
  }

  return { stage, mountStage, nodes, cell, avatar, landed, departing, reduced, restoring: motion?.pin === false, toggle: setPinned && toggle };
}
