import type { StyledText } from './messageLinks';

// The quote marker belongs to the attributed text, so search, AppKit hit
// testing and native word selection all see the same UTF-16 positions.
export function runStyle(part: StyledText, accent: string, desktop: boolean) {
  return {
    ...(part.bold && { fontWeight: 'bold' as const }),
    ...(part.italic && { fontStyle: 'italic' as const }),
    ...((part.quoteMarker || part.heading === 1) && { color: accent }),
    // Mobile selection reconstructs a 17/21 paragraph using the run's
    // bold and italic traits. Keep that metric, including during a send.
    ...(desktop && part.heading && { fontSize: 14 + (3 - part.heading) }),
  };
}
