import { useRef, useState, type RefObject } from 'react';
import { LocateFixed, MapPin } from 'lucide-react';
import type { ThemeId } from '../../../../packages/brand/themes';
import { Initials } from './Initials';
import { avatarUri } from '../../../mobile/avatarUri';
import type { SharedLocation } from '../../../mobile/location';
import { LocationMap, type MapCamera } from './LocationMap';

// Presentation data for the local window. Only the coordinates, camera and
// marker style ever leave the bundled document for the MapKit frame.
export type MapScene = {
  point: SharedLocation;
  active: ThemeId;
  title: string;
  subtitle: string;
  countdown: string;
  coordinates: string;
  name?: string;
  swatch?: string;
  photo?: string | null;
};

export function MapSurface({ scene, bounds, close, previous, camera, track, external, error }: {
  scene: MapScene;
  bounds?: { width: number; height: number };
  close: () => void;
  previous?: RefObject<HTMLButtonElement | null>;
  camera?: MapCamera;
  track?: (camera: MapCamera) => void;
  external: () => Promise<void>;
  error?: string;
}) {
  const { point, active, title, subtitle, coordinates, name, photo, swatch, countdown } = scene;
  const [failed, setFailed] = useState(false);
  const [revision, recenter] = useState(0);
  const centerButton = useRef<HTMLButtonElement>(null);
  const externalButton = useRef<HTMLButtonElement>(null);
  return <>
    <LocationMap point={point} active={active} viewer={{ bounds, revision, close, camera, track,
      leaveMap: backward => (backward ? previous ?? externalButton : centerButton).current?.focus() }} />
    <footer>
      <div className="win-map-detail">
        {photo ? <img className="win-avatar" width={36} height={36} alt="" src={avatarUri(photo)} draggable={false}/>
          : name && swatch ? <Initials name={name} color={swatch} size={36}/>
          : <span className="win-map-pin"><MapPin size={20}/></span>}
        <div>
          <strong>{name || title}</strong>
          {!!point.expiresAt && <small>{countdown ? title + ' · ' + countdown : title}</small>}
          {!!point.expiresAt && <small>{subtitle}</small>}
          <small className="win-map-coordinates">{coordinates}</small>
        </div>
        <button type="button" title="Center on pin" aria-label="Center on pin" ref={centerButton} onClick={() => recenter(n => n + 1)}>
          <LocateFixed size={18}/>
        </button>
      </div>
      {(error || failed) && <small role="alert">{error || 'Couldn’t open Maps.'}</small>}
      <button type="button" ref={externalButton} onClick={() => {
        setFailed(false);
        void external().catch(() => setFailed(true));
      }}>Open in Maps</button>
    </footer>
  </>;
}
