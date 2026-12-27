import { mediaQualityDetail, mediaQualityLabel, normalizeMediaQuality, type MediaQuality } from './mediaQuality';
import type { ChatsProps } from './model';

export function mediaQualitySettings(chat: ChatsProps) {
  const { setPhotoQuality, setVideoQuality } = chat;
  if (!setPhotoQuality || !setVideoQuality) return;
  const photo = normalizeMediaQuality(chat.photoQuality);
  const video = normalizeMediaQuality(chat.videoQuality);
  function group(kind: 'photo' | 'video', title: string, value: MediaQuality, change: (quality: MediaQuality) => void) {
    const detail = mediaQualityDetail(kind, value) + (kind === 'photo' ? ' on the long edge' : '');
    return { kind, title, value, detail, change };
  }
  return {
    summary: mediaQualityLabel(photo === video ? photo : 'mixed'),
    groups: [group('photo', 'Photos', photo, setPhotoQuality), group('video', 'Videos', video, setVideoQuality)],
    scope: chat.connection === 'demo' ? 'These choices apply only to this demo.'
      : chat.canSyncMediaQuality === false ? 'Only on this device until your node is updated.'
      : chat.canSyncMediaQuality ? 'These defaults sync across your devices.'
      : 'Choose the default quality for new photos and videos.',
    hint: 'You can change quality before sending.',
  };
}

export type MediaQualitySettings = NonNullable<ReturnType<typeof mediaQualitySettings>>;
