import { requireNativeModule, requireNativeView } from 'expo';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { type ComponentRef, useLayoutEffect, useRef } from 'react';
import { findNodeHandle, Platform, Pressable, type NativeSyntheticEvent, type PressableProps, type ViewProps } from 'react-native';

import { useChat } from '../chatContext';
import { hasChatMessage } from '../mediaGallery';
import { mediaReturn } from '../mediaReturn';
import type { Message } from '../model';
import { showAlert } from '../showAlert';
import { useSearchJump } from './ChatSearch';

// Reuse the search/reply jump, including archive paging and album selection.
// Keep message IDs out of navigation state and preserve a mounted chat's draft.
export function useShowInChat() {
  const jump = useSearchJump();
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const chat = useChat();
  // Android resolves the popup asynchronously, possibly after a deletion.
  const latest = useRef(chat);
  useLayoutEffect(() => { latest.current = chat; }, [chat]);
  return (peer: string, message: Message, close?: () => void) => {
    if (!hasChatMessage(latest.current, peer, message)) {
      showAlert('Message unavailable', 'This message is no longer in the chat.');
      return;
    }
    close?.();
    const { dismiss, mounted } = mediaReturn(navigation.getRootState(), peer);
    const ticket = jump.request(peer, message, !mounted);
    if (dismiss) router.dismiss(dismiss);
    if (!mounted) router.push({ pathname: '/conversation', params: { peer, ticket } });
  };
}

export type PhotoMenuProps = {
  canOpen: boolean;
  saved: boolean;
  showInChat: boolean;
  photoActions: boolean;
  onPhotoMenu: (event: NativeSyntheticEvent<{ action: 'copy' | 'save' | 'showInChat' | 'open' | 'dismiss' }>) => void;
};
export const PhotoMenu = requireNativeView<ViewProps & PhotoMenuProps & { menuButton: boolean }>('PepperActions', 'PhotoMenuView');

export function MediaButton({ onShowInChat, tile, ...button }: PressableProps & { onShowInChat?: () => void; tile?: boolean }) {
  const ref = useRef<ComponentRef<typeof Pressable>>(null);
  const held = useRef(false);
  if (!onShowInChat) return <Pressable {...button} />;
  const accessible: PressableProps = {
    ...button,
    accessibilityActions: [{ name: 'showInChat', label: 'Show in Chat' }],
    onAccessibilityAction: event => {
      if (event.nativeEvent.actionName === 'showInChat') onShowInChat();
    },
  };
  if (Platform.OS === 'android') {
    return <Pressable {...accessible} ref={ref} onLongPress={async () => {
      const tag = findNodeHandle(ref.current);
      if (tag == null) return;
      const actions = requireNativeModule<{ showInChatMenu(tag: number): Promise<boolean> }>('PepperActions');
      if (await actions.showInChatMenu(tag) && ref.current) onShowInChat();
    }} />;
  }
  return <PhotoMenu canOpen menuButton={false} showInChat photoActions={false} saved={false}
    style={tile ? { flex: 1 } : undefined}
    onPhotoMenu={({ nativeEvent }) => {
      if (nativeEvent.action === 'open') held.current = true;
      if (nativeEvent.action === 'showInChat') onShowInChat();
    }}>
    <Pressable {...accessible} onPressIn={() => { held.current = false; }}
      onPress={event => { if (!held.current) button.onPress?.(event); }} />
  </PhotoMenu>;
}
