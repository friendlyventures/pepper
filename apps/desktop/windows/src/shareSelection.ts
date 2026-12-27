import type { ChatsProps, Message } from '../../../mobile/model';
import { shareWindowsText, shareWindows } from '../../shared/shareWindows';
import { shareBridge } from './shell';

export function shareText(text: string, active: () => boolean) {
  return shareWindowsText(shareBridge, text, active);
}

export function shareSelection(chat: ChatsProps, messages: readonly Message[], active: () => boolean) {
  return shareWindows(shareBridge, chat, messages, active);
}
