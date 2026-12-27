import { isAudioFile } from '../../mobile/attachments';
import { fileKind } from '../../mobile/filePreview';

// Only a recognized single-file drop can bypass media processing. In particular,
// a failed photo or video conversion must never send the original by accident.
export function isDocumentDrop(name: string, mime = '') {
  if (/^(image|video)\//i.test(mime)) return false;
  return fileKind(name) !== 'other' || isAudioFile(name) || /\.(csv|rtf|od[ptfs])$/i.test(name);
}
