import { NativeModules } from 'react-native';
import type { ChatsProps, Message } from '../../../mobile/model';
import { deferredVideo, receiveVideo } from '../../../mobile/receivedVideo';
import { registerVideoEviction, videoReplayKey } from '../../../mobile/videoReplay';
import { stillPhotoURI } from '../../shared/livePhoto';

const clips = NativeModules.PepperVideoBytes as {
  cached(key: string, size: number, touch: boolean): Promise<string | null>;
  keep(token: string, key: string): Promise<void>;
  evict(key: string | null): void;
  begin(size: number): Promise<string>;
  write(token: string, offset: number, data: string): Promise<void>;
  discard(token: string): void;
};

registerVideoEviction(key => clips.evict(key ?? null));

// Every hit gets its own opaque token. Viewing a thumbnail doesn't extend
// the lifetime of the full video.
export async function cachedClip(item: Message, load: ChatsProps['loadVideo'], active: () => boolean, touch = false) {
  const key = videoReplayKey(item, load);
  if (!key || !active()) return;
  const token = await clips.cached(key, item.image?.size ?? 0, touch).catch(() => null);
  if (!active() || key !== videoReplayKey(item, load)) {
    if (token) clips.discard(token);
    throw new Error('Video unavailable.');
  }
  if (token) return { uri: token, release: () => clips.discard(token) };
}

export async function receiveClip(item: Message, load: ChatsProps['loadVideo'], active: () => boolean) {
  const key = videoReplayKey(item, load);
  const cached = await cachedClip(item, load, active, true);
  if (cached) return cached;
  if (!active()) throw new Error('Video unavailable.');
  const token = await clips.begin(item.image?.size ?? 0);
  const release = () => clips.discard(token);
  try {
    await receiveVideo(item, load, { active, write: (offset, data) => clips.write(token, offset, data) });
    if (key) {
      if (key !== videoReplayKey(item, load)) throw new Error('Video unavailable.');
      await clips.keep(token, key).catch(() => {});
      if (key !== videoReplayKey(item, load)) {
        clips.evict(key);
        throw new Error('Video unavailable.');
      }
    }
    if (!active()) throw new Error('Video unavailable.');
    return { uri: token, release };
  } catch (error) {
    release();
    throw error;
  }
}

export async function withCopyMedia(item: Message, chat: ChatsProps, available: () => boolean,
  copy: (uri: string) => Promise<void>) {
  if (!available()) return;
  const clip = deferredVideo(item) ? await receiveClip(item, chat.loadVideo, available) : undefined;
  try {
    const uri = clip?.uri ?? await chat.loadImage?.(item, available);
    if (!available()) return;
    if (!uri) throw new Error('Media unavailable.');
    await copy(item.image?.kind ? uri : stillPhotoURI(uri, item.image?.motionSize));
  } finally {
    clip?.release();
  }
}
