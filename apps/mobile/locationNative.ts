import { requireNativeModule } from 'expo';
import type { LocationFix } from './location';

export type { LocationFix } from './location';

type LocationModule = {
  hasMapPreview?: boolean;
  requestLocation(): Promise<LocationFix>;
  cancelLocationRequest(): Promise<void>;
  startLocation(sessionId: string, expiresAt: number): Promise<void>;
  stopLocation(sessionId: string): Promise<void>;
  addListener(name: 'onFix', listener: (event: { sessionId: string; fix: LocationFix }) => void): { remove(): void };
  addListener(name: 'onStop', listener: (event: { sessionId: string }) => void): { remove(): void };
};

const location = requireNativeModule<LocationModule>('PepperLocation');

export const hasMapPreview = location.hasMapPreview;
export const requestLocation = () => location.requestLocation();
export const cancelLocationRequest = () => location.cancelLocationRequest();
export const startLocation = (sessionId: string, expiresAt: number) => location.startLocation(sessionId, expiresAt);
export const stopLocation = (sessionId: string) => location.stopLocation(sessionId);

export function subscribeLocation(
  onFix: (sessionId: string, fix: LocationFix) => void,
  onStop: (sessionId: string) => void,
): () => void {
  const updates = location.addListener('onFix', ({ sessionId, fix }) => onFix(sessionId, fix));
  const stops = location.addListener('onStop', ({ sessionId }) => onStop(sessionId));
  return () => {
    updates.remove();
    stops.remove();
  };
}
