'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const origin = 'pepper-app://local';
const scene = { type: 'scene', latitude: 51, longitude: -0.1, color: '#7022CD', dark: false, revision: 0 };

// Exercise the actual frame protocol without contacting Apple or requiring a Maps token.
function frame(innerWidth = 300) {
  const messages = [], scripts = [], cameras = [];
  const parent = { postMessage(data, target) {
    assert.equal(target, origin);
    messages.push(data.type);
    if (data.type === 'camera') cameras.push(data);
  } };
  const window = new EventTarget();
  window.parent = parent;
  const document = {
    currentScript: { nonce: 'test' }, getElementById() { return {}; },
    createElement() { return {}; }, head: { appendChild(script) { scripts.push(script); } },
  };
  let map;
  const mapkit = Object.assign(new EventTarget(), {
    init() {}, ColorScheme: { Dark: 'dark', Light: 'light' }, AnnotationDisplayPriority: { Required: 1000 },
    Coordinate: class { constructor(latitude, longitude) { Object.assign(this, { latitude, longitude }); } },
    CoordinateRegion: class { constructor(center) { this.center = center; } },
    CoordinateSpan: class {},
    MarkerAnnotation: class { constructor(coordinate, options) { Object.assign(this, { coordinate }, options); } },
    Map: class extends EventTarget {
      constructor(_, options) { super(); map = this; this.center = options.region.center; this.cameraDistance = 500; }
      addAnnotation(pin) { this.pin = pin; }
      convertCoordinateToPointOnPage(point) { return { x: this.center === point ? 150 : 60, y: 100 }; }
      setCenterAnimated(center) { this.center = center; }
    },
  });
  const context = { window, document, mapkit, innerWidth, innerHeight: 200, matchMedia: () => ({ matches: false }) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../map/map.js'), 'utf8'), context);
  return {
    scripts, messages, cameras, parent, get map() { return map; },
    post(data, sender = {}) {
      window.dispatchEvent(Object.assign(new Event('message'), { origin, source: parent, data }, sender));
    },
    resize(width) { context.innerWidth = width; window.dispatchEvent(new Event('resize')); },
    start() { scripts[0].onload(); mapkit.dispatchEvent(new Event('configuration-change')); },
  };
}

test('only a valid fix from the embedding Pepper window starts Apple Maps', () => {
  const f = frame();
  f.post(scene, { origin: 'https://example.com' });
  f.post(scene, { source: {} });
  f.post({ ...scene, latitude: NaN });
  f.post({ ...scene, longitude: 181 });
  assert.deepEqual(f.messages, ['ready']);
  assert.equal(f.scripts.length, 0);
  f.post(scene);
  f.scripts[0].onerror();
  assert.deepEqual(f.messages, ['ready', 'error']);
});

test('live fixes track the latest pin, respect panning and resume after recenter', () => {
  const f = frame();
  f.post(scene);
  f.post({ ...scene, latitude: 52 });
  f.start();
  assert.deepEqual(f.messages, ['ready', 'rendered']);
  assert.equal(f.map.center.latitude, 52);
  f.post({ ...scene, latitude: 53 });
  assert.equal(f.map.center.latitude, 53);
  f.map.center = { latitude: 50, longitude: 0 };
  f.post({ ...scene, latitude: 54 });
  assert.equal(f.map.center.latitude, 50);
  assert.equal(f.map.pin.coordinate.latitude, 54);
  f.post({ ...scene, latitude: 54, revision: 1 });
  assert.equal(f.map.center.latitude, 54);
  assert.equal(f.scripts.length, 1);
});

test('transfer a panned view once without moving the marker or overriding later pans', () => {
  const sheet = frame();
  sheet.post({ ...scene, trackCamera: true });
  sheet.start();
  sheet.map.center = { latitude: 50, longitude: 1 };
  sheet.map.cameraDistance = 200;
  sheet.map.dispatchEvent(new Event('region-change-end'));
  const camera = sheet.cameras.at(-1);
  const detached = frame(0);
  detached.post({ ...scene, camera });
  detached.start();
  assert.equal(detached.map, undefined);
  detached.post({ ...scene, camera, latitude: 51.5 });
  detached.resize(600);
  assert.equal(detached.map.center.latitude, 50);
  assert.equal(detached.map.cameraDistance, 400);
  assert.equal(detached.map.pin.coordinate.latitude, 51.5);
  detached.map.center = { latitude: 49, longitude: 0 };
  detached.post({ ...scene, camera, latitude: 52 });
  assert.equal(detached.map.center.latitude, 49);
  assert.equal(detached.map.pin.coordinate.latitude, 52);
  assert.deepEqual(detached.cameras, []);
});
