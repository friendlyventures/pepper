import { X } from 'lucide-react';
import { Glass } from './Glass';
import './systemNotice.css';

export function SystemNotice({ title, subtitle, open, dismiss, floating }: {
  title: string; subtitle: string; open: () => void; dismiss: () => void; floating?: boolean;
}) {
  return <div className={'win-system-notice' + (floating ? ' floating' : '')} data-glass="panel">
    <Glass />
    <button className="win-notice-body" onClick={open} aria-live="polite" aria-label={'Pepper · ' + title + '. ' + subtitle}>
      <strong>{title}</strong>
      <span>{subtitle}</span>
    </button>
    <button className="win-notice-dismiss" aria-label={'Dismiss ' + title} title="Dismiss" onClick={dismiss}>
      <X size={18} strokeWidth={2.5} aria-hidden="true" />
    </button>
  </div>;
}
