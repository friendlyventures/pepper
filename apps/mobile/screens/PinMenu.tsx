import { requireNativeModule } from 'expo';
import { Link } from 'expo-router';
import { type ComponentPropsWithRef, type ComponentRef, useImperativeHandle, useRef } from 'react';
import { findNodeHandle, Platform, Pressable } from 'react-native';

import type { ChatMuteMenu } from '../chatMuteMenu';
import type { ChatsProps, Person } from '../model';
import { pinReorderTarget } from '../pins';
import { chooseChatMute } from './chooseChatMute';
import { DragPin, type PinDrag, PinInteraction } from './PinDrag';

type Button = ComponentPropsWithRef<typeof Pressable>;
type Props = Button & {
  mute?: ChatMuteMenu;
  person: Person; pinned: boolean; setPinned: ChatsProps['setPinned']; drag?: PinDrag; liftHeight?: number; viewProfile?: () => void;
};

// Keep the Pressable style callback out of Link.Trigger's style merging.
function Trigger({ button, onPress }: { button: Button; onPress?: Button['onPress'] }) {
  return <Pressable {...button} onPress={event => {
    // The chat list owns navigation, including replacing the detail pane.
    event.preventDefault();
    button.onPress?.(event);
    onPress?.(event);
  }} />;
}

export function PinMenu({ person, pinned, setPinned, drag, liftHeight = 0, viewProfile, mute, ...button }: Props) {
  const held = useRef(false);
  if (!setPinned || person.deleted) return <Pressable {...button} />;
  const label = pinned ? 'Unpin' : 'Pin';
  const toggle = () => setPinned(person.id, !pinned);
  const profile = person.group ? 'View group' : 'View profile';
  const index = drag?.ids.indexOf(person.id) ?? -1;
  const moves = drag?.move ? [
    { name: 'earlier', label: 'Move earlier', slot: index - 1 },
    { name: 'later', label: 'Move later', slot: index + 1 },
  ].filter(m => m.slot >= 0 && m.slot < drag.ids.length) : [];
  const accessible: Button = {
    ...button,
    accessibilityActions: [{ name: 'togglePin', label: label + ' chat' },
      ...(mute?.choices.map(({ label }) => ({ name: label, label })) ?? []),
      ...(viewProfile ? [{ name: 'profile', label: profile }] : []),
      ...moves.map(({ name, label }) => ({ name, label }))],
    onAccessibilityAction: event => {
      if (event.nativeEvent.actionName === 'togglePin') toggle();
      if (event.nativeEvent.actionName === 'profile') viewProfile?.();
      mute?.choices.find(choice => choice.label === event.nativeEvent.actionName)?.run();
      const move = moves.find(m => m.name === event.nativeEvent.actionName);
      if (move && drag) drag.move?.(person.id, pinReorderTarget(drag.ids, person.id, move.slot));
    },
  };
  if (drag) {
    if (!PinInteraction) return <DragPin peer={person.id} drag={drag}><Pressable {...accessible} /></DragPin>;
    // Keep native drop targets stationary while the tiles inside slide.
    return <PinInteraction group={!!person.group} slot={index} liftHeight={liftHeight}
      muteChoices={mute?.choices.map(choice => choice.label) ?? []}
      onPinDrag={({ nativeEvent }) => {
        if (nativeEvent.action === 'begin') held.current = true;
        drag.nativeDrag(person.id, nativeEvent);
      }}
      onPinAction={({ nativeEvent }) => {
        if (nativeEvent.action === 'hold') held.current = true;
        if (nativeEvent.action === 'profile') viewProfile?.();
        if (nativeEvent.action === 'unpin') toggle();
        if (nativeEvent.action === 'mute') mute?.choices.find(choice => choice.label === nativeEvent.label)?.run();
      }}>
      <DragPin peer={person.id} drag={drag}>
        <Pressable {...accessible} onPressIn={() => { held.current = false; }}
          onPress={event => { if (!held.current) button.onPress?.(event); }} />
      </DragPin>
    </PinInteraction>;
  }
  if (Platform.OS === 'android') return <HoldTrigger button={accessible} pinned={pinned} toggle={toggle} mute={mute} />;
  return (
    <Link asChild href={{ pathname: '/conversation', params: { peer: person.id } }}>
      <Link.Trigger><Trigger button={accessible} /></Link.Trigger>
      <Link.Menu>
        <Link.MenuAction icon={pinned ? 'pin.slash' : 'pin'} onPress={toggle}>{label}</Link.MenuAction>
        {mute && (mute.muted
          ? <Link.MenuAction icon="bell" onPress={mute.choices[0].run}>Unmute</Link.MenuAction>
          : <Link.Menu title="Mute" icon="bell.slash">
            {mute.choices.map(choice => <Link.MenuAction key={choice.label} onPress={choice.run}>{choice.label}</Link.MenuAction>)}
          </Link.Menu>)}
      </Link.Menu>
    </Link>
  );
}

function HoldTrigger({ button, pinned, toggle, mute }: {
  button: Button; pinned: boolean; toggle: () => void; mute?: ChatMuteMenu;
}) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  useImperativeHandle(button.ref, () => ref.current!);
  async function show() {
    const tag = findNodeHandle(ref.current);
    if (tag == null) return;
    const actions = requireNativeModule<{
      showChatMenu(tag: number, pinned: boolean, muted: boolean | null): Promise<'pin' | 'mute' | null>;
    }>('PepperActions');
    const action = await actions.showChatMenu(tag, pinned, mute?.muted ?? null);
    if (!ref.current) return;
    if (action === 'pin') toggle();
    if (action === 'mute' && mute) {
      if (mute.muted) mute.choices[0].run();
      else chooseChatMute(mute);
    }
  }
  return <Pressable {...button} ref={ref} onLongPress={show} />;
}
