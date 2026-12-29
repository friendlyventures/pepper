import { useCallback, useSyncExternalStore } from 'react';

import { useChat } from './chatContext';
import type { Message } from './model';
import { videoTime } from './videoControls';

const ignore = () => {};

export function useVideoDuration(message: Message) {
  const chat = useChat();
  const videoDurations = message.image?.kind === 'video' ? chat.videoDurations : undefined;
  const subscribe = useCallback((changed: () => void) =>
    videoDurations?.subscribe(message, changed) ?? ignore, [message, videoDurations]);
  const seconds = useSyncExternalStore(subscribe, () => videoDurations?.get(message));
  return seconds ? videoTime(Math.max(1, seconds)) : undefined;
}
