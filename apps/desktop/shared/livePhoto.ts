import { motionPhotoParts, motionVideoBase64, stillPhotoBase64 } from '../../mobile/motionPhoto';

const jpeg = 'data:image/jpeg;base64,';
const mp4 = 'data:video/mp4;base64,';

// The native viewer can open synchronously from a mounted thumbnail, before
// JS is notified. Only ever give that surface (and Copy / Save) still bytes.
export function stillPhotoURI(uri: string, motionSize?: number): string {
  if (!uri.startsWith(jpeg)) {
    if (motionSize !== undefined) throw new Error('Live Photo unavailable.');
    return uri;
  }
  const source = uri.slice(jpeg.length);
  const still = stillPhotoBase64(source, motionSize);
  return source === still ? uri : jpeg + still;
}

export function livePhotoVideoURI(uri: string, motionSize: number): string | undefined {
  if (!uri.startsWith(jpeg)) return;
  const video = motionVideoBase64(uri.slice(jpeg.length), motionSize);
  return video ? mp4 + video : undefined;
}

// A viewer needing both resources should only decode the full attachment once.
export function livePhotoURIs(uri: string, motionSize: number) {
  const parts = uri.startsWith(jpeg) ? motionPhotoParts(uri.slice(jpeg.length)) : undefined;
  if (!parts || parts.info.length !== motionSize) throw new Error('Live Photo unavailable.');
  return { still: jpeg + parts.still, motion: mp4 + parts.video };
}
