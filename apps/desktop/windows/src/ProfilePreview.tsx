import { useLayoutEffect, useState, type RefObject } from 'react';
import { Info, Search } from 'lucide-react';
import { profilePreviewActions, profilePreviewLayout } from '../../shared/chatProfile';
import type { Person } from '../../../mobile/model';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';
import { Glass } from './Glass';

export function ProfilePreview({ peer, pane, held, dismiss, open, find }: {
  held: boolean; peer: Person; pane: RefObject<HTMLElement | null>; dismiss: () => void; open: () => void; find: () => void;
}) {
  const [frame, setFrame] = useState(() => pane.current!.getBoundingClientRect());
  useLayoutEffect(() => {
    const node = pane.current!;
    const update = () => setFrame(node.getBoundingClientRect());
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [pane]);
  // Chromium counts the release of the original long press as an
  // outside click. Arm backdrop dismissal for the next gesture only.
  const [armed, setArmed] = useState(!held);
  useLayoutEffect(() => {
    if (armed) return;
    let frame = 0;
    function release() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setArmed(true));
    }
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
    };
  }, [armed]);
  const [failed, setFailed] = useState<string>();
  const actions = peer.deleted ? profilePreviewActions.slice(0, 1) : profilePreviewActions;
  const { size, radius, menuWidth, gap, rowHeight } = profilePreviewLayout(frame.width, frame.height);
  const width = Math.max(size, menuWidth);
  return <Dialog className="win-preview" closedby={armed ? 'any' : 'closerequest'} aria-label={peer.name} dismiss={dismiss}
    style={{ width, gap, top: frame.top + 20, left: frame.left + (frame.width - width) / 2 }}
    onContextMenu={e => e.preventDefault()}>
    <button className="win-preview-photo" aria-label={'Open profile of ' + peer.name} tabIndex={-1}
      style={{ borderRadius: radius }} onClick={() => { dismiss(); open(); }}
      onError={() => setFailed(peer.photo)}>
      <Avatar person={failed && failed === peer.photo ? { ...peer, photo: undefined } : peer} size={size}/>
    </button>
    <div className="win-preview-actions chat-glass" role="group" aria-label="Profile actions" style={{ width: menuWidth }}>
      <Glass/>
      {actions.map(({ id, label }, i) => <button key={id} style={{ height: rowHeight }} data-initial-focus={i === 0}
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          const step = e.key === 'ArrowUp' ? -1 : 1;
          e.currentTarget.parentElement?.querySelectorAll('button')[(i + step + actions.length) % actions.length]?.focus();
        }}
        onClick={() => { dismiss(); if (id === 'profile') open(); else find(); }}>
        {id === 'profile' ? <Info size={17}/> : <Search size={17}/>}
        {label}
      </button>)}
    </div>
  </Dialog>;
}
