import { NativeModules } from 'react-native';
import type { ChatsProps, Message } from '../../../mobile/model';
import { exportSelection } from '../../../mobile/selectionExport';

type SelectionShare = {
  begin(): Promise<string>;
  append(token: string, name: string, base64: string, offset: number, size: number): Promise<void>;
  present(token: string, text: string): Promise<void>;
  discard(token: string): Promise<void>;
};

export function shareSelection(chat: ChatsProps, messages: readonly Message[], active: () => boolean) {
  return present(active, (share, token) => exportSelection(chat, messages, active, file =>
    share.append(token, file.name, file.base64, file.offset ?? -1, file.size ?? -1)));
}

export function shareText(text: string, active: () => boolean) {
  return present(active, async () => text);
}

async function present(active: () => boolean, prepare: (share: SelectionShare, token: string) => Promise<string>) {
  if (!active()) return;
  const share: SelectionShare | undefined = NativeModules.PepperSelectionShare;
  if (!share) throw new Error('Update Pepper to share selected messages.');
  const token = await share.begin();
  try {
    const text = await prepare(share, token);
    if (active()) await share.present(token, text);
  } finally {
    // An accepted handoff owns its files until the receiving app can read them.
    await share.discard(token);
  }
}
