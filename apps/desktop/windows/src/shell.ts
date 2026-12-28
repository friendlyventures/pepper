import type { LargeFileAdapter } from '../../../mobile/largeFiles';
import type { DesktopActivity } from '../../../mobile/desktopPresence';
import { stillPhotoURI } from '../../shared/livePhoto';

interface Shell {
  readonly shareBridge: import('../../shared/shareWindows').ShareBridge;
  readonly largeFiles: LargeFileAdapter & { stage(size: number): Promise<string> };
  onActivity(listener: (state: DesktopActivity) => void): () => void;
  pastedClip(): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> } | { tooLarge: true } | null> | null;
  setDark(dark: boolean): Promise<void>;
  openExternal(url: string | { confirm: string }): Promise<void>;
  copyPhoto(uri: string): Promise<void>;
  copyClip(uri: string | ArrayBuffer, kind: 'gif' | 'video'): Promise<void>;
  savePhoto(uri: string): Promise<boolean>;
  saveFile(name: string, jpeg: string): Promise<void>;
  openDocumentWith(name: string, data: string): Promise<void>;
  photoMenu(x: number, y: number, canCopy?: boolean): Promise<'copy' | 'save' | null>;
  pinMenu(pinned: boolean, x: number, y: number): Promise<boolean>;
  timesMenu(visible: boolean, x: number, y: number): Promise<boolean>;
  newsMenu(x: number, y: number): Promise<boolean>;
  onOpenURL(listener: (url: string) => void): () => void;
}

const shell = (window as unknown as { pepper: { shell: Shell } }).pepper.shell;
export const shareBridge = shell.shareBridge;
export const largeFiles = shell.largeFiles;
export const openDocumentWith = shell.openDocumentWith;
export const onActivity = shell.onActivity;
export const { openExternal, copyClip, saveFile, photoMenu, pinMenu, timesMenu, newsMenu, onOpenURL, pastedClip } = shell;

// Every still-image action, including the transcript context menu, must drop
// the motion trailer and its audio before the bytes reach the OS.
export async function copyPhoto(uri: string, motionSize?: number) {
  return shell.copyPhoto(stillPhotoURI(uri, motionSize));
}

export async function savePhoto(uri: string, motionSize?: number) {
  return shell.savePhoto(stillPhotoURI(uri, motionSize));
}

export function setDark(dark: boolean) {
  void shell.setDark(dark);
}
