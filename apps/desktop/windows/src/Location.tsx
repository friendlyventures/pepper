import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { locationMapsUrl, type SharedLocation } from '../../../mobile/location';
import type { Message } from '../../../mobile/model';
import { locationCardSize, locationMapSize, locationWindowSize, OpenLocation, useLocationDetails, type LocationSession } from '../../shared/useLocationViewer';
import { avatarSwatch } from '../../shared/avatar';
import { useAppearance } from '../../../mobile/appearance';
import { Fallback, LocationMap, type MapCamera } from './LocationMap';
import { MapSurface } from './MapSurface';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';
import { mapWindow, openExternal } from './shell';
import './location.css';

export const MapPreviewsEnabled = createContext(false);

// Only a settled, visible card needs MapKit. Release its browsing context
// as soon as it scrolls away, the conversation is covered or the app hides.
export function LocationPreview({ point }: { point: SharedLocation }) {
  const { active } = useAppearance();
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
    {enabled && visible ? <LocationMap point={point} active={active}/> : <Fallback point={point}/>}
  </div>;
}

export function LocationCard({ message, point }: { message: Message; point: SharedLocation }) {
  const open = useContext(OpenLocation);
  const { title, subtitle, countdown, person, coordinates } = useLocationDetails(point, message.sender);
  return <div className="chat-location-card" style={{ width: locationCardSize.width }}>
    <LocationPreview point={point}/>
    {!!point.expiresAt && <span className="chat-location-title">
      {person && <Avatar person={person} size={22}/>}
      <strong>{title}</strong>{countdown && <small>{countdown}</small>}
    </span>}
    <button type="button" className="chat-location" aria-haspopup="dialog"
      aria-label={[title, countdown, subtitle, point.expiresAt && coordinates, 'View map'].filter(Boolean).join(', ')}
      onClick={() => open(message)}/>
  </div>;
}

function size() {
  return locationMapSize(window.innerWidth, window.innerHeight - 32);
}

function useMapScene({ point, sender }: LocationSession) {
  const { active } = useAppearance();
  const { person, title, countdown, coordinates, subtitle } = useLocationDetails(point, sender);
  const { latitude, longitude, accuracy, timestamp, expiresAt, stoppedAt } = point;
  const name = person?.name;
  const swatch = person && avatarSwatch(person.id);
  const photo = person?.deleted ? undefined : person?.photo;
  return useMemo(() => ({
    point: { latitude, longitude, accuracy, timestamp, expiresAt, stoppedAt },
    title, countdown, coordinates, subtitle, active, name, swatch, photo,
  }), [latitude, longitude, accuracy, timestamp, expiresAt, stoppedAt, title, countdown, coordinates, subtitle, active, name, swatch, photo]);
}

export function DetachedLocation({ session, focus, close }: {
  session: LocationSession; focus: number; close: (token: number) => void;
}) {
  const { token } = session;
  const scene = useMapScene(session);
  const focused = useRef(focus);
  const lastPhoto = useRef<string>(undefined);
  useLayoutEffect(() => {
    const stop = mapWindow?.onClose(close);
    return () => {
      stop?.();
      mapWindow?.close(token);
    };
  }, [token, close]);
  useLayoutEffect(() => {
    // A live countdown can tick every second. Omit unchanged photo bytes.
    const { photo, ...details } = scene;
    mapWindow?.update(token, photo === lastPhoto.current ? details : { ...details, photo: photo ?? null });
    lastPhoto.current = photo;
    if (focused.current !== focus) {
      focused.current = focus;
      mapWindow?.focus(token);
    }
  }, [token, scene, focus]);
  return null;
}

export function LocationViewer({ session, close, detach }: {
  session: LocationSession; close: () => void; detach: () => void;
}) {
  const [bounds, resize] = useState(size);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  const detachButton = useRef<HTMLButtonElement>(null);
  const camera = useRef<MapCamera>(undefined);
  const pending = useRef(false);
  const scene = useMapScene(session);
  const { token, point } = session;
  useLayoutEffect(() => {
    const measure = () => resize(size());
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      if (pending.current) mapWindow?.close(token);
      pending.current = false;
    };
  }, [token]);
  async function launch() {
    if (!mapWindow || pending.current) return;
    setOpening(true);
    setError(undefined);
    pending.current = true;
    const ready = await mapWindow.open(token, locationWindowSize, camera.current).catch(() => false);
    if (!pending.current) return;
    pending.current = false;
    if (ready) detach();
    else {
      setOpening(false);
      setError('Couldn’t open a new window.');
    }
  }
  return <Dialog className="win-location-viewer" style={{ width: bounds.width }} dismiss={close} aria-label={scene.title}>
    <button type="button" className="win-map-close" data-initial-focus aria-label="Close map" onClick={close}><X size={17}/></button>
    <button type="button" className="win-map-close win-map-detach" title="Open in new window" aria-label="Open in new window"
      ref={detachButton} aria-disabled={opening} onClick={event => { if (event.isTrusted) void launch(); }}><ExternalLink size={17}/></button>
    <MapSurface scene={scene} bounds={bounds} close={close} previous={detachButton}
      track={view => { camera.current = view; }} error={error} external={() => openExternal(locationMapsUrl(point, 'apple'))}/>
  </Dialog>;
}
