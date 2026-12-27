import { requireNativeModule } from 'expo';

import { photoFormat, type MediaInfo } from './model';
import { stillPhotoBase64 } from './motionPhoto';
import { inlineVideoForExport } from './videoExport';

type SaveResult = 'saved' | 'denied' | 'cancelled' | 'failed';
type MediaKind = NonNullable<MediaInfo['kind']> | 'photo';
type Actions = { savePhoto(jpeg: string): Promise<SaveResult>; copyMedia(base64: string, kind: MediaKind): Promise<void> };
const videoPrefix = 'data:video/mp4;base64,';

function photoBytes(uri: string, motionSize?: number) {
  const bytes = uri.slice(uri.indexOf(',') + 1);
  const format = photoFormat(bytes);
  if (!format || !uri.startsWith(`data:image/${format};base64,`)) throw new Error('This photo is unavailable.');
  return stillPhotoBase64(bytes, motionSize);
}

export async function copyCachedVideo(name: string) {
  await requireNativeModule<Actions>('PepperActions').copyMedia('pepper-video:' + name, 'video');
}

export async function copyMedia(uri: string, { kind = 'photo', motionSize, hdrSize }: {
  kind?: MediaKind; motionSize?: number; hdrSize?: number;
} = {}) {
  if (kind !== 'photo' && (!uri.startsWith(videoPrefix) || uri.length === videoPrefix.length)) {
    throw new Error('This video is unavailable.');
  }
  const bytes = kind === 'photo' ? photoBytes(uri, motionSize) : inlineVideoForExport(uri.slice(videoPrefix.length), hdrSize);
  try {
    await requireNativeModule<Actions>('PepperActions').copyMedia(bytes, kind);
  } catch {
    throw new Error('Please try again.');
  }
}

// A dismissed Android document picker is a cancellation, not a save error.
export async function savePhoto(uri: string, motionSize?: number): Promise<boolean> {
  const jpeg = photoBytes(uri, motionSize);
  let result: SaveResult;
  try {
    result = await requireNativeModule<Actions>('PepperActions').savePhoto(jpeg);
  } catch {
    result = 'failed';
  }
  if (result === 'denied') throw new Error('Allow Pepper to add photos in Settings, then try again.');
  if (result === 'cancelled') return false;
  if (result !== 'saved') throw new Error('Check your available storage and try again.');
  return true;
}
