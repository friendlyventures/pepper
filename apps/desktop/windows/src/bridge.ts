import type { Device } from '../../../mobile/model';
import { irohId } from '../../../mobile/pairing';

export type Bind = number | string | null;
export type PasskeyProvider = { id: string; name: string; locked: boolean };
type Runtime = {
  uses24HourClock?(): boolean | undefined;
  exec(sql: string): void;
  rows<T>(sql: string, values: Bind[]): T[];
  run(sql: string, values: Bind[]): { changes: number };
  credentialsAvailable(): boolean;
  readSecret(key: string): string | null;
  writeSecret(key: string, value: string): void;
  deleteSecret(key: string): void;
  request(endpoint: string, payload: string): Promise<string>;
  transfer(endpoint: string, payload: string, id: number): Promise<string>;
  transferProgress(id: number): Promise<number>;
  transferRoute(id: number): Promise<number>;
  cancelTransfer(id: number): Promise<boolean>;
  wake(endpoint: string, token: string, revision: number): Promise<boolean>;
  preview(url: string): Promise<string>;
  passkeyProviders(): Promise<{ reported: number; providers: PasskeyProvider[] } | undefined>;
  passkey(action: 'create' | 'get', nodeId: string, options: string, providerId?: string): Promise<{ value: unknown } | { error: string }>;
};

export const runtime = (window as unknown as {pepper: {runtime: Runtime}}).pepper.runtime;

export async function waitForChanges(device: Device, revision: number): Promise<boolean> {
  const id = irohId(device.url);
  return id ? runtime.wake(id, device.token, revision) : false;
}
