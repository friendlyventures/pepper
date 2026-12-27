import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import { Glass } from './Glass';

type Props = Omit<ComponentPropsWithoutRef<'dialog'>, 'open' | 'onCancel'> & {
  dismiss: () => void;
  busy?: boolean;
  'data-glass'?: 'panel';
};

// The browser distinguishes a backdrop click from padding, a scrollbar,
// or a drag starting inside. React owns dismissal of the topmost panel.
export function Dialog({ dismiss, busy, closedby = 'any', className = '', children, ...props }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    // React's autoFocus runs while a newly mounted dialog is still hidden.
    // Let showModal focus the intended control in its first focus pass.
    const initial = el.querySelector<HTMLElement>('[data-initial-focus="true"]');
    if (initial) initial.autofocus = true;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog {...props} ref={ref} className={'win-group-dialog ' + className}
    closedby={busy ? 'none' : closedby} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) dismiss();
    }}>
    {props['data-glass'] === 'panel' && <Glass />}
    {children}
  </dialog>;
}
