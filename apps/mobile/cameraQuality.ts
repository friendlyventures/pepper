import type { VoiceEngine } from './callSession';
import { readCameraQuality, writeCameraQuality } from './mailbox';

export type CameraQuality = 'auto' | 'save' | 'hd';
export type CameraQualityControl = {
  value: CameraQuality;
  busy: boolean;
  failed: boolean;
  change: (mode: CameraQuality) => void;
};

// Restore on renderer launch, even before the first camera capability check.
// The native setter only configures policy. It must never open the camera.
export function attachCameraQuality(engine: Partial<VoiceEngine> | null,
  publish: (control: CameraQualityControl) => void) {
  if (typeof engine?.voiceCameraQuality !== 'function') return;
  const apply = async (mode: CameraQuality) => {
    try { return await engine.voiceCameraQuality?.(mode) === true; }
    catch { return false; }
  };
  let value = readCameraQuality();
  let disposed = false;
  let busy = false;

  function show(failed = false) {
    if (!disposed) publish({ value, busy, failed, change });
  }

  async function change(mode: CameraQuality) {
    if (disposed || busy || mode === value) return;
    busy = true;
    show();
    if (await apply(mode)) {
      try {
        writeCameraQuality(mode);
        value = mode;
      } catch {
        await apply(value);
      }
    }
    busy = false;
    show(value !== mode);
  }

  void apply(value).then(ok => { if (ok) show(); });
  return () => { disposed = true; };
}
