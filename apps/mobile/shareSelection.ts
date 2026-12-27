import { requireNativeModule } from 'expo';
import { Share } from 'react-native';

import type { ChatsProps, Message } from './model';
import { exportSelection } from './selectionExport';

type Actions = {
  beginSelectionShare(): Promise<string>;
  writeSelectionShare(id: string, name: string, mime: string, base64: string, offset: number, size: number): Promise<void>;
  presentSelectionShare(id: string, text: string): Promise<void>;
  abortSelectionShare(id: string): Promise<void>;
};

export async function shareSelection(chat: ChatsProps, messages: readonly Message[], active: () => boolean) {
  const actions = requireNativeModule<Actions>('PepperActions');
  let id: string | undefined;
  try {
    const text = await exportSelection(chat, messages, active, async file => {
      if (!actions.beginSelectionShare) throw new Error('Update Pepper to share files.');
      id ??= await actions.beginSelectionShare();
      if (!active()) throw new Error('Selection is no longer active.');
      await actions.writeSelectionShare(id, file.name, file.mime, file.base64, file.offset ?? 0, file.size ?? 0);
    });
    if (!active()) return;
    if (id) {
      // Once presented, native owns the files until the recipient has read them.
      await actions.presentSelectionShare(id, text);
      id = undefined;
    } else if (text) {
      await Share.share({ message: text });
    }
  } finally {
    if (id) await actions.abortSelectionShare(id).catch(() => {});
  }
}
