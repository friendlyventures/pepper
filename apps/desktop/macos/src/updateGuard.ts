import { NativeModules } from 'react-native';
import { createUpdateGuard, hasUpdateDraft, type Draft } from '../../shared/composer';

const guard = createUpdateGuard(busy => NativeModules.MacWindow.setUpdateBlocked(busy));

export function reportUpdateWork(drafts: ReadonlyMap<string, Draft>, editing?: boolean) {
  guard.setBusy(hasUpdateDraft(drafts), editing);
}
