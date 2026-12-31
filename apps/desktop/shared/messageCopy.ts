import { messageContent } from '../../mobile/links/preview';
import type { Message } from '../../mobile/model';

// Only offer a separate target when one unambiguous URL is embedded in the
// message. Use the text parser's destination, never a search snippet or card metadata.
export function copyLinkTarget(message: Message,
  links = messageContent(message.body, undefined, message.mentions).links) {
  return links.length === 1 && message.body !== links[0].href ? links[0].href : undefined;
}
