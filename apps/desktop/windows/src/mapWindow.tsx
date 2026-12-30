import { createRoot } from 'react-dom/client';
import { colorsById, isDarkTheme } from '../../../../packages/brand/themes';
import { MapSurface, type MapScene } from './MapSurface';
import type { MapCamera } from './LocationMap';
import './app.css';
import './location.css';

interface Bridge {
  start(listener: (scene: MapScene, camera?: MapCamera) => void): void;
  openExternal(): Promise<boolean>;
}

const bridge = (window as unknown as { pepperMap: Bridge }).pepperMap;
const root = createRoot(document.getElementById('root')!);
async function external() {
  if (!await bridge.openExternal()) throw new Error('Map is no longer available');
}
let photo: MapScene['photo'];
bridge.start((scene, camera) => {
  if (scene.photo !== undefined) photo = scene.photo;
  const style = document.documentElement.style;
  style.colorScheme = isDarkTheme(scene.active) ? 'dark' : 'light';
  for (const [key, value] of Object.entries(colorsById[scene.active])) style.setProperty('--' + key, value);
  root.render(<main className="win-location-viewer win-location-window" aria-label={scene.title}>
    <MapSurface scene={{ ...scene, photo }} camera={camera} close={() => window.close()} external={external}/>
  </main>);
});
