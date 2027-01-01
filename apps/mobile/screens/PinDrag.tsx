import { requireNativeView } from 'expo';
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Dimensions, I18nManager, type NativeSyntheticEvent, Platform, type ViewProps } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { ChatsProps, Person } from '../model';
import { pinDropZone, pinMoved, pinTarget, unpinLanding, type PinSlot } from '../pinGesture';
import { pinReorderTarget } from '../pins';
import { pinHaptic } from './haptics';
import type { usePinMotion } from './PinMotion';

type Frame = { top: number; left: number; width: number; height: number };
type Pickup = {
  peer: string; rail: boolean; pinsAsRows: boolean; order: string[]; slots: PinSlot[]; from: number; canMove: boolean;
  frame: Frame; anchor: Frame; band: Frame; stage: Frame;
  landing: ReturnType<typeof unpinLanding>;
};

const pickupDelay = 300;
const menuDelay = 520;
type NativeDrag = { action: 'begin' | 'target' | 'end' | 'unpin'; slot: number; dropID?: string };
export const PinListDrop = Platform.OS === 'ios' ? requireNativeView<ViewProps & {
  landing?: Pickup['landing'];
  onPinDropFinished: (event: NativeSyntheticEvent<{ dropID: string }>) => void;
}>('PepperActions', 'PinListDropView') : null;
export const PinInteraction = Platform.OS === 'ios' ? requireNativeView<ViewProps & {
  group: boolean; slot: number; liftHeight: number; onPinDrag: (event: NativeSyntheticEvent<NativeDrag>) => void;
  muteChoices: string[];
  onPinAction: (event: NativeSyntheticEvent<{ action: 'hold' | 'profile' | 'unpin' | 'mute'; label?: string }>) => void;
}>('PepperActions', 'PinInteractionView') : null;

type Layout = {
  columns: number; diameter: number; narrow: boolean; pinsAsRows: boolean;
  neighbors: (peer: string) => { previous?: string; next?: string };
};

