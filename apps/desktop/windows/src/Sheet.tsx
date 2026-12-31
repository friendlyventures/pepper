import { ChevronLeft, X } from 'lucide-react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { sheetLayout } from '../../shared/inboxLayout';
import { Dialog } from './Dialog';
import './sheet.css';

function subscribe(change: () => void) {
  window.addEventListener('resize', change);
  return () => window.removeEventListener('resize', change);
}

export function Sheet({ title, busy, dismiss, children }: {
  title: string; busy: boolean; dismiss: () => void; children: ReactNode;
}) {
  const { maxWidth, maxHeight, margin, radius, compactWidth, compactHeight } = sheetLayout;
  const compact = useSyncExternalStore(subscribe, () =>
    window.innerWidth < compactWidth || window.innerHeight - (document.querySelector('.win-titlebar')?.clientHeight ?? 0) < compactHeight);

  return <Dialog aria-label={title} busy={busy} dismiss={dismiss} className="win-sheet"
    style={{
      width: compact ? '100%' : `min(${maxWidth}px, 100% - ${margin * 2}px)`,
      height: compact ? 'calc(100% - var(--titlebar-height))'
        : `min(${maxHeight}px, 100% - var(--titlebar-height) - ${margin * 2}px)`,
      borderRadius: compact ? 0 : radius,
    }}
    onKeyDown={event => {
      // Chromium can make a second native cancel non-cancelable. Handle each
      // Escape before that default action so Back can pop one review at a time.
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' || event.key === 'BrowserBack' || (event.altKey && event.key === 'ArrowLeft')) {
        event.preventDefault();
        if (!busy && !event.repeat) dismiss();
      }
    }}>
    {children}
  </Dialog>;
}

export function PanelHeader({ title, back, dismiss, busy, action, autoFocus }: {
  title: string; back?: boolean | string; dismiss: () => void; busy?: boolean; action?: ReactNode; autoFocus?: boolean;
}) {
  const Icon = back ? ChevronLeft : X;
  const label = typeof back === 'string' ? back : back ? 'Back' : 'Close';
  return <header className="win-panel-header" style={{ minHeight: sheetLayout.barHeight }}>
    <button type="button" className="win-icon win-close" disabled={busy} autoFocus={autoFocus}
      style={{ width: sheetLayout.button, height: sheetLayout.button }}
      aria-label={label} title={label + ' (Esc)'} onClick={dismiss}><Icon size={18} /></button>
    <h1>{title}</h1>
    {action}
  </header>;
}
