import { flushSync } from 'react-dom';
import { chatSlideCurve, chatSlideDuration } from '../../shared/chatSlide';

// Capture only the pane being replaced. Keeping it at its final size prevents
// rewrapping the conversation during a navigation transition.
export function navigatePane(pane: 'inbox' | 'detail', push: boolean, update: () => void) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  const style = document.documentElement.style;
  style.setProperty('--chat-slide-duration', chatSlideDuration + 'ms');
  style.setProperty('--chat-slide-curve', 'cubic-bezier(' + chatSlideCurve.join(',') + ')');
  document.startViewTransition({
    types: [pane, push ? 'chat-push' : 'chat-pop'],
    update: () => flushSync(update),
  });
}
