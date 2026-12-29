// An OPFS File is seekable through a blob URL. Only this renderer can open
// the temporary copy. Never put its name or URL in a message or the outbox.
const folder = 'pepper-video-scratch';
let opening: Promise<FileSystemDirectoryHandle> | undefined;

async function openDirectory() {
  const root = await navigator.storage.getDirectory();
  // Recover after a renderer crash. The desktop app has a single window.
  await root.removeEntry(folder, { recursive: true }).catch(error => {
    if (error.name !== 'NotFoundError') throw error;
  });
  return root.getDirectoryHandle(folder, { create: true });
}

export function videoDirectory() {
  return opening ??= openDirectory().catch(error => {
    opening = undefined;
    throw error;
  });
}

export async function temporaryVideo(
  write: (stream: FileSystemWritableFileStream) => Promise<void>,
  valid: (size: number) => boolean,
) {
  const directory = await videoDirectory();
  const name = crypto.randomUUID() + '.mp4';
  const handle = await directory.getFileHandle(name, { create: true });
  // A failed deletion will be retried by the next session's sweep.
  const release = () => directory.removeEntry(name).catch(() => {});
  try {
    const stream = await handle.createWritable();
    try {
      await write(stream);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    const file = await handle.getFile();
    if (!valid(file.size)) throw new Error('Incomplete video.');
    return { file, handle, release };
  } catch (error) {
    await release();
    throw error;
  }
}
