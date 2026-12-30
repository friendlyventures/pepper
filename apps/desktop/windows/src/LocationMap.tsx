import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { colorsById, isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { locationCoordinates, type SharedLocation } from '../../../mobile/location';
import { locationCardSize } from '../../shared/useLocationViewer';

const mapOrigin = 'https://maps.peppermessenger.com';

export const MapPreviewsEnabled = createContext(false);

// Only a settled, visible card needs MapKit. Release its browsing context
// as soon as it scrolls away, the conversation is covered or the app hides.
export function LocationPreview({ point }: { point: SharedLocation }) {
  const enabled = useContext(MapPreviewsEnabled);
  const art = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let intersecting = false;
    let timer: number | undefined;
    function sync() {
      window.clearTimeout(timer);
      if (!intersecting || !navigator.onLine || document.hidden || document.documentElement.hasAttribute('data-window-hidden')) {
        setVisible(false);
      } else {
        timer = window.setTimeout(() => setVisible(true), 160);
      }
    }
    const observer = new IntersectionObserver(entries => {
      intersecting = entries[entries.length - 1].intersectionRatio >= 0.25;
      sync();
    }, { threshold: 0.25 });
    observer.observe(art.current!);
    const events = new AbortController();
    const { signal } = events;
    window.addEventListener('online', sync, { signal });
    window.addEventListener('offline', sync, { signal });
    document.addEventListener('visibilitychange', sync, { signal });
    document.addEventListener('pepper-window-visibility', sync, { signal });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      events.abort();
      setVisible(false);
    };
  }, [enabled]);
  return <div ref={art} className="chat-location-art" aria-hidden style={{ height: locationCardSize.height }}>
    {enabled && visible ? <LocationMap point={point}/> : <Fallback point={point}/>}
  </div>;
}

function Fallback({ point, viewer = false }: { point: SharedLocation; viewer?: boolean }) {
  return <div className="win-location-placeholder">
    <MapPin size={28}/>
    {!viewer && <small>{locationCoordinates(point)}</small>}
  </div>;
}

type ViewerProps = {
  width: number;
  height: number;
  revision: number;
  close: () => void;
  leaveMap: (backward: boolean) => void;
};

export function LocationMap({ point, viewer }: { point: SharedLocation; viewer?: ViewerProps }) {
  const { latitude, longitude } = point;
  const revision = viewer?.revision;
  const previewRevision = useRef(0);
  const { active } = useAppearance();
  const frame = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'rendered' | 'error'>('loading');
  const connected = phase === 'ready' || phase === 'rendered';

  // The only data crossing into the isolated map are the pin and its appearance.
  // Keep the URL constant across live fixes. Let the interactive viewer
  // retain its camera while previews always recenter, even mid-animation.
  const receive = useEffectEvent((event: MessageEvent) => {
    const source = frame.current?.contentWindow;
    if (!source || event.source !== source || event.origin !== mapOrigin) return;
    switch (event.data?.type) {
      case 'ready': setPhase('ready'); break;
      case 'rendered': if (connected) setPhase('rendered'); break;
      case 'error':
        if (document.activeElement === frame.current) viewer?.leaveMap(true);
        setPhase('error');
        break;
      case 'close': viewer?.close(); break;
      case 'focus':
        if (document.activeElement === frame.current && typeof event.data.backward === 'boolean') {
          viewer?.leaveMap(event.data.backward);
        }
        break;
    }
  });
  useLayoutEffect(() => {
    const listen = (event: MessageEvent) => receive(event);
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);
  useEffect(() => {
    if (connected) frame.current?.contentWindow?.postMessage({
      type: 'scene', latitude, longitude, revision: revision ?? ++previewRevision.current,
      dark: isDarkTheme(active), color: colorsById[active].primary,
    }, mapOrigin);
  }, [connected, latitude, longitude, revision, active]);

  // A failed cross-origin navigation can fire load with no usable document.
  // Require an explicit acknowledgement rather than exposing a browser error page.
  useEffect(() => {
    if (phase === 'rendered' || phase === 'error') return;
    const fail = () => setPhase('error');
    const timer = window.setTimeout(fail, 15_000);
    window.addEventListener('offline', fail);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('offline', fail);
    };
  }, [phase]);

  return <div className="win-location-map" style={viewer && { width: viewer.width, height: viewer.height }}>
    {phase !== 'error' && <iframe ref={frame} title="Apple Maps" src={mapOrigin + '/'}
      sandbox={viewer ? 'allow-scripts allow-same-origin allow-popups' : 'allow-scripts allow-same-origin'}
      referrerPolicy="no-referrer" inert={!viewer || phase !== 'rendered'} />}
    {phase !== 'rendered' && <Fallback point={point} viewer={!!viewer}/>}
    {viewer && phase !== 'rendered' && <div className="win-location-status">
      {phase === 'error'
        ? <button type="button" onClick={() => { viewer.leaveMap(true); setPhase('loading'); }}>Map unavailable · Retry</button>
        : <span role="status">Loading map…</span>}
    </div>}
  </div>;
}
