'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const origin = 'pepper-app://local';
const scene = { type: 'scene', latitude: 51, longitude: -0.1, color: '#7022CD', dark: false, revision: 0 };

// Exercise the actual frame protocol without contacting Apple or requiring a Maps token.
function frame() {
  const messages = [], scripts = [];
  const parent = { postMessage({ type }, target) { assert.equal(target, origin); messages.push(type); } };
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
    Map: class {
      constructor(_, options) { map = this; this.center = options.region.center; }
      addAnnotation(pin) { this.pin = pin; }
      convertCoordinateToPointOnPage(point) { return { x: this.center === point ? 150 : 60, y: 100 }; }
      setCenterAnimated(center) { this.center = center; }
    },
  });
  vm.runInNewContext(fs.readFileSync(require.resolve('../map/map.js'), 'utf8'), {
    window, document, mapkit, innerWidth: 300, innerHeight: 200, matchMedia: () => ({ matches: false }),
  });
  return {
    scripts, messages, parent, get map() { return map; },
    post(data, sender = {}) {
      window.dispatchEvent(Object.assign(new Event('message'), { origin, source: parent, data }, sender));
    },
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
