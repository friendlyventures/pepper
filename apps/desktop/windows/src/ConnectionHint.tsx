import type { CSSProperties } from 'react';
import { statusMotion as motion, type useSidebarStatus } from '../../shared/sidebarStatus';

export function ConnectionHint({ status }: {
  status: NonNullable<ReturnType<typeof useSidebarStatus>>;
}) {
  const { title, busy, relayed } = status;
  const size = motion.railSize;
  return <span role="status" className="win-connection" data-title={title} data-relay={relayed || undefined}
    style={{ '--turn': motion.turn + 'ms', '--fade': motion.fade + 'ms' } as CSSProperties}>
    {title && <span key={title} className="win-sr-only">{title}</span>}
    {busy || !title ? <i style={{ width: size, height: size, opacity: busy ? 1 : 0 }}/> :
      <i className="win-status-dot"/>}
  </span>;
}
