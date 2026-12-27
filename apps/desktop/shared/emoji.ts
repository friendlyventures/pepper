export { emojiMenu, insertEmoji, type EmojiMenu } from '../../mobile/emojiCompletion';
export { emoticonEdit, emoticonSend, restoreEmoticon, type EmoticonUndo } from '../../mobile/emoticons';

export const emojiItemWidth = 40;
export const emojiStripHeight = 44;
export const emojiStripPadding = 4;

// The editor keeps focus. Only handle plain keys outside IME composition.
export function emojiKey(key: string, index: number, count: number) {
  if (!count) return;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowUp': return (index + count - 1) % count;
    case 'ArrowRight':
    case 'ArrowDown': return (index + 1) % count;
    case 'Enter':
    case 'Tab': return 'choose' as const;
    case 'Escape': return 'dismiss' as const;
  }
}
