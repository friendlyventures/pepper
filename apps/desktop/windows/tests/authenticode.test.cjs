'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { releaseMode } = require('../scripts/prepare-release.cjs');

test('Windows release preparation requires an explicit beta or publisher-signed artifact', () => {
  assert.throws(() => releaseMode(), /Choose --beta or --publisher-signed/);
  assert.throws(() => releaseMode('--other'), /Choose --beta or --publisher-signed/);
  assert.equal(releaseMode('--beta').artifact, 'windows-x64');
  assert.match(releaseMode('--beta').title, /unsigned beta/);
  assert.match(releaseMode('--beta').notice, /Unsigned beta installer/);
  assert.equal(releaseMode('--publisher-signed').artifact, 'windows-release-ready');
  assert.equal(releaseMode('--publisher-signed').notice, '');
});

test('release gate rejects an unsigned installer on Windows', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pepper-authenticode-'));
  try {
    const file = path.join(dir, 'Pepper-Setup-0.0.0-x64.exe');
    writeFileSync(file, Buffer.from('MZunsigned test installer'));
    const script = path.join(__dirname, '../scripts/verify-authenticode.ps1');
    const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', script, '-Executable', file],
      { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 1, result.error?.message ?? result.stdout);
    assert.match(result.stderr, /no valid trusted Authenticode signature/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publisher organization is read from the encoded O attribute, not CN or OU text',
  { skip: process.platform !== 'win32' }, () => {
    // X.500 Name: SEQUENCE of one-attribute RDN SETs. These bytes are generated
    // independently of the PowerShell parser used by the release gate.
    const tlv = (tag, value) => {
      assert.ok(value.length < 128);
      return Buffer.concat([Buffer.from([tag, value.length]), value]);
    };
    const attribute = (oid, value) => tlv(0x31, tlv(0x30, Buffer.concat([
      tlv(0x06, Buffer.from([0x55, 0x04, oid])),
      tlv(0x0c, Buffer.from(value, 'utf8')),
    ])));
    const subject = (...attributes) => tlv(0x30, Buffer.concat(attributes)).toString('hex');
    const cn = value => attribute(0x03, value);
    const o = value => attribute(0x0a, value);
    const ou = value => attribute(0x0b, value);
    const script = path.join(__dirname, '../scripts/assert-publisher-organization.ps1').replaceAll("'", "''");
    const cases = [
      ['actual organization', subject(cn('Pepper'), o('Friendly Ventures LLC')), 0],
      ['spoofed CN', subject(cn('Acme, O=Friendly Ventures LLC'), o('Acme Corp')), 1],
      ['spoofed OU', subject(ou('Ops, O=Friendly Ventures LLC'), o('Acme Corp')), 1],
      ['missing organization', subject(cn('Friendly Ventures LLC')), 1],
      ['multiple organizations', subject(o('Friendly Ventures LLC'), o('Acme Corp')), 1],
      ['case-changed organization', subject(o('friendly ventures llc')), 1],
    ];
    for (const [label, der, expected] of cases) {
      const command = `$ErrorActionPreference = 'Stop'; . '${script}'; ` +
        `Assert-PepperPublisherOrganization -SubjectNameDer ([Convert]::FromHexString('${der}'))`;
      const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
        { encoding: 'utf8', timeout: 30_000 });
      assert.equal(result.status, expected, `${label}: ${result.error?.message ?? result.stderr}`);
    }
  });
