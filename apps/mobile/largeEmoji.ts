import type { Message } from './model';
import { categories } from './reactionCatalog';

// Use the same vocabulary on Hermes and Chromium. A single grapheme can
// also be text, an incomplete flag or an unsupported joiner sequence.
const glyphs = new Set(categories.flatMap(group => group.emoji));

// The picker stores unmodified glyphs. Mixed-tone pairs have distinct
// joined forms, and a tone replaces the presentation selector on e.g. ✌️.
const pairs = new Set([
  '🫱‍🫲', '🧑‍❤️‍🧑', '🧑‍❤️‍💋‍🧑', '👩‍🤝‍👩', '👩‍🤝‍👨', '👨‍🤝‍👨',
  '👨‍🐰‍👨', '👩‍🐰‍👩', '🧑‍🐰‍🧑', '👨‍🫯‍👨', '👩‍🫯‍👩', '🧑‍🫯‍🧑',
]);
const toned = /(\p{Emoji_Modifier_Base})\p{Emoji_Modifier}/gu;

export function largeEmoji(message: Message): string | undefined {
  if (message.image || message.attachment || message.forwardedFrom ||
      message.linkPreview || message.mentions?.length || message.botNotice) return;
  const text = message.body.trim();
  if (!text || text.length > 32) return;
  if (glyphs.has(text) || /^[0-9#*]\u20E3$/.test(text)) return text;
  if (!/\p{Emoji_Modifier}/u.test(text)) return;
  let tones = 0;
  const base = text.replace(toned, (_, glyph) => {
    tones++;
    return glyphs.has(glyph) ? glyph : glyph + '\uFE0F';
  });
  if (glyphs.has(base) || (tones === 2 && pairs.has(base))) return text;
}

export const emojiReplyMetrics = { minWidth: 116, maxWidth: 184, gap: 8, stackedGap: 4 } as const;

// The quote faces into the conversation. When the text would be squeezed
// down to a few letters, keep the glyph full size and put the quote above it.
export function emojiReplyLayout(availableWidth: number, glyphWidth: number) {
  const available = Math.max(0, Math.floor(availableWidth));
  const { minWidth, maxWidth, gap, stackedGap } = emojiReplyMetrics;
  const beside = available - glyphWidth - gap;
  const side = beside >= minWidth;
  return { side, width: Math.min(maxWidth, side ? beside : available), gap: side ? gap : stackedGap };
}
