import { toByteArray } from 'base64-js';
import { randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { ChatsProps, Message } from './model';
import { receiveVideo } from './receivedVideo';
import { primaryVideoInfo, receivePrimaryVideo } from './videoExport';
import { inlineMediaLimits } from './mediaQuality';

let swept = false;
export function temporaryClip() {
  const directory = new Directory(Paths.cache, 'transcript-clips');
  // This directory holds only playback copies. Clear any leftovers from
  // an interrupted session before making the first file of this session.
  if (!swept && directory.exists) directory.delete();
  swept = true;
  directory.create({ idempotent: true });
  return new File(directory, randomUUID() + '.mp4');
}

export function removeClip(file?: File) {
  try { file?.delete(); } catch { /* Cache eviction may have run first. */ }
}

export async function downloadClip(message: Message, load: ChatsProps['loadVideo'], active: () => boolean) {
  return writeClip(message.image?.size, write => receiveVideo(message, load, { active, write }));
}

type VideoCopy = { file: File; uri?: never } | { uri: string; file?: never };

export async function downloadVideoCopy(message: Message, load: ChatsProps['loadVideo'], active: () => boolean): Promise<VideoCopy> {
  if (message.image?.hdrSize === undefined) return { file: await downloadClip(message, load, active) };
  const { end: size } = primaryVideoInfo(message);
  if (size <= inlineMediaLimits.video.maxBytes) {
    const data = await receivePrimaryVideo(message, load, active);
    if (!data) throw new Error('Incomplete video.');
    return { uri: 'data:video/mp4;base64,' + data };
  }
  return { file: await writeClip(size, async write => {
    await receivePrimaryVideo(message, load, active, write);
  }) };
}

async function writeClip(size: number | undefined,
  download: (write: (offset: number, data: string) => Promise<void>) => Promise<void>) {
  if (size && Paths.availableDiskSpace < size) throw new Error('Free up some space on your device and try again.');
  const file = temporaryClip();
  try {
    file.create();
    const handle = file.open(FileMode.WriteOnly);
    try {
      await download((_, data) => handle.writeBytes(toByteArray(data)));
    } finally {
      handle.close();
    }
    if (file.size !== size) throw new Error('Incomplete video.');
    return file;
  } catch (error) {
    removeClip(file);
    throw error;
  }
}
