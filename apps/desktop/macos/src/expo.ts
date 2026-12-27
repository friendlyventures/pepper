import { NativeModules } from 'react-native';

// Type-only contract for the shared push provider. The Mac uses its own emitter.
export declare class NativeModule<Events> {
  addListener<K extends keyof Events>(event: K, listener: Events[K]): { remove(): void };
}

// Keep the shared node and passkey clients independent of the Mac bridge.
export function requireOptionalNativeModule<T>(name: string): T | null {
  return NativeModules[name] ?? null;
}

export function requireNativeModule<T>(name: string): T {
  const module = requireOptionalNativeModule<T>(name);
  if (module == null) throw new Error(`Missing native module ${name}`);
  return module;
}
