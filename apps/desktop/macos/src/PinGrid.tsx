import React, { useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, type GestureResponderEvent, View } from 'react-native';
import type { ChatsProps, Person } from '../../../mobile/model';
import { pinReorderTarget } from '../../../mobile/pins';
import { pinNeighborSlot, pinReturn, pinReturnMs } from '../../shared/pinOrder';

export type PinMove = { index: number; count: number; columns: number; move: (index: number) => void };
type Point = { x: number; y: number };
type Grid = { columns: number; stride: number; height: number; count: number };
type Drag = { peer: string; index: number };

// The final partial row is centered independently. Measure from its first
// cell rather than from the first column of the full rows above it.
function point(grid: Grid, index: number): Point {
  const { columns, stride, height, count } = grid;
  const row = Math.floor(index / columns);
  if (columns === 1) return { x: 0, y: row * height };
  const cells = Math.min(columns, count - row * columns);
  return { x: (index % columns - cells / 2) * stride, y: row * height };
}

function slot(grid: Grid, center: Point) {
  const { columns, stride, height, count } = grid;
  const start = Math.floor(center.y / height) * columns;
  if (start < 0 || start >= count || Math.abs(center.x) > columns * stride / 2 + 12) return -1;
  const cells = Math.min(columns, count - start);
  return start + Math.min(cells - 1, Math.max(0, Math.floor(center.x / stride + cells / 2)));
}

// Keep all the pins in one list cell so they can cross rows without
// remounting the pressed view, breaking focus or losing the responder.
export function PinGrid({ people, columns, stride, height, reduced, movePin, cancel, children }: {
  people: Person[]; columns: number; stride: number; height: number; reduced: boolean;
  movePin: ChatsProps['movePin']; cancel: React.RefObject<(() => void) | null>;
  children: (person: Person, reorder?: PinMove) => React.ReactNode;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const ids = people.map(person => person.id);
  const count = ids.length;
  const grid = { columns, stride, height, count };
  const order = JSON.stringify(ids);
  const source = drag ? ids.indexOf(drag.peer) : -1;
  return <View style={{ height: height * Math.ceil(count / columns) }}>
    {people.map((person, index) => {
      const reorder = movePin && count > 1 ? { index, count, columns, move(to: number) {
        if (to >= 0 && to < count && to !== index) movePin(person.id, pinReorderTarget(ids, person.id, to));
      } } : undefined;
      const target = pinNeighborSlot(index, source, drag?.index ?? -1);
      return <PinSlot key={person.id} peer={person.id} grid={grid} order={order} target={target}
        reorder={reorder} dragging={index === source} setDrag={setDrag} reduced={reduced} cancel={cancel}>
        {children(person, reorder)}
      </PinSlot>;
    })}
  </View>;
}

function PinSlot({ peer, grid, order, target, reorder, dragging, setDrag, reduced, cancel, children }: {
  peer: string; grid: Grid; order: string; target: number; reorder?: PinMove; dragging: boolean;
  setDrag: (drag: Drag | null) => void; reduced: boolean; cancel: React.RefObject<(() => void) | null>;
  children: React.ReactNode;
}) {
  const { x, y } = point(grid, target);
  const [position] = useState(() => new Animated.ValueXY({ x, y }));
  const [scale] = useState(() => new Animated.Value(1));
  const [raised, setRaised] = useState(false);
  const start = useRef<Point | null>(null);
  const destination = useRef(-1);
  const bounds = [grid.height, grid.columns, grid.stride, grid.count].join(':');
  const previous = useRef<string | null>(null);
  useLayoutEffect(() => {
    const resized = bounds !== previous.current;
    previous.current = bounds;
    if (dragging) {
      setRaised(true);
      scale.setValue(reduced ? 1 : 1.05);
      return;
    }
    if (reduced || resized) {
      setRaised(false);
      scale.setValue(1);
      position.setValue({ x, y });
      return;
    }
    // Keep the actual pressed view above its neighbors until it has landed.
    const timing = { useNativeDriver: false, isInteraction: false };
    const landing = { ...timing, duration: pinReturnMs, easing: pinReturn };
    const animation = raised ? Animated.parallel([
      Animated.timing(position, { ...landing, toValue: { x, y } }),
      Animated.timing(scale, { ...landing, toValue: 1 }),
    ]) : Animated.timing(position, { ...timing, toValue: { x, y }, duration: 175,
      easing: Easing.out(Easing.cubic) });
    animation.start(({ finished }) => { if (finished && raised) setRaised(false); });
    return () => animation.stop();
  }, [position, scale, x, y, reduced, dragging, bounds]);

  function stop() {
    start.current = null;
    cancel.current = null;
    setDrag(null);
  }
  const enabled = !!reorder;
  useLayoutEffect(() => {
    if (dragging) cancel.current = stop;
    return () => {
      if (cancel.current === stop) stop();
    };
  }, [dragging, order, bounds, enabled, cancel]);

  function track({ nativeEvent }: GestureResponderEvent) {
    if (!start.current || !reorder) return;
    // Single-column pins follow the sidebar width natively. Their only
    // drag axis is vertical, so live resizing never needs a JS width update.
    const left = grid.columns === 1 ? 0 : x + nativeEvent.pageX - start.current.x;
    const top = y + nativeEvent.pageY - start.current.y;
    position.setValue({ x: left, y: top });
    const next = slot(grid, { x: grid.columns === 1 ? 0 : left + grid.stride / 2, y: top + grid.height / 2 });
    if (next !== destination.current) {
      destination.current = next;
      setDrag({ peer, index: next });
    }
  }
  // NSView hit testing and VoiceOver use layout frames. A layer-only
  // translation would leave every pin's click target at the same origin.
  return <Animated.View style={{ position: 'absolute', left: grid.columns === 1 ? 0 : '50%', marginLeft: position.x,
    top: position.y, width: grid.columns === 1 ? '100%' : grid.stride,
    zIndex: dragging ? 2 : raised ? 1 : 0, transform: [{ scale }] }}
    onStartShouldSetResponderCapture={({ nativeEvent }) => {
      start.current = enabled ? { x: nativeEvent.pageX, y: nativeEvent.pageY } : null;
      return false;
    }}
    onMoveShouldSetResponderCapture={({ nativeEvent }) => !!start.current &&
      Math.hypot(nativeEvent.pageX - start.current.x, nativeEvent.pageY - start.current.y) >= 5}
    onResponderGrant={event => {
      // Re-grabbing a returning pin starts from its visible position.
      position.stopAnimation(current => {
        if (!start.current) return;
        start.current.x += x - current.x;
        start.current.y += y - current.y;
      });
      destination.current = -2;
      track(event);
    }}
    onResponderMove={track}
    onResponderRelease={event => {
      if (!start.current) return;
      track(event);
      stop();
      reorder?.move(destination.current);
    }}
    onResponderTerminate={stop}>
    {children}
  </Animated.View>;
}
