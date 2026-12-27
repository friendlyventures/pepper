import { NativeModules } from 'react-native';
import type { ChatsProps, Message } from '../../../mobile/model';
import { deferredVideo, receiveVideo } from '../../../mobile/receivedVideo';
import { stillPhotoURI } from '../../shared/livePhoto';

const clips = NativeModules.PepperVideoBytes as {
  begin(size: number): Promise<string>;
  write(token: string, offset: number, data: string): Promise<void>;
  discard(token: string): void;
};

export async function receiveClip(item: Message, load: ChatsProps['loadVideo'], active: () => boolean) {
  const token = await clips.begin(item.image?.size ?? 0);
  const release = () => clips.discard(token);
  try {
    await receiveVideo(item, load, { active, write: (offset, data) => clips.write(token, offset, data) });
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
