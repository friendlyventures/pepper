// Run from a reviewed, clean checkout on the signing machine. Keep the
// production signing key off the CI runner, the source tree and GitHub.
const { execFileSync } = require('node:child_process')
const { createHash, createPrivateKey } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises')
const { homedir, tmpdir } = require('node:os')
const path = require('node:path')
const { releaseKey, installerName, versionNumber } = require('../electron/update-manifest.cjs')
const { signUpdate } = require('./sign-update.cjs')
const { version } = require('../package.json')

const source = 'friendlyventures/pepper'
const target = 'friendlyventures/pepper-windows'
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

function releaseMode(value) {
  if (value === '--beta') return { artifact: 'windows-x64', title: ' (unsigned beta)',
    notice: '> **Unsigned beta installer.** Windows may warn about an unknown publisher. Compare the SHA-256 checksum to detect a mismatched download; a checksum from the same release does not authenticate the publisher. Subsequent in-app updates require the signed Pepper manifest and installer digest.\n\n' }
  if (value === '--publisher-signed') return { artifact: 'windows-release-ready', title: '', notice: '' }
  throw new Error('Choose --beta or --publisher-signed explicitly')
}

async function main() {
  const [mode, run, notes] = process.argv.slice(2)
  const selected = releaseMode(mode)
  if (!/^\d+$/.test(run) || !notes || process.argv.length !== 5) {
    throw new Error('Usage: node scripts/prepare-release.cjs (--beta|--publisher-signed) RUN_ID NOTES_FILE')
  }
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Uncommitted changes')
  const result = JSON.parse(gh('api', 'repos/' + source + '/actions/runs/' + run))
  if (result.path !== '.github/workflows/windows.yml' || result.event !== 'workflow_dispatch' ||
      result.head_branch !== 'main' || result.conclusion !== 'success' || result.head_sha !== git('rev-parse', 'HEAD')) {
    throw new Error('Use a successful Windows build matching the current main commit')
  }
  // The public repository also contains unrelated channels with their own tag prefixes.
  const tags = gh('api', '--paginate', 'repos/' + target + '/releases?per_page=100', '--jq', '.[].tag_name').split('\n')
  if (tags.some(tag => /^v\d+\.\d+\.\d+$/.test(tag) && versionNumber(tag.slice(1)) >= versionNumber(version))) {
    throw new Error('Increment the Windows version before building')
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'pepper-release-'))
  try {
    // The signed-publisher artifact exists only after the Windows runner
    // verifies Authenticode. Beta uses the ordinary tested build explicitly.
    gh('run', 'download', run, '-R', source, '--name', selected.artifact, '--dir', dir)
    const installer = installerName(version)
    const file = path.join(dir, installer)
    const privateKey = createPrivateKey(await readFile(path.join(homedir(), '.config/pepper/windows/update-private.pem')))
    const publicKey = await releaseKey()
    await signUpdate(file, version, privateKey, publicKey)
    const sha = createHash('sha256')
    for await (const chunk of createReadStream(file)) sha.update(chunk)
    const line = sha.digest('hex') + '  ' + installer
    await writeFile(path.join(dir, 'SHA256SUMS'), line + '\n')
    console.log(line)
    const releaseNotes = path.join(dir, 'release-notes.md')
    await writeFile(releaseNotes, selected.notice + await readFile(notes, 'utf8'))
    console.log(gh('release', 'create', 'v' + version, '-R', target, '--draft',
      '--title', 'Pepper ' + version + ' for Windows' + selected.title, '--notes-file', releaseNotes,
      file, file + '.blockmap', path.join(dir, 'windows.json'), path.join(dir, 'SHA256SUMS')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { releaseMode }
