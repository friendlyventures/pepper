import { flushSync } from 'react-dom';

// Capture only the pane being replaced. Keeping it at its final size prevents
// rewrapping the conversation during a navigation transition.
export function navigatePane(pane: 'inbox' | 'detail', push: boolean, update: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  document.startViewTransition({
    types: [pane, push ? 'chat-push' : 'chat-pop'],
    update: () => flushSync(update),
  });
}
