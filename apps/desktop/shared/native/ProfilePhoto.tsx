import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import type { Person } from '../../../mobile/model';
import type { NodeLink } from '../../../mobile/nodeLink';

type Picker = () => Promise<string | null>;
export type PortraitProps = { person: Person; size: number; choose?: () => void };

export function EditablePortrait({ person, size, colors, children, camera }: PortraitProps & {
  colors: { primary: string; onPrimary: string; background: string; selection: string };
  children: React.ReactNode; camera: (size: number, color: string) => React.ReactNode;
}) {
  const diameter = size < 64 ? 22 : 30;
  const center = { alignItems: 'center', justifyContent: 'center' } as const;
  if (!person.name && !person.photo) {
    return <View pointerEvents="none" style={{ ...center, width: size, height: size, borderRadius: size / 2,
      backgroundColor: colors.selection }}>{camera(22, colors.primary)}</View>;
  }
  return <View pointerEvents="none">
    {children}
    <View style={{ ...center, position: 'absolute', bottom: 0, right: 0, width: diameter, height: diameter,
      borderRadius: diameter / 2, borderWidth: 2, borderColor: colors.background, backgroundColor: colors.primary }}>
      {camera(size < 64 ? 12 : 16, colors.onPrimary)}
    </View>
  </View>;
}

// Keep the crop local until the user explicitly saves the preview or confirms removal.
export function usePhotoDraft(person: Person, update: ((photo: string | null) => Promise<void>) | undefined,
  pick: Picker | undefined, busy: boolean, perform: (action: () => Promise<string>, failure: string) => void) {
  const [draft, setDraft] = useState<string | null>();
  const editing = draft !== undefined;
  const hasPhoto = person.group ? !!person.group.photoVersion || !!person.group.photoBot : !!person.photo;
  const choose = update && pick && !busy && !editing ? () => perform(async () => {
    const selected = await pick();
    if (selected) setDraft(selected);
    return '';
  }, 'Couldn’t prepare this photo. Try another image.') : undefined;
  const save = () => {
    if (!update || busy || draft === undefined) return;
    perform(async () => {
      await update(draft);
      setDraft(undefined);
      return draft ? 'Photo updated.' : 'Photo removed.';
    }, 'Couldn’t update the photo. Please try again.');
  };
  return { choose, save, editing, hasPhoto, removing: draft === null,
    remove: () => setDraft(null), cancel: () => setDraft(undefined),
    preview: editing ? { ...person, photo: draft ?? undefined } : person };
}

// A registration draft belongs to one invitation. Never pass it to a passkey
// recovery or to a new invitation opened while the system picker was visible.
export function useRegistrationPhoto(node: NodeLink | null, creating: boolean, pick: Picker | undefined,
  setError: (error: string) => void) {
  const [draft, setDraft] = useState<{ node: NodeLink; photo: string }>();
  const [picking, setPicking] = useState(false);
  const pending = useRef(false);
  const photo = creating && node && draft?.node === node ? draft.photo : undefined;
  async function choose() {
    if (!pick || !node || !creating || pending.current) return;
    pending.current = true;
    setPicking(true);
    setError('');
    try {
      const selected = await pick();
      if (selected) setDraft({ node, photo: selected });
    } catch {
      setError('Couldn’t prepare this photo. Try another image.');
    } finally {
      pending.current = false;
      setPicking(false);
    }
  }
  return { photo, picking, choose, clear: () => setDraft(undefined) };
}

export function RegistrationPhoto({ draft, name, busy, Portrait, Button }: {
  draft: ReturnType<typeof useRegistrationPhoto>; name: string; busy: boolean;
  Portrait: React.ComponentType<PortraitProps>;
  Button: React.ComponentType<{ label: string; disabled: boolean; onPress: () => void; danger?: boolean }>;
}) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    <Portrait person={{ id: 'profile', name, photo: draft.photo }} size={48} choose={busy ? undefined : draft.choose} />
    <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
      <Button label={draft.photo ? 'Change photo…' : 'Add photo (optional)'} disabled={busy} onPress={draft.choose} />
      {draft.photo && <Button label="Remove" danger disabled={busy} onPress={draft.clear} />}
    </View>
  </View>;
}
