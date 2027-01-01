import type { LargeFileAdapter } from '../../../mobile/largeFiles';
import type { DesktopActivity } from '../../../mobile/desktopPresence';
import { stillPhotoURI } from '../../shared/livePhoto';

export type CallScene = { x: number; y: number; width: number; height: number; zoom: number; panX: number; panY: number;
  preview?: { x: number; y: number; width: number; height: number } };

interface Shell {
  callWindow?: {
    open(id: string, options: { width: number; height: number; fullscreen: boolean; grace: number }): Promise<boolean>;
    close(id: string): Promise<boolean>;
    onClose(listener: (id: string) => void): () => void;
  };
  mapWindow?: {
    open(id: number, size: typeof import('../../shared/useLocationViewer').locationWindowSize, camera?: import('./LocationMap').MapCamera): Promise<boolean>;
    update(id: number, scene: import('./MapSurface').MapScene): void;
    close(id: number): void;
    focus(id: number): void;
    onClose(listener: (id: number) => void): () => void;
  };
  setCallScene?(id: string, rect: CallScene | null): Promise<boolean>;
  isRegularFile(file: File): Promise<boolean>;
  readonly shareBridge: import('../../shared/shareWindows').ShareBridge;
  readonly largeFiles: LargeFileAdapter & { stage(size: number): Promise<string> };
  onActivity(listener: (state: DesktopActivity) => void): () => void;
  pastedClip(): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> } | { tooLarge: true } | null> | null;
  setDark(dark: boolean): Promise<void>;
  openExternal(url: string | { confirm: string }): Promise<void>;
  openInAppBrowser?(url: string | { confirm: string }): Promise<boolean>;
  copyPhoto(uri: string): Promise<void>;
  copyClip(uri: string | ArrayBuffer, kind: 'gif' | 'video'): Promise<void>;
  savePhoto(uri: string): Promise<boolean>;
  saveFile(name: string, jpeg: string): Promise<void>;
  openDocumentWith(name: string, data: string): Promise<void>;
  photoMenu(x: number, y: number, reply: boolean, showInChat: boolean, canCopy?: boolean): Promise<'reply' | 'showInChat' | 'copy' | 'save' | null>;
  choiceMenu(x: number, y: number, labels: string[]): Promise<number | null>;
  searchMenu(x: number, y: number, options: Record<string, boolean>): Promise<string | null>;
  sharedMediaMenu(x: number, y: number): Promise<boolean>;
  pinMenu(pinned: boolean, x: number, y: number, mutes?: string[]): Promise<boolean | number>;
  timesMenu(visible: boolean, x: number, y: number): Promise<boolean>;
  newsMenu(x: number, y: number): Promise<boolean>;
  onOpenURL(listener: (url: string) => void): () => void;
}

const shell = (window as unknown as { pepper: { shell: Shell } }).pepper.shell;
export const mapWindow = shell.mapWindow;
export const callWindow = shell.callWindow;
export const setCallScene = typeof shell.setCallScene === 'function' ? shell.setCallScene : undefined;
export const isRegularFile = shell.isRegularFile;
export const shareBridge = shell.shareBridge;
export const largeFiles = shell.largeFiles;
export const openDocumentWith = shell.openDocumentWith;
export const onActivity = shell.onActivity;
export function openInAppBrowser(url: string | { confirm: string }): Promise<boolean> {
  return shell.openInAppBrowser?.(url) ?? Promise.resolve(false);
}
export const { openExternal, copyClip, saveFile, photoMenu, choiceMenu, searchMenu, sharedMediaMenu, pinMenu, timesMenu, newsMenu, onOpenURL, pastedClip } = shell;

export async function showAlertChoices(button: HTMLButtonElement, choices: { label: string; run: () => void }[]) {
  const { left, bottom } = button.getBoundingClientRect();
  const index = await choiceMenu(Math.round(left), Math.min(innerHeight, Math.round(bottom)), choices.map(c => c.label));
  if (index !== null && button.isConnected && !button.disabled && !button.closest('[inert]')) choices[index]?.run();
}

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
