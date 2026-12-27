// This public index only advertises availability. It never supplies a URL
// or controls code installation. Store links belong to this app.
export type Releases = {
  node?: string;
  ios?: number;
  iosInternal?: number[];
  android?: number;
};

const build = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_100_000_000;

const version = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);

export function readReleases(value: unknown): Releases | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['node', 'ios', 'iosInternal', 'android'].includes(key))) return;
  const { node, ios, iosInternal, android } = value as Releases;
  if ((node !== undefined && !version(node)) ||
      (ios !== undefined && !build(ios)) || (android !== undefined && !build(android))) return;
  if (iosInternal !== undefined && (!Array.isArray(iosInternal) ||
      !iosInternal.every((n, i) => build(n) && (!i || n > iosInternal[i - 1])))) return;
  return { node, ios, iosInternal, android };
}

function newer(latest: string, current: string) {
  const parts = current.split('.').map(Number);
  for (const [i, part] of latest.split('.').entries()) {
    if (Number(part) !== parts[i]) return Number(part) > parts[i];
  }
  return false;
}

export function nodeUpdate({ node }: Releases, installed?: string | null) {
  if (!node) return;
  // Before 0.27.0 the authenticated sync page omitted the version entirely.
  // Never treat an offline account or malformed value as an older node.
  if (installed === null && !newer('0.27.0', node)) return { current: 'Earlier version', latest: node };
  if (version(installed) && newer(node, installed)) return { current: installed, latest: node };
}

// Out of band so older clients can keep validating the exact JSON schema.
export const testFlightHeader = 'X-Pepper-TestFlight-Review';
export const testFlightHistoryHeader = 'X-Pepper-TestFlight-History';

export function reviewWindow(value?: string | null) {
  if (!value || !/^[1-9]\d{0,9}:\d{13}:\d{13}$/.test(value)) return;
  const [version, uploaded, checked] = value.split(':').map(Number);
  if (build(version) && uploaded < checked) return { version, uploaded, checked };
}

export function internalInstallation(index: Releases, installed: string, firstInstall: number,
  review?: string | null, history?: string | null, firstSeen?: number) {
  const current = Number(installed);
  if (index.iosInternal?.includes(current)) return true;
  const now = Date.now();
  if (!(firstInstall > 0 && firstInstall <= now)) return false;
  function matches(value?: string | null) {
    const window = reviewWindow(value);
    if (!window || current !== window.version || window.checked > now) return false;
    // A shared build can arrive as an upgrade on a much older installation.
    const observed = firstInstall < window.uploaded ? firstSeen : firstInstall;
    return observed !== undefined && observed >= window.uploaded && observed <= window.checked;
  }
  if (current > (index.ios ?? 0) && matches(review)) return true;
  // Only the release index and current review can advertise updates. History
  // preserves evidence for earlier builds after a new review replaces them.
  const previous = history?.split(',');
  return !!previous && previous.length <= 16 && previous.some(value => matches(value.trim()));
}

export function binaryUpdate(releases: Releases, platform: string, installed?: string | null,
  internal = false, review?: string | null) {
  if ((platform !== 'ios' && platform !== 'android') || !installed || !/^[1-9]\d*$/.test(installed)) return;
  const current = Number(installed);
  if (!build(current)) return;
  let latest = releases[platform] ?? 0;
  if (platform === 'ios' && (internal || releases.iosInternal?.includes(current))) {
    const candidate = reviewWindow(review);
    const fresh = candidate && candidate.checked <= Date.now() && Date.now() - candidate.checked < 24 * 60 * 60_000;
    latest = Math.max(latest, releases.iosInternal?.at(-1) ?? 0, fresh ? candidate.version : 0);
  }
  if (latest <= current) return;
  const url = platform === 'ios' ? 'https://testflight.apple.com/v1/app/6852238584'
    : 'https://play.google.com/store/apps/details?id=com.friendlyventures.pepper';
  return { platform, current, latest, url } as const;
}
