import type { CSSProperties } from 'react';
import { statusMotion as motion, type useSidebarStatus } from '../../shared/sidebarStatus';

export function ConnectionHint({ status, rail }: {
  status: NonNullable<ReturnType<typeof useSidebarStatus>>; rail?: boolean;
}) {
  const { title, busy, relayed } = status;
  const size = rail ? motion.railSize : motion.size;
  return <span role="status" className="win-connection" data-title={title} data-relay={relayed || undefined}
    style={{ '--turn': motion.turn + 'ms', '--label': motion.label + 'ms', '--fade': motion.fade + 'ms' } as CSSProperties}>
    {title && <span key={title} className={rail ? 'win-sr-only' : 'win-truncate'}>{title}</span>}
    {busy || !title ? <i style={{ width: size, height: size, opacity: busy ? 1 : 0 }}/> :
      rail && <i className="win-status-dot"/>}
  </span>;
}
