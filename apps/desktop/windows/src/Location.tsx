import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, LocateFixed, X } from 'lucide-react';
import { locationMapsUrl, type SharedLocation } from '../../../mobile/location';
import type { Message } from '../../../mobile/model';
import { locationCardSize, locationMapSize, OpenLocation, useLocationDetails } from '../../shared/useLocationViewer';
import { LocationMap, LocationPreview } from './LocationMap';
import { Dialog } from './Dialog';
import { openExternal } from './shell';
import './location.css';

export function LocationCard({ message, point }: { message: Message; point: SharedLocation }) {
  const open = useContext(OpenLocation);
  const { title, subtitle, countdown } = useLocationDetails(point);
  return <div className="chat-location-card" style={{ width: locationCardSize.width }}>
    <LocationPreview point={point}/>
    <span className="chat-location-title"><strong>{title}</strong>{countdown && <small>{countdown}</small>}
      <ChevronRight size={13} aria-hidden />
    </span>
    <small>{subtitle}</small>
    <button type="button" className="chat-location" aria-haspopup="dialog"
      aria-label={[title, countdown, subtitle, 'View map'].filter(Boolean).join(', ')} onClick={() => open(message)}/>
  </div>;
}

function size() {
  return locationMapSize(window.innerWidth, window.innerHeight - 32);
}

export function LocationViewer({ point, close }: { point: SharedLocation; close: () => void }) {
  const [bounds, resize] = useState(size);
  const [failed, setFailed] = useState(false);
  const [revision, recenter] = useState(0);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const { title, coordinates, subtitle, countdown } = useLocationDetails(point);
  useLayoutEffect(() => {
    const measure = () => resize(size());
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return <Dialog className="win-location-viewer" style={{ width: bounds.width }} dismiss={close} aria-label={title}>
    <header>
      <div><strong>{title}</strong><small>{[subtitle, countdown].filter(Boolean).join(' · ')}</small></div>
      <button type="button" title="Center on pin" aria-label="Center on pin" onClick={() => recenter(n => n + 1)}>
        <LocateFixed size={16}/>
      </button>
      <button type="button" ref={closeButton} data-initial-focus aria-label="Close map" onClick={close}><X size={15}/></button>
    </header>
    <LocationMap point={point} viewer={{ ...bounds, revision, close,
      leaveMap: backward => (backward ? closeButton : openButton).current?.focus() }} />
    <footer>
      {!!point.expiresAt && <small>{coordinates}</small>}
      {failed && <small role="alert">Couldn’t open Maps.</small>}
      <button type="button" ref={openButton} onClick={() => {
        setFailed(false);
        void openExternal(locationMapsUrl(point, 'apple')).catch(() => setFailed(true));
      }}>Open in Maps</button>
    </footer>
  </Dialog>;
}
