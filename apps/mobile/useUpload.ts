import { useCallback, useContext, useSyncExternalStore } from 'react';

import type { AlbumRow } from './albums';
import { ChatContext } from './chatContext';
import type { Message } from './model';
import { transferKey, type Progress, type TransferSample } from './transfers';

export type UploadState = {
  phase: 'queued' | 'connecting' | 'uploading' | 'saving' | 'retrying' | 'canceling';
  cancel?: () => void;
  submissionId?: string;
  fraction?: number;
  position?: string;
  route?: string;
  label: string;
};

export type DownloadState = {
  phase: 'connecting' | 'downloading' | 'retrying';
  route?: string;
  fraction?: number;
  label: string;
};

function useProgress(key?: string) {
  const transfers = useContext(ChatContext)?.transfers;
  const subscribe = useCallback((notify: () => void) =>
    key && transfers ? transfers.subscribe(key, notify) : () => {}, [key, transfers]);
  return useSyncExternalStore(subscribe, () => key ? transfers?.get(key) : undefined);
}

function queued(message: Message) {
  return message.status === 'queued' && !!(message.image || message.attachment);
}

export function useUpload(item: AlbumRow): UploadState | undefined {
  const chat = useContext(ChatContext);
  const index = item.album?.findIndex(queued) ?? 0;
  const message = item.album ? item.album[index] : item;
  const key = message && queued(message) ? transferKey('upload', message) : undefined;
  const sample = useProgress(key);
  if (!key) return;
  const state = uploadState(sample?.progress);
  if (sample?.route) state.route = sample.route;
  const cancel = chat?.cancelUpload;
  if (cancel && message.submissionId && state.phase !== 'saving' && state.phase !== 'canceling' &&
      (chat.transfers?.canCancel(key) ?? true)) {
    state.cancel = () => cancel(message);
    state.submissionId = message.submissionId;
  }
  if (!item.album || item.album.length < 2) return state;
  const position = `${index + 1} of ${item.album.length}`;
  return { ...state, position, label: state.label + ' · ' + position };
}

function uploadState(progress: Progress | undefined): UploadState {
  if (progress === 'canceling') return { phase: 'canceling', label: 'Canceling…' };
  if (progress === undefined) return { phase: 'queued', label: 'Queued' };
  if (progress === 'retrying') return { phase: 'retrying', label: 'Retrying…' };
  if (progress === 0) return { phase: 'connecting', label: 'Connecting…' };
  if (progress === -2) return { phase: 'uploading', label: 'Uploading…' };
  if (progress === 1) return { phase: 'saving', label: 'Sending…' };
  const fraction = Math.min(progress, 0.99);
  return { phase: 'uploading', fraction, label: `Uploading ${Math.round(fraction * 100)}%` };
}

export function useDownload(message: Message): DownloadState | undefined {
  const eligible = (message.image || message.attachment) && message.status !== 'queued' && message.status !== 'failed';
  return downloadState(useProgress(eligible ? transferKey('download', message) : undefined));
}

export function downloadState(sample: TransferSample | undefined): DownloadState | undefined {
  if (!sample || sample.progress === 'canceling') return;
  const state = downloadProgress(sample.progress);
  if (sample.route) state.route = sample.route;
  return state;
}

function downloadProgress(progress: Exclude<Progress, 'canceling'>): DownloadState {
  if (progress === 'retrying') return { phase: 'retrying', label: 'Retrying…' };
  if (progress === 0) return { phase: 'connecting', label: 'Connecting…' };
  if (progress === -2) return { phase: 'downloading', label: 'Downloading…' };
  if (progress === 1) return { phase: 'downloading', fraction: 1, label: 'Preparing…' };
  const fraction = Math.min(progress, 0.99);
  return { phase: 'downloading', fraction, label: `Downloading ${Math.round(fraction * 100)}%` };
}

export function transferDescription({ label, route }: UploadState | DownloadState) {
  return route ? label + ' · ' + route : label;
}
