import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { colorsById, isDarkTheme, type ThemeId } from '../../../../packages/brand/themes';
import { locationCoordinates, type SharedLocation } from '../../../mobile/location';

const mapOrigin = 'https://maps.peppermessenger.com';

export function Fallback({ point, viewer = false }: { point: SharedLocation; viewer?: boolean }) {
  return <div className="win-location-placeholder">
    <MapPin size={28}/>
    {!viewer && <small>{locationCoordinates(point)}</small>}
  </div>;
}

export type MapCamera = { latitude: number; longitude: number; distance: number };

type ViewerProps = {
  bounds?: { width: number; height: number };
  camera?: MapCamera;
  track?: (camera: MapCamera) => void;
  revision: number;
  close: () => void;
  leaveMap: (backward: boolean) => void;
};

export function LocationMap({ point, viewer, active }: { point: SharedLocation; viewer?: ViewerProps; active: ThemeId }) {
  const { latitude, longitude } = point;
  const revision = viewer?.revision;
  const previewRevision = useRef(0);
  const trackCamera = !!viewer?.track, camera = viewer?.camera;
  const frame = useRef<HTMLIFrameElement>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'rendered' | 'error'>('loading');
  const connected = phase === 'ready' || phase === 'rendered';

  // The only data crossing into the isolated map are the pin, its appearance and its camera.
  // Keep the URL constant across live fixes. Let the interactive viewer
  // retain its camera while previews always recenter, even mid-animation.
  const receive = useEffectEvent((event: MessageEvent) => {
    const source = frame.current?.contentWindow;
    if (!source || event.source !== source || event.origin !== mapOrigin) return;
    switch (event.data?.type) {
      case 'camera': {
        const { latitude, longitude, distance } = event.data;
        if (Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
            Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
            Number.isFinite(distance) && distance > 0 && distance <= 1e9)
          viewer?.track?.({ latitude, longitude, distance });
        break;
      }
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
      ...(trackCamera && { trackCamera }), ...(camera && { camera }),
      dark: isDarkTheme(active), color: colorsById[active].primary,
    }, mapOrigin);
  }, [connected, latitude, longitude, revision, active, trackCamera, camera]);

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

  return <div className="win-location-map" style={viewer?.bounds}>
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
