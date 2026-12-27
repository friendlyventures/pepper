import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';

import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { useAvatarPicker } from './AvatarCrop';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar } from './ui';

const visibility = 'Your contacts, people in groups you join and their node operators can see your photo.';

export function ProfilePhoto({ person, setup, busy, setBusy, disabled, onChange }: {
  person: Person; setup?: boolean; busy: boolean; setBusy: (busy: boolean) => void;
  disabled: boolean; onChange: (photo: string | null) => void | Promise<void>;
}) {
  const { base, color, s } = useStyles();
  const label = person.photo ? 'Edit photo' : 'Add photo';
  const { pick, editor } = useAvatarPicker();

  async function change(remove = false) {
    if (busy || disabled) return;
    setBusy(true);
    try {
      const photo = remove ? null : await pick();
      if (photo === undefined) return;
      try {
        await onChange(photo);
      } catch {
        showAlert('Couldn’t update the photo', 'Check your connection and try again.');
      }
    } catch {
      showAlert('Couldn’t open that photo', 'Check photo access or try another picture.');
    } finally {
      setBusy(false);
    }
  }

  function edit() {
    Keyboard.dismiss();
    if ((setup || person.bot) && !person.photo) return void change();
    showAlert(person.bot ? 'Bot photo' : 'Profile photo', person.bot ? undefined : visibility, [
      { text: person.photo ? 'Change photo' : 'Choose photo', onPress: () => void change() },
      ...(person.photo ? [{ text: 'Remove photo', style: 'destructive' as const, onPress: () => void change(true) }] : []),
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  return <>
    <Pressable onPress={edit} disabled={busy || disabled} accessibilityRole="button" testID="profile-photo"
      accessibilityLabel={label} accessibilityHint={setup ? 'Optional. ' + visibility : undefined}
      accessibilityState={{ busy, disabled: busy || disabled }}
      style={({ pressed }) => [s.button, (pressed || disabled) && base.pressed]}>
      <View>
        {person.name || person.photo ? <Avatar person={person} size={96} /> :
          <SymbolView name="person.crop.circle" size={96} tintColor={color.muted} />}
        <View style={s.camera}>
          {busy ? <ActivityIndicator color={color.onPrimary} size="small" /> :
            <SymbolView name="camera.fill" size={15} tintColor={color.onPrimary} />}
        </View>
      </View>
      <View style={s.copy}>
        <Text style={s.action}>{label}{setup && !person.photo ? ' (optional)' : ''}</Text>
        {setup && <Text style={[base.note, s.center]}>{visibility}</Text>}
      </View>
    </Pressable>
    {editor}
  </>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  button: { alignItems: 'center', gap: 10 },
  copy: { alignItems: 'center', gap: 6 },
  center: { textAlign: 'center' },
  action: { ...base.title, color: color.primary },
  camera: { ...base.center, position: 'absolute', bottom: -2, right: -2, width: 28, height: 28,
    borderRadius: 14, borderWidth: 2, borderColor: color.background, backgroundColor: color.primary },
}));
