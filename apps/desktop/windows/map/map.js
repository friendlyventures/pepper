'use strict';

// The map lives on a separate HTTPS origin with no Electron bridge.
const appOrigin = 'pepper-app://local';
const nonce = document.currentScript.nonce;
const viewport = document.getElementById('map');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let scene;
let map;
let pin;
let failed = false;

function send(type, extra) {
  window.parent.postMessage({ type, ...extra }, appOrigin);
}

function fail() {
  if (failed) return;
  failed = true;
  send('error');
}

function valid(data) {
  return data?.type === 'scene' && Number.isFinite(data.latitude) && Math.abs(data.latitude) <= 90 &&
    Number.isFinite(data.longitude) && Math.abs(data.longitude) <= 180 &&
    Number.isSafeInteger(data.revision) && data.revision >= 0 && typeof data.dark === 'boolean' &&
    typeof data.color === 'string' && /^#[0-9a-f]{6}$/i.test(data.color);
}

function coordinate() {
  return new mapkit.Coordinate(scene.latitude, scene.longitude);
}

// Only interactive map windows opt in. Never include the viewport in a
// request URL. Older hosts and existing embedded previews send no flag.
function cameraChanged() {
  // MapKit's camera distance determines the horizontal span. Carry the
  // distance per CSS pixel so a wider window shows more at the same scale.
  if (!scene.trackCamera || !innerWidth) return;
  const { latitude, longitude } = map.center;
  send('camera', { latitude, longitude, distance: map.cameraDistance / innerWidth });
}

function createMap() {
  if (map || failed) return;
  // A cached SDK can initialize before Electron lays out the new frame.
  if (!innerWidth || !innerHeight) {
    window.addEventListener('resize', createMap, { once: true });
    return;
  }
  try {
    const center = coordinate();
    map = new mapkit.Map(viewport, {
      region: new mapkit.CoordinateRegion(center, new mapkit.CoordinateSpan(0.008, 0.008)),
      colorScheme: scene.dark ? mapkit.ColorScheme.Dark : mapkit.ColorScheme.Light,
      tintColor: scene.color,
      showsZoomControl: true,
      showsMapTypeControl: false,
      showsUserLocationControl: false,
      showsUserLocation: false,
      isRotationEnabled: false,
    });
    pin = new mapkit.MarkerAnnotation(center, {
      color: scene.color,
      accessibilityLabel: 'Shared location',
      displayPriority: mapkit.AnnotationDisplayPriority.Required,
      calloutEnabled: false,
    });
    map.addAnnotation(pin);
    const view = scene.camera;
    if (view && Number.isFinite(view.latitude) && Math.abs(view.latitude) <= 90 &&
        Number.isFinite(view.longitude) && Math.abs(view.longitude) <= 180 &&
        Number.isFinite(view.distance) && view.distance > 0 && view.distance <= 1e9) {
      map.center = new mapkit.Coordinate(view.latitude, view.longitude);
      map.cameraDistance = view.distance * innerWidth;
    }
    if (scene.trackCamera) {
      map.addEventListener('region-change-end', cameraChanged);
      cameraChanged();
    }
    send('rendered');
  } catch {
    fail();
  }
}

function load() {
  const script = document.createElement('script');
  script.src = 'https://cdn.apple-mapkit.com/mk/6/mapkit.js';
  script.crossOrigin = 'anonymous';
  script.nonce = nonce;
  script.onerror = fail;
  script.onload = () => {
    try {
      mapkit.addEventListener('error', fail);
      mapkit.addEventListener('configuration-change', createMap);
      mapkit.init({ authorizationCallback: done => done('__MAPKIT_TOKEN__') });
    } catch {
      fail();
    }
  };
  document.head.appendChild(script);
}

function centerPin() {
  map.setCenterAnimated(pin.coordinate, !reduceMotion.matches);
}

window.addEventListener('message', event => {
  if (failed || event.origin !== appOrigin || event.source !== window.parent || !valid(event.data)) return;
  const previous = scene;
  scene = event.data;
  if (!previous) return load();
  // Keep only the latest fix while MapKit is starting.
  if (!map) return;
  if (previous.dark !== scene.dark) map.colorScheme = scene.dark ? mapkit.ColorScheme.Dark : mapkit.ColorScheme.Light;
  if (previous.color !== scene.color) pin.color = map.tintColor = scene.color;
  const moved = previous.latitude !== scene.latitude || previous.longitude !== scene.longitude;
  const recenter = previous.revision !== scene.revision;
  if (!moved && !recenter) return;
  // Match the Mac viewer. A user exploring away from the pin keeps their camera.
  const old = map.convertCoordinateToPointOnPage(pin.coordinate);
  const following = Math.hypot(old.x - innerWidth / 2, old.y - innerHeight / 2) < 3;
  if (moved) pin.coordinate = coordinate();
  if (recenter || following) centerPin();
});

function atEdge(backward) {
  const items = Array.from(document.querySelectorAll('a[href], button, [tabindex]'))
    .filter(element => element instanceof HTMLElement && element.tabIndex >= 0 &&
      !element.matches(':disabled') && element.getClientRects().length);
  return document.activeElement === items.at(backward ? 0 : -1);
}

window.addEventListener('keydown', event => {
  if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
  if (event.key === 'Escape') send('close');
  else if (event.key === 'Tab' && atEdge(event.shiftKey)) send('focus', { backward: event.shiftKey });
  else if (map && event.target === viewport) {
    const center = new DOMPoint(innerWidth / 2, innerHeight / 2);
    switch (event.key) {
      case 'ArrowLeft': center.x -= 64; break;
      case 'ArrowRight': center.x += 64; break;
      case 'ArrowUp': center.y -= 64; break;
      case 'ArrowDown': center.y += 64; break;
      case '+': case '=': map.cameraDistance /= 2; break;
      case '-': map.cameraDistance *= 2; break;
      case 'Home': centerPin(); break;
      default: return;
    }
    if (event.key.startsWith('Arrow')) map.center = map.convertPointOnPageToCoordinate(center);
  } else return;
  event.preventDefault();
  event.stopPropagation();
}, true);

if (window.parent !== window) send('ready');