export function usePinDrag(people: Person[], move: ChatsProps['movePin'], motion: ReturnType<typeof usePinMotion>, layout: Layout) {
  const current = useRef<Pickup | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pickup, setPickup] = useState<Pickup | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const offset = useSharedValue({ x: 0, y: 0 });
  const scale = useSharedValue(1);
  const over = useSharedValue(-1);
  const targets = useSharedValue<{ slots: PinSlot[]; from: number; listTop: number } | null>(null);
  const { stage, nodes, reduced } = motion;
  const ids = people.map(p => p.id);
  const canMove = !!move && ids.length > 1;

  const hideMenu = useCallback(() => {
    clearTimeout(timer.current);
    setMenuOpen(false);
  }, []);
  const clear = useCallback(() => {
    current.current = null;
    hideMenu();
    setPickup(null);
  }, [hideMenu]);

  // A second device may have changed the pins before we drop.
  if (pickup && (pickup.pinsAsRows !== layout.pinsAsRows || pickup.canMove !== canMove ||
      ids.length !== pickup.order.length || ids.some((id, i) => id !== pickup.order[i]))) {
    setPickup(null);
    setMenuOpen(false);
  }
  useLayoutEffect(() => {
    if (!pickup) return;
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') clear(); });
    const resize = Dimensions.addEventListener('change', clear);
    return () => {
      sub.remove();
      resize.remove();
      if (current.current === pickup) {
        current.current = null;
        clearTimeout(timer.current);
      }
    };
  }, [pickup, clear]);

  if (!people.length) return;
  function start(peer: string, rail = false) {
    const bounds = stage.current?.getBoundingClientRect();
    const frame = nodes.current.get(peer)?.getBoundingClientRect();
    if (!bounds || !frame?.width || AppState.currentState !== 'active') return;
    const slots: PinSlot[] = [];
    let top = frame.top;
    let bottom = frame.bottom;
    let left = frame.left;
    let right = frame.right;
    ids.forEach((id, index) => {
      const rect = nodes.current.get(id)?.getBoundingClientRect();
      if (!rect?.width) return;
      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
      left = Math.min(left, rect.left);
      right = Math.max(right, rect.right);
      slots.push({ index,
        x: rect.left - frame.left + (rect.width - frame.width) / 2,
        y: rect.top - frame.top + (rect.height - frame.height) / 2 });
    });
    const { previous, next } = layout.neighbors(peer);
    const row = (id?: string) => id ? nodes.current.get(id)?.getBoundingClientRect() : undefined;
    const { narrow, columns, diameter } = layout;
    const landing = unpinLanding({ stage: bounds, gridBottom: bottom, tile: frame, count: ids.length,
      columns, diameter, narrow, rtl: I18nManager.isRTL, next: row(next), previous: row(previous), first: !previous });
    const session = { peer, rail, pinsAsRows: layout.pinsAsRows, order: ids, slots, from: ids.indexOf(peer), canMove, stage: bounds, landing,
      band: { top, left, width: right - left, height: bottom - top },
      anchor: { top: frame.top, left: frame.left, width: frame.width, height: frame.height },
      frame: { top: frame.top - bounds.top, left: frame.left - bounds.left, width: frame.width, height: frame.height } };
    hideMenu();
    current.current = session;
    over.set(session.from);
    setPickup(session);
    // UIKit provides the lift preview, haptic and menu on iOS.
    if (PinInteraction) return;
    targets.set({ slots, from: session.from, listTop: bounds.top + landing.edge });
    if (!reduced) scale.set(withSpring(!rail && layout.pinsAsRows ? 1.025 : 1.12, { stiffness: 440, damping: 31, mass: 0.85 }));
    pinHaptic('lift');
    timer.current = setTimeout(() => {
      if (current.current === session) setMenuOpen(true);
    }, menuDelay - pickupDelay);
  }

  function nativeDrag(peer: string, { action, slot, dropID }: NativeDrag) {
    if (action === 'begin') return start(peer);
    const session = current.current;
    if (!session || session.peer !== peer) return;
    if (action === 'unpin') {
      clear();
      motion.toggle?.(peer, false, 'native', dropID);
    } else if (action === 'target') {
      over.set(slot);
      pinHaptic('slot');
    } else {
      clear();
      if (session.canMove && slot >= 0 && slot < session.order.length && slot !== session.from) {
        move?.(peer, pinReorderTarget(session.order, peer, slot));
      }
    }
  }

  function finish(peer: string, dx: number, dy: number, canceled: boolean, dragged: boolean, target: number,
    releaseX: number, releaseY: number) {
    const session = current.current;
    if (!session || session.peer !== peer) return;
    clearTimeout(timer.current);
    if (!canceled && !dragged) {
      setMenuOpen(true);
      return;
    }
    setMenuOpen(false);
    const zone = canceled ? 'cancel' : pinDropZone(releaseX, releaseY, session.landing.edge, session.stage);
    if (zone === 'list') {
      const { frame, landing } = session;
      clear();
      motion.toggle?.(peer, false, { ...frame, left: frame.left + dx, top: frame.top + dy, scale: scale.get(), landing });
      return;
    }
    const index = zone === 'cancel' || !session.canMove ? session.from
      : pinTarget(session.slots, dx, dy, target < 0 ? session.from : target);
    const slot = session.slots.find(s => s.index === index);
    if (!slot) { clear(); return; }
    over.set(index);
    const complete = () => {
      if (current.current !== session) return;
      clear();
      if (index !== session.from) move?.(peer, pinReorderTarget(session.order, peer, index));
    };
    if (reduced) complete();
    else {
      // A quick lift can still be at scale 1. End the pickup when both
      // coordinates land, even if the scale animation finishes immediately.
      scale.set(withTiming(1, { duration: 155 }));
      offset.set(withTiming({ x: slot.x, y: slot.y }, { duration: 155 }, done => {
        if (done) scheduleOnRN(complete);
      }));
    }
  }

  function overlay(render: (person: Person, rail: boolean) => ReactNode) {
    if (PinInteraction) return null;
    const person = pickup && people.find(p => p.id === pickup.peer);
    return pickup && person && <Lifted frame={pickup.anchor} offset={offset} scale={scale}>{render(person, pickup.rail)}</Lifted>;
  }

  return { ids, move, start, finish, nativeDrag, overlay, pickup, offset, scale, over, targets, reduced, menuOpen, dismissMenu: clear, hideMenu };
}

