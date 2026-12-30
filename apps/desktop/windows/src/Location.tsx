import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { LocateFixed, MapPin, X } from 'lucide-react';
import { locationMapsUrl, type SharedLocation } from '../../../mobile/location';
import type { Message } from '../../../mobile/model';
import { locationCardSize, locationMapSize, OpenLocation, useLocationDetails } from '../../shared/useLocationViewer';
import { LocationMap, LocationPreview } from './LocationMap';
import { Avatar } from './Avatar';
import { Dialog } from './Dialog';
import { openExternal } from './shell';
import './location.css';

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

export function LocationViewer({ point, close, sender }: { point: SharedLocation; close: () => void; sender?: string }) {
  const [bounds, resize] = useState(size);
  const [failed, setFailed] = useState(false);
  const [revision, recenter] = useState(0);
  const closeButton = useRef<HTMLButtonElement>(null);
  const centerButton = useRef<HTMLButtonElement>(null);
  const { title, coordinates, subtitle, countdown, person } = useLocationDetails(point, sender);
  useLayoutEffect(() => {
    const measure = () => resize(size());
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return <Dialog className="win-location-viewer" style={{ width: bounds.width }} dismiss={close} aria-label={title}>
    <button type="button" className="win-map-close" ref={closeButton} data-initial-focus aria-label="Close map" onClick={close}><X size={17}/></button>
    <LocationMap point={point} viewer={{ ...bounds, revision, close,
      leaveMap: backward => (backward ? closeButton : centerButton).current?.focus() }} />
    <footer>
      <div className="win-map-detail">
        {person ? <Avatar person={person} size={36}/> : <span className="win-map-pin"><MapPin size={20}/></span>}
        <div>
          <strong>{person?.name || title}</strong>
          {!!point.expiresAt && <small>{countdown ? title + ' · ' + countdown : title}</small>}
          {!!point.expiresAt && <small>{subtitle}</small>}
          <small className="win-map-coordinates">{coordinates}</small>
        </div>
        <button type="button" title="Center on pin" aria-label="Center on pin" ref={centerButton} onClick={() => recenter(n => n + 1)}>
          <LocateFixed size={18}/>
        </button>
      </div>
      {failed && <small role="alert">Couldn’t open Maps.</small>}
      <button type="button" onClick={() => {
        setFailed(false);
        void openExternal(locationMapsUrl(point, 'apple')).catch(() => setFailed(true));
      }}>Open in Maps</button>
    </footer>
  </Dialog>;
}
