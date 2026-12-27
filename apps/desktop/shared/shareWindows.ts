import type { ChatsProps, Message } from '../../mobile/model';
import { exportSelection } from '../../mobile/selectionExport';

// Electron stages files in the native process. The renderer receives
// only a one-use ticket, never a local path or a reusable file capability.
export type ShareBridge = {
  stage(action: string, id: string, name: string, data: string, offset: number, size: number): Promise<string>;
  present(id: string, text: string): Promise<void>;
};

export function shareWindows(bridge: ShareBridge, chat: ChatsProps, messages: readonly Message[], active: () => boolean) {
  return presentWindows(bridge, active, id => exportSelection(chat, messages, active, async file => {
    await bridge.stage('append', id, file.name, file.base64, file.offset ?? 0, file.size ?? 0);
  }));
}

export function shareWindowsText(bridge: ShareBridge, text: string, active: () => boolean) {
  return presentWindows(bridge, active, async () => text);
}

async function presentWindows(bridge: ShareBridge, active: () => boolean, prepare: (id: string) => Promise<string>) {
  const id = await bridge.stage('begin', '', '', '', 0, 0);
  let presented = false;
  try {
    const text = await prepare(id);
    if (!active()) return;
    await bridge.present(id, text);
    presented = true;
  } finally {
    if (!presented) await bridge.stage('abort', id, '', '', 0, 0).catch(() => {});
  }
}
