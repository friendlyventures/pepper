import { messageCopy } from '../../mobile/links/messageCopy';
import { staticLocationBody } from '../../mobile/location';
import type { Message } from '../../mobile/model';
import { sharedSpeech } from '../../mobile/searchIndex';

export { messageCopy, messageLinkRanges } from '../../mobile/links/messageCopy';

// Copy the full original, never the cropped snippet. Recognized speech is
// plain text even if it looks like a URL or a location.
export function searchCopy(message: Message) {
  if (message.notificationPreview) return;
  if (message.body) {
    const { copyText, copyLink } = messageCopy(message);
    return { copyText: copyText ? staticLocationBody(message.body) : undefined, copyLink };
  }
  const speech = sharedSpeech(message);
  if (speech) return { copyText: speech, copyLink: undefined };
}