export type PinDrag = NonNullable<ReturnType<typeof usePinDrag>>;

function Lifted({ frame, offset, scale, children }: Pick<PinDrag, 'offset' | 'scale'> &
  { frame: Pickup['frame']; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value.x }, { translateY: offset.value.y }, { scale: scale.value }],
  }));
  return <Animated.View style={[{ position: 'absolute', ...frame }, style]} pointerEvents="none"
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{children}</Animated.View>;
}

function PanPin({ peer, drag, children }: {
  peer: string; drag: PinDrag; children: ReactNode;
}) {
  const { offset, scale, targets, over, start, finish, hideMenu } = drag;
  const moved = useSharedValue(false);
  const lastTick = useSharedValue(0);
  const origin = useSharedValue({ x: 0, y: 0 });
  const pan = usePanGesture({
    activateAfterLongPress: pickupDelay, maxPointers: 1, shouldCancelWhenOutside: false,
    cancelsTouchesInView: true, cancelsJSResponder: true,
    onBegin: event => {
      'worklet';
      origin.set({ x: event.absoluteX, y: event.absoluteY });
    },
    onActivate: () => {
      'worklet';
      offset.set({ x: 0, y: 0 });
      scale.set(1);
      over.set(-1);
      targets.set(null);
      moved.value = false;
      lastTick.value = Date.now();
      scheduleOnRN(start, peer);
    },
    onUpdate: event => {
      'worklet';
      // Android resets translation after activation. Include the initial movement.
      const dx = event.absoluteX - origin.value.x;
      const dy = event.absoluteY - origin.value.y;
      if (!moved.value) {
        if (!pinMoved(false, dx, dy)) return;
        moved.value = true;
        scheduleOnRN(hideMenu);
      }
      if (!targets.value) return;
      offset.set({ x: dx, y: dy });
      const { slots, from, listTop } = targets.value;
      const index = event.absoluteY >= listTop ? from : pinTarget(slots, dx, dy, over.value);
      if (index === over.value) return;
      over.set(index);
      const now = Date.now();
      if (now - lastTick.value >= 75) {
        lastTick.value = now;
        scheduleOnRN(pinHaptic, 'slot');
      }
    },
    onDeactivate: event => {
      'worklet';
      const dx = event.absoluteX - origin.value.x;
      const dy = event.absoluteY - origin.value.y;
      scheduleOnRN(finish, peer, dx, dy, event.canceled, pinMoved(moved.value, dx, dy), over.value,
        event.absoluteX, event.absoluteY);
    },
  });
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

export function DragPin({ peer, drag, children }: {
  peer: string; drag: PinDrag; children: ReactNode;
}) {
  const { pickup, over, reduced } = drag;
  const index = drag.ids.indexOf(peer);
  const from = pickup?.from ?? -1;
  const home = pickup?.slots.find(s => s.index === index);
  const neighbor = pickup?.slots.find(s => s.index === index + Math.sign(from - index));
  const style = useAnimatedStyle(() => {
    if (!home || !neighbor || from === index) return { transform: [{ translateX: 0 }, { translateY: 0 }] };
    const shift = (index > from && index <= over.value) || (index < from && index >= over.value);
    const dx = shift ? neighbor.x - home.x : 0;
    const dy = shift ? neighbor.y - home.y : 0;
    return {
      transform: [
        { translateX: reduced ? dx : withTiming(dx, { duration: 145 }) },
        { translateY: reduced ? dy : withTiming(dy, { duration: 145 }) },
      ],
    };
  });
  // The lift lives above the clipped list. Hide its source in the same
  // React commit that presents it, independent of the neighbor animations.
  const tile = <Animated.View collapsable={false} style={[style, pickup?.peer === peer && { opacity: 0 }]}>
    {children}
  </Animated.View>;
  if (PinInteraction) return tile;
  return <PanPin peer={peer} drag={drag}>{tile}</PanPin>;
}
