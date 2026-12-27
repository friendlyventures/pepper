import type { ChatImage } from './model';
import type { DraftMediaSource } from './draftMedia';
import type { MediaQuality, MediaQualityDefaults, MediaQualityItem } from './mediaQuality';

type Pick = { id: string; botPhotoRevision?: string; defaults?: MediaQualityDefaults };
export type PreparedPick = Pick & {
  session?: number; image: ChatImage; uri: string;
  source?: DraftMediaSource; quality?: MediaQuality; asFile?: boolean; includeMotion?: boolean;
};
export type PickSlot = PreparedPick | (Pick & { session: number; image?: undefined; uri?: string });
export type QualityChoice = MediaQuality | 'original';

export function qualityItems(picks: readonly PreparedPick[]): MediaQualityItem[] {
  return picks.flatMap(({ id, image, quality, source, includeMotion }) => source && quality && image.kind !== 'gif'
    ? [{ ...source, kind: image.kind, id, quality, includeMotion }] : []);
}

// Match the exact draft pick. Re-selecting a photo can reuse its asset ID,
// and two picks can reference the same underlying source.
export function togglePickMotion(slots: PickSlot[], pick: PreparedPick) {
  if (!pick.source?.motionAvailable || pick.image.kind || pick.botPhotoRevision || pick.asFile) return slots;
  return slots.map(slot => slot === pick ? { ...pick, includeMotion: !pick.includeMotion } : slot);
}

// A sheet applies only to the items that were visible when it opened. An
// in-flight paste, GIF or a replacement pick can't inherit consent to share metadata.
export function changePickQuality(slots: PickSlot[], ids: readonly string[], choice: QualityChoice) {
  if (choice === 'original' && slots.length !== 1) return slots;
  return slots.map(slot => {
    if (!slot.image || !slot.source || slot.image.kind === 'gif' || !ids.includes(slot.id)) return slot;
    if (choice === 'original') {
      return slot.source.originalAvailable && !slot.botPhotoRevision ? { ...slot, asFile: true, includeMotion: false } : slot;
    }
    return { ...slot, quality: choice, asFile: false };
  });
}

// Reserve the slot at tap time. A cloud photo can finish well after the next
// local photo, or after the user has removed and reselected the same asset.
export function updatePick(slots: PickSlot[], id: string, value: { uri: string; image?: ChatImage; source?: DraftMediaSource }) {
  return slots.map(slot => {
    if (slot.id !== id || slot.image) return slot;
    if (!value.image) return { ...slot, uri: value.uri };
    const quality = value.source && value.image.kind !== 'gif'
      ? (value.image.kind ? slot.defaults?.videoQuality : slot.defaults?.photoQuality) ?? 'standard'
      : undefined;
    return { ...slot, uri: value.uri, image: value.image, source: value.source, quality };
  });
}

// A send handler may still be mounted for the previous render when a native
// selection or paste event arrives. Never submit a subset of the visible draft.
export function readyToSend(current: PickSlot[], rendered: PickSlot[]): current is PreparedPick[] {
  return current === rendered && current.every(item => !!item.image);
}
