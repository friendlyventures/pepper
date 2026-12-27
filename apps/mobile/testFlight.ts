import { internalInstallation, type Releases } from './releases';

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

const eligibilityKey = 'pepper-testflight-install';
const observationKey = 'pepper-testflight-observation';

// Start recording locally before the first network request. A device can
// open an internal build offline and reconnect after external approval.
export function testFlightTester(build: string, installedAt: () => Promise<Date>, storage: Storage) {
  const launched = Date.now();
  async function observe() {
    const installed = (await installedAt()).getTime();
    if (!(installed > 0 && installed <= launched)) return;
    const key = String(installed);
    if (await storage.getItem(eligibilityKey) === key) return { key, internal: true } as const;
    const saved = await storage.getItem(observationKey);
    const [stamp, version, time, upgrade] = saved?.split(':') ?? [];
    const sameInstall = stamp === key;
    const sameBuild = sameInstall && version === build;
    const firstSeen = sameBuild && Number(time) >= installed && Number(time) <= launched ? Number(time) : launched;
    // If an earlier build was observed on this installation, its install
    // date cannot prove when the newer binary arrived.
    const updated = sameInstall && (!sameBuild || upgrade === '1');
    const next = [key, build, firstSeen, updated ? 1 : 0].join(':');
    if (saved !== next) await storage.setItem(observationKey, next);
    return { key, internal: false, installed, firstSeen, updated } as const;
  }
  let observation = observe().catch(() => undefined);
  return async (index: Releases, review?: string | null, history?: string | null) => {
    // Storage may have been protected at launch.
    const local = await observation ?? await observe();
    if (!local) return false;
    if (local.internal) return true;
    const { key, installed, firstSeen, updated } = local;
    if (!internalInstallation(index, build, updated ? firstSeen : installed, review, history, firstSeen)) return false;
    await storage.setItem(eligibilityKey, key);
    observation = Promise.resolve({ key, internal: true });
    return true;
  };
}
