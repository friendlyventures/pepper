import { useLayoutEffect, useRef } from 'react';
import { Maximize, PictureInPicture2 } from 'lucide-react';
import type { CallDisplay } from '../../shared/useCalls';
import { callWindowGrace, callWindowSize } from '../../shared/callWindow';
import { callWindow } from './shell';

export function useCallWindow({ call, calls }: CallDisplay) {
  const { id, minimized } = call;
  useLayoutEffect(() => {
    if (!minimized || !callWindow) return;
    const unsubscribe = callWindow.onClose(closed => {
      if (closed === id) calls.minimize(id, false);
    });
    return unsubscribe;
  }, [id, minimized, calls]);
  useLayoutEffect(() => {
    // Returning from the strip hands the scene back to the main surface.
    if (!minimized) void callWindow?.close(id);
  }, [id, minimized]);
}

export function CallWindowButtons({ call, calls }: CallDisplay) {
  const busy = useRef(false);
  const visual = call.visual;
  if (!callWindow || !visual?.ready || visual.remote === 'off' ||
      calls.current?.id !== call.id || call.phase !== 'active' || visual.pending) return null;
  async function open(fullscreen: boolean) {
    if (busy.current) return;
    busy.current = true;
    const size = callWindowSize(visual?.remoteWidth, visual?.remoteHeight);
    if (await callWindow?.open(call.id, { ...size, fullscreen, grace: callWindowGrace }))
      calls.minimize(call.id, true);
    busy.current = false;
  }
  return <div className="call-window-buttons">
    <button aria-label="Open in new window" title="Open in new window" onClick={() => void open(false)}>
      <PictureInPicture2 size={18}/>
    </button>
    <button aria-label="Full screen" title="Full screen" onClick={() => void open(true)}>
      <Maximize size={18}/>
    </button>
  </div>;
}
