import { mediaQualities, mediaQualityDetail, mediaQualityLabel, mediaQualityLabels, normalizeMediaQuality, type MediaQuality } from './mediaQuality';
import type { ChatsProps } from './model';

export function mediaQualitySettings(chat: ChatsProps) {
  const { setPhotoQuality, setVideoQuality } = chat;
  if (!setPhotoQuality || !setVideoQuality) return;
  const photo = normalizeMediaQuality(chat.photoQuality);
  const video = normalizeMediaQuality(chat.videoQuality);
  function group(kind: 'photo' | 'video', title: string, value: MediaQuality, change: (quality: MediaQuality) => void) {
    return {
      kind, title,
      choices: mediaQualities.map(id => ({
        id, label: mediaQualityLabels[id], detail: mediaQualityDetail(kind, id),
        selected: value === id, choose: () => change(id),
      })),
    };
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

const cameraOptions = [
  { id: 'auto', label: 'Auto', detail: 'Adaptive' },
  { id: 'save', label: 'Save data', detail: 'Lower quality' },
  { id: 'hd', label: 'HD', detail: 'More detail' },
] as const;

export function cameraQualitySettings({ cameraQuality }: ChatsProps): MediaQualitySettings | undefined {
  if (!cameraQuality) return;
  const { value, change, busy, failed } = cameraQuality;
  return {
    groups: [{
      kind: 'camera', title: 'Camera quality',
      choices: cameraOptions.map(option => ({
        ...option, selected: value === option.id, choose: () => change(option.id),
      })),
    }],
    busy, failed,
    hint: failed ? 'Couldn’t change camera quality. Try again.'
      : 'Video calls adapt to your connection and both devices. HD can use more data.',
  };
}

export type MediaQualitySettings = {
  groups: {
    kind: 'photo' | 'video' | 'camera';
    title: string;
    choices: { id: string; label: string; detail: string; selected: boolean; choose: () => void }[];
  }[];
  busy?: boolean;
  failed?: boolean;
  scope?: string;
  hint: string;
};
