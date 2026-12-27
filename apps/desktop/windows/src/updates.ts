import { useEffect, useState } from 'react';
import { createUpdateGuard } from '../../shared/composer';

type Offer = { version: string; phase: 'available' | 'installing' | 'ready' };
type NodeGate = 'waiting' | 'failed' | null;
type Updater = {
  getVersion(): Promise<string>;
  checkForUpdates(): Promise<void>;
  setUpdateBusy(busy: boolean): Promise<void>;
  setNodeUpdateGate(gate: NodeGate): Promise<void>;
  releases(): Promise<unknown>;
  onUpdate(listener: (offer: Offer | null) => void): () => void;
  install(version: string): Promise<void>;
};

function updater() {
  return (window as unknown as { pepper: { updater: Updater } }).pepper.updater;
}

export const getVersion = () => updater().getVersion();
export const checkForUpdates = () => updater().checkForUpdates();
export const fetchReleases = updater().releases;
export const applyUpdate = (version: string) => updater().install(version);
export const setNodeUpdateGate = (gate: NodeGate) => { void updater().setNodeUpdateGate(gate); };

const guard = createUpdateGuard(busy => { void updater().setUpdateBusy(busy); });
export const setUpdateBusy = guard.setBusy;

export function useAppUpdate() {
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => updater().onUpdate(next => {
    if (next?.phase === 'installing') guard.invalidate();
    setOffer(next);
  }), []);
  return offer;
}
