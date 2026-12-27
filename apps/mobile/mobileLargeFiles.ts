import { requireNativeModule } from 'expo';
import { pickFile } from './attachmentIO';
import { safeFileName } from './attachments';
import { discardFile, registerLargeFiles } from './largeFiles';
import type { ChatAttachment } from './model';

type Original = { name: string; size: number; jpeg: string; localFileId?: string };
type NativeFiles = {
  pickOriginal?(): Promise<Original | null>;
  pruneLarge?(keep: string[]): Promise<void>;
  readLarge(id: string, offset: number, length: number): Promise<string>;
  releaseLarge(id: string): Promise<void>;
  beginLarge(name: string, size: number): Promise<string>;
  writeLarge(id: string, offset: number, data: string): Promise<void>;
  finishLarge(id: string): Promise<void>;
  abortLarge(id: string): Promise<void>;
};

const files = requireNativeModule<NativeFiles>('PepperActions');
const supportsLargeFiles = !!files.pickOriginal;

// Older binaries may load this bundle before updating their native module.
// Register at app startup, before the mailbox starts replaying queued sends.
if (supportsLargeFiles) registerLargeFiles({
  prune: files.pruneLarge ? keep => files.pruneLarge!(keep) : undefined,
  read: (id, offset, length) => files.readLarge(id, offset, length),
  release: id => files.releaseLarge(id),
  begin: (name, size) => files.beginLarge(safeFileName(name), size),
  write: (id, offset, data) => files.writeLarge(id, offset, data),
  finish: id => files.finishLarge(id),
  abort: id => files.abortLarge(id),
});

export function discardOriginal(file: ChatAttachment) {
  if (file.kind === 'file' && file.localFileId) void discardFile(file.localFileId).catch(() => {});
}

export async function pickOriginal(allowed: boolean): Promise<ChatAttachment | null> {
  if (!files.pickOriginal) return pickFile();
  if (!allowed) {
    // Avoid making a multi-gigabyte snapshot on an older node.
    return pickFile().catch(() => {
      throw new Error('Choose a readable file up to 4 MiB or update your node to send larger files.');
    });
  }
  const result = await files.pickOriginal().catch(() => {
    throw new Error('Choose a readable file up to 4 GB and check your available storage.');
  });
  if (!result) return null;
  return { ...result, kind: 'file', name: safeFileName(result.name) };
}
