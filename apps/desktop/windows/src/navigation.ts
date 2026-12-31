import { flushSync } from 'react-dom';
import { chatSlideCurve, chatSlideDuration, profileClearance, profileCurve, profileDuration } from '../../shared/chatSlide';

// Capture only the pane being replaced. Keeping it at its final size prevents
// rewrapping the conversation during a navigation transition.
export function navigatePane(pane: 'inbox' | 'detail' | 'menu' | 'new-group', push: boolean, update: () => void, profile = false) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  const style = document.documentElement.style;
  style.setProperty('--chat-slide-duration', (profile ? profileDuration : chatSlideDuration) + 'ms');
  style.setProperty('--chat-slide-curve', 'cubic-bezier(' + (profile ? profileCurve : chatSlideCurve).join(',') + ')');
  if (profile) style.setProperty('--profile-clearance', profileClearance + 'px');
  document.startViewTransition({
    types: [pane, profile ? 'chat-profile' : 'chat-slide', push ? 'chat-push' : 'chat-pop'],
    update: () => flushSync(update),
  });
}
