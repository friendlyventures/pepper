import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

// Metro handles JSON imports and extensionless paths in the clients.
registerHooks({
  resolve(name, context, next) {
    if (['expo-sqlite', 'react', 'react-native'].includes(name)) return { url: import.meta.url, shortCircuit: true };
    if (name.endsWith('.json')) return { ...next(name, context), importAttributes: { type: 'json' } };
    return next(name.endsWith('/brand/themes') ? name + '.ts' : name, context);
  },
});
const { colorsById, themeIds } = await import('../../../packages/brand/themes.ts');
const { themeCSS } = await import('../../../packages/brand/theme.mjs');
const palette = colorsById.cayenne;

function luminance(hex) {
  assert.match(hex, /^#[\da-f]{6}$/i);
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const value = parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const [id, colors] of Object.entries(colorsById)) {
  test(id + ' message, action, status and avatar contrast', () => {
    assert.deepEqual(Object.keys(colors).sort(), Object.keys(palette).sort());
    assert.equal(luminance(colors.background) < luminance(colors.text), themeIds.dark.includes(id));
    function check(foreground, background, minimum = 4.5) {
      const a = luminance(colors[foreground]);
      const b = luminance(colors[background]);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= minimum, foreground + ' on ' + background + ' measured ' + ratio);
    }
    for (const fill of ['background', 'panel', 'surface', 'selection']) {
      for (const role of ['text', 'muted', 'primary', 'warning', 'error']) check(role, fill);
    }
    for (const fill of ['primary', 'primaryHover']) check('onPrimary', fill);
    for (const fill of ['outgoing', 'surface']) check('primaryHover', fill);
    for (const role of ['onOutgoing', 'outgoingNote', 'error']) check(role, 'outgoing');
    for (const role of Object.keys(palette).filter(key => key.startsWith('avatar'))) check('text', role);
    for (const fill of ['background', 'panel']) check('online', fill);
    for (const fill of ['onlineRing', 'surface', 'selection']) check('online', fill, 3);
  });
}

const db = new DatabaseSync(':memory:');
let device = 'light';
export const useSyncExternalStore = (_, read) => read();
export const useColorScheme = () => device;
export const Appearance = { setColorScheme() {} };
export const openDatabaseSync = () => ({
  execSync: sql => db.exec(sql),
  getFirstSync: sql => db.prepare(sql).get() ?? null,
  runSync: (sql, ...args) => db.prepare(sql).run(...args),
  withTransactionSync(work) {
    db.exec('BEGIN');
    try { work(); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  },
});

test('new installations follow the system and explicit classic choices survive restart', async () => {
  const { useAppearance: fresh } = await import('../appearance.ts?fresh');
  assert.equal(fresh().mode, 'system');
  assert.equal(fresh().active, 'cayenne');
  device = 'dark';
  assert.equal(fresh().active, 'ember');
  fresh().setMode('light');
  const { useAppearance: saved } = await import('../appearance.ts?saved');
  assert.equal(saved().active, 'cayenne');
  assert.equal(saved().dark, 'ember');
  saved().choose('latte');
  saved().choose('mocha');
  const { useAppearance: classic } = await import('../appearance.ts?classic');
  assert.equal(classic().light, 'latte');
  assert.equal(classic().active, 'mocha');
  device = 'light';
  db.exec('DROP TABLE appearance; DROP TABLE appearance_palette;');
});

test('legacy settings upgrade, preserve both choices through restarts and remain readable after downgrade', async t => {
  t.after(() => db.close());
  db.exec(`CREATE TABLE appearance (slot INTEGER PRIMARY KEY, mode TEXT, dark TEXT CHECK(dark IN ('mocha','dracula')));
    INSERT INTO appearance VALUES (1, 'system', 'dracula');`);
  const { useAppearance: read } = await import('../appearance.ts?upgrade');
  assert.equal(read().active, 'cayenne');
  assert.equal(read().dark, 'dracula');
  read().choose('solarizedLight');
  read().choose('oneDark');
  assert.equal(read().active, 'oneDark');
  read().endPreview();
  assert.equal(read().active, 'solarizedLight');
  device = 'dark';
  const { useAppearance: restarted } = await import('../appearance.ts?restart');
  assert.equal(restarted().active, 'oneDark');
  assert.equal(restarted().light, 'solarizedLight');
  assert.equal(db.prepare('SELECT dark FROM appearance').get().dark, 'mocha');
  db.exec("INSERT OR REPLACE INTO appearance VALUES (1, 'dark', 'dracula')");
  const { useAppearance: restored } = await import('../appearance.ts?restore');
  assert.equal(restored().active, 'dracula');
  restored().choose('githubLight');
  assert.equal(restored().mode, 'light');
  restored().setMode('dark');
  assert.equal(restored().active, 'dracula');
  db.exec(`UPDATE appearance_palette SET light = 'unknown';
    CREATE TRIGGER reject_save BEFORE INSERT ON appearance_palette BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  const { useAppearance: recovered } = await import('../appearance.ts?recover');
  assert.equal(recovered().light, 'cayenne');
  assert.equal(recovered().active, 'dracula');
  assert.throws(() => recovered().choose('gruvbox'), /write failed/);
  assert.equal(recovered().active, 'dracula');
  assert.equal(db.prepare('SELECT dark FROM appearance').get().dark, 'dracula');
});

test('screens use palette roles and generated CSS stays in sync', () => {
  const root = new URL('../../', import.meta.url);
  const read = path => readFileSync(new URL(path, root), 'utf8');
  const rejectLiteral = (source, path) => assert.doesNotMatch(source, /#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i, path);
  for (const path of ['setup/style.css', 'web/style.css']) {
    const css = read(path);
    assert.ok(css.startsWith(themeCSS), 'Run node scripts/build-theme.mjs');
    rejectLiteral(css.slice(themeCSS.length), path);
  }
  rejectLiteral(read('backend/src/contact.js'), 'contact page');
  for (const dir of ['mobile/screens/', 'mobile/src/app/']) {
    for (const name of readdirSync(new URL(dir, root), { recursive: true })) {
      if (/\.tsx?$/.test(name)) rejectLiteral(read(dir + name), dir + name);
    }
  }
  const splash = JSON.parse(read('mobile/app.json')).expo.plugins.find(([name]) => name === 'expo-splash-screen')[1];
  assert.equal(splash.backgroundColor, colorsById.cayenne.background);
  assert.equal(splash.dark.backgroundColor, colorsById.ember.background);
});
