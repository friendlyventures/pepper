import { type RefObject, useContext, useEffect, useEffectEvent, useRef } from 'react';
import { ActionSheetIOS, Keyboard, Platform } from 'react-native';
import { showAlert } from '../showAlert';

import { useChat } from '../chatContext';
import { deletionMode, mediaLabel, type ChatsProps, type DeleteScope, type Message, type Person } from '../model';
import { MessageDust } from './MessageDust';

export function DeleteMessageDialog({ bubble, item, contact, close, deleteMessage }: {
  bubble: RefObject<{ nativeTag: number | null } | null>;
  item: Message; contact: Person; close: () => void;
  deleteMessage: NonNullable<ChatsProps['deleteMessage']>;
}) {
  const prepare = useContext(MessageDust);
  const { account, setBusy } = useChat();
  const mode = deletionMode(contact, item.sender, account.id);
  const mounted = useRef(false);
  const presented = useRef(false);
  const current = useEffectEvent(() => ({ item, contact, mode, prepare, deleteMessage }));

  const present = useEffectEvent(() => {
    const title = 'Delete message?';
    const body = item.body.trim() || mediaLabel(item.image, item.attachment);
    const text = Array.from(body.replace(/\s+/g, ' '));
    const preview = text.length > 80 ? text.slice(0, 79).join('') + '…' : text.join('');
    const saved = contact.saved || contact.id === account.id;
    const explanation = saved ? 'This removes the message from all your devices. You can’t undo this.' :
      mode === 'everyone' ? 'This removes the message for everyone in the group. You can’t undo this.' :
      mode === 'me' ? 'Other group members keep their copies.' : '';
    const message = [preview, explanation].filter(Boolean).join('\n\n');
    let pending = false;

    function cancel() {
      if (mounted.current && !pending) close();
    }
    const cancelButton = { text: 'Cancel', style: 'cancel' as const, onPress: cancel };
    const dismiss = { onDismiss: cancel };

    // Native prompts can outlive their virtualized row or a change in permissions.
    function valid() {
      if (!mounted.current) return false;
      const live = current();
      return live.contact.id === contact.id && live.mode === mode && live.item.sender === item.sender &&
        live.item.id === item.id && live.item.editedAt === item.editedAt;
    }

    async function confirm(scope: DeleteScope) {
      if (pending) return;
      if (!valid()) return cancel();
      pending = true;
      // The animation is optional. Losing its snapshot must not strand the request.
      const finish = await current().prepare?.(item, bubble.current?.nativeTag).catch(() => undefined);
      if (!valid()) {
        finish?.(false);
        pending = false;
        return cancel();
      }
      try {
        await current().deleteMessage(item, scope);
      } catch {
        finish?.(false);
        pending = false;
        if (!valid()) return cancel();
        showAlert('Couldn’t delete message', scope === 'everyone' ? 'Try deleting for everyone again?' :
          'Try deleting from your devices again?', [cancelButton, {
          text: 'Retry', style: 'destructive', onPress: () => confirm(scope),
        }], dismiss);
        return;
      }
      finish?.(true);
      if (mounted.current) close();
    }

    if (mode === 'direct' && Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        title, message, options: ['Delete for Me', 'Delete for Everyone', 'Cancel'],
        destructiveButtonIndex: [0, 1], cancelButtonIndex: 2, anchor: bubble.current?.nativeTag ?? undefined,
      }, index => {
        if (index === 0) void confirm('me');
        else if (index === 1) void confirm('everyone');
        else cancel();
      });
    } else if (mode === 'direct') {
      showAlert(title, message, [
        { text: 'For everyone', onPress: () => confirm('everyone') },
        cancelButton,
        { text: 'For me', onPress: () => confirm('me') },
      ], dismiss);
    } else {
      showAlert(title, message, [cancelButton, {
        text: saved ? 'Delete' : mode === 'everyone' ? 'Delete for Everyone' : 'Delete for Me',
        style: 'destructive', onPress: () => confirm(mode),
      }], dismiss);
    }
  });

  useEffect(() => {
    mounted.current = true;
    setBusy(true);
    if (!presented.current) {
      presented.current = true;
      Keyboard.dismiss();
      present();
    }
    return () => {
      mounted.current = false;
      setBusy(false);
    };
  }, [setBusy]);

  return null;
}
