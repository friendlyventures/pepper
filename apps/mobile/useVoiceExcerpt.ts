import { useMemo, useState } from 'react';
import { voiceExcerpt } from './searchIndex';

export type VoiceText = { text: string; label: string; searchTerm?: string };

// Use the same folded offsets as the search result without re-scanning a
// long transcript on every playback clock tick. Keep expansion local to
// the bubble and independent of playback and download state.
export function useVoiceExcerpt({ text, searchTerm }: VoiceText) {
  const [expanded, setExpanded] = useState(false);
  const excerpt = useMemo(() => searchTerm ? voiceExcerpt(text, searchTerm, expanded) : undefined,
    [text, searchTerm, expanded]);
  return { expanded, toggle: () => setExpanded(value => !value), excerpt, lines: excerpt ? 3 : 2 };
}
