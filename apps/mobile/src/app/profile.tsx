import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../../showAlert';

import { useChat } from '../../chatContext';
import { validDisplayName } from '../../pairing';
import { bioError, bioLimit, profileAudience, validBio } from '../../profileBio';
import { ContactLinkNotice, useContactShare } from '../../screens/contacts';
import { ProfilePhoto } from '../../screens/ProfilePhoto';
import { Screen, useScreen } from '../../screens/Screen';
import { SymbolView } from '../../screens/symbols';
import { themedStyles } from '../../screens/theme';
import { Avatar, BackButton, noScrollIndicators } from '../../screens/ui';

type Field = 'name' | 'bio';

function ProfileEditor({ field, close }: { field: Field; close: () => void }) {
  const { account, updateName, setBio, setBusy } = useChat();
  const { base, color, s } = useStyles();
  const bio = field === 'bio';
  const update = bio ? setBio : updateName;
  const current = account[field] ?? '';
  const [draft, setDraft] = useState(current);
  const latest = useRef(current);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const value = draft.trim();
  const valid = bio ? validBio : validDisplayName;
  const disabled = pending || !update || !valid(value) || value === current;
  const hint = bio ? bioError(value) || error :
    value && !valid(value) ? 'Use a shorter name without special formatting.' : error;

  useEffect(() => {
    setBusy(true);
    return () => setBusy(false);
  }, [setBusy]);

  async function save(text: string) {
    // Done can arrive before the render for the final keystroke.
    const next = text.trim();
    if (!update || saving.current || !valid(next) || next === current) return;
    saving.current = true;
    latest.current = text;
    setDraft(text);
    setPending(true);
    setError('');
    try {
      await update(next);
      close();
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : `Couldn’t save your ${field}. Please try again.`);
      setPending(false);
      saving.current = false;
    }
  }

  return (
    <>
      <View style={s.editor}>
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel" disabled={pending} onPress={close}
          style={({ pressed }) => [s.nameAction, (pressed || pending) && base.pressed]}>
          <SymbolView name="xmark" size={18} tintColor={color.muted} />
        </Pressable>
        <TextInput testID={bio ? 'profile-bio' : 'display-name'} accessibilityLabel={bio ? 'Bio' : 'Display name'}
          accessibilityHint={bio ? 'Clear the text and save to remove your bio.' : 'Enter a display name.'}
          placeholder={bio ? 'About you' : undefined} placeholderTextColor={color.muted}
          onAccessibilityEscape={pending ? undefined : close}
          onKeyPress={({ nativeEvent }) => { if (nativeEvent.key === 'Escape' && !saving.current) close(); }}
          autoFocus autoCorrect={bio} autoCapitalize={bio ? 'sentences' : 'words'} editable={!pending}
          multiline={bio} scrollEnabled={false}
          returnKeyType="done" submitBehavior="submit" onSubmitEditing={event => void save(event.nativeEvent.text)}
          value={draft} onChangeText={text => { latest.current = text; setDraft(text); setError(''); }}
          cursorColor={color.primary}
          selectionColor={Platform.OS === 'android' ? color.selection : color.primary} style={[bio ? s.bio : s.name, s.input]} />
        <Pressable accessibilityRole="button" accessibilityLabel="Save" testID={bio ? 'save-profile-bio' : 'save-display-name'}
          disabled={disabled} accessibilityState={{ disabled, busy: pending }} onPress={() => void save(latest.current)}
          style={({ pressed }) => [s.nameAction, pressed && base.pressed]}>
          {pending ? <ActivityIndicator color={color.primary} /> :
            <SymbolView name="checkmark" weight="bold" size={21} tintColor={disabled ? color.line : color.primary} />}
        </Pressable>
      </View>
      {bio && <Text style={base.note}>{Array.from(value).length}/{bioLimit}</Text>}
      {!!hint && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{hint}</Text>}
    </>
  );
}

export default function Profile() {
  const { fromGroup, fromPins, fromMenu } = useLocalSearchParams<{ fromGroup?: string; fromPins?: string; fromMenu?: string }>();
  const { base, color, s } = useStyles();
  const { account, connection, requests, updateName, updatePhoto, canEditBio, setBio, setBusy: pauseUpdates } = useChat();
  const [busy, setBusy] = useState(false);
  const [field, setField] = useState<Field>();
  const editing = !!field;
  const { bottom, vertical } = useScreen();
  const { share, sharing, progress, notice, dismissNotice } = useContactShare(requests);

  async function shareID() {
    try {
      await Share.share({ message: account.id });
    } catch {
      showAlert('Could not share', 'Press and hold your account ID to copy it instead.');
    }
  }

  return (
    <Screen title="My Profile" extendBottom navigation={!vertical && <BackButton label={fromMenu ? 'Back to main menu' : fromGroup ? 'Back to group' : fromPins ? 'Back to chats' : 'Back to settings'} />}>
      {progress}
      {notice && <ContactLinkNotice dismiss={dismissNotice} />}
      <ScrollView {...noScrollIndicators} testID="profile-scroll" contentInsetAdjustmentBehavior="never"
        automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
        {updatePhoto ? <ProfilePhoto person={account} busy={busy} disabled={editing || sharing}
          setBusy={value => { setBusy(value); pauseUpdates(value); }} onChange={updatePhoto} /> : <Avatar person={account} size={96} />}
        {field === 'name' ? <ProfileEditor field={field} close={() => setField(undefined)} /> : updateName ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Edit display name" testID="edit-display-name"
            accessibilityValue={{ text: account.name }} disabled={busy || sharing || editing} onPress={() => setField('name')}
            style={({ pressed }) => [s.editName, pressed && base.pressed]}>
            <Text style={s.name}>{account.name}</Text>
            <SymbolView name="pencil" size={20} tintColor={color.primary} />
          </Pressable>
        ) : <Text style={s.name}>{account.name}</Text>}
        {canEditBio && setBio && <>
          {field === 'bio' ? <ProfileEditor field={field} close={() => setField(undefined)} /> :
            <Pressable accessibilityRole="button" accessibilityLabel={account.bio ? 'Edit bio' : 'Add bio'}
              accessibilityValue={{ text: account.bio }} testID="edit-profile-bio"
              disabled={busy || sharing || editing} onPress={() => setField('bio')}
              style={({ pressed }) => [s.editName, pressed && base.pressed]}>
              <Text style={[s.bio, !account.bio && { color: color.primary }]}>{account.bio || 'Add bio'}</Text>
              <SymbolView name="pencil" size={16} tintColor={color.primary} />
            </Pressable>}
          <Text style={s.audience}>{profileAudience}</Text>
        </>}
        {requests && connection !== 'revoked' && <Pressable accessibilityRole="button" accessibilityLabel="Share my contact" onPress={share}
          disabled={sharing || editing} accessibilityState={{ busy: sharing, disabled: sharing || editing }}
          style={({ pressed }) => [s.contact, (pressed || sharing || editing) && base.pressed]}>
          <SymbolView name="person.badge.plus" tintColor={color.onPrimary} size={20} />
          <Text style={[s.actionLabel, { color: color.onPrimary }]}>{sharing && Platform.OS === 'android' ? 'Preparing…' : 'Share my contact'}</Text>
        </Pressable>}
        {connection !== 'demo' && <View style={s.panel}>
          <Text style={base.note}>Your public account ID</Text>
          <Text selectable style={s.id}>{account.id}</Text>
          <Pressable accessibilityRole="button" onPress={shareID} disabled={editing}
            style={({ pressed }) => [s.share, (pressed || editing) && base.pressed]}>
            <SymbolView name="square.and.arrow.up" tintColor={color.primary} size={18} />
            <Text style={[s.actionLabel, { color: color.primary }]}>Share account ID</Text>
          </Pressable>
        </View>}
      </ScrollView>
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', alignItems: 'center', padding: 24, gap: 12 },
  name: { ...base.heading, flexShrink: 1, textAlign: 'center', fontSize: 26 },
  bio: { ...base.copy, flexShrink: 1, textAlign: 'center', color: color.text },
  audience: { ...base.note, textAlign: 'center', marginBottom: 8 },
  editName: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 8, paddingStart: 28 },
  editor: { flexDirection: 'row', width: '100%', alignItems: 'center' },
  input: { flex: 1, minHeight: 48, padding: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.primary },
  nameAction: { ...base.center, width: 48, height: 48 },
  error: { ...base.copy, textAlign: 'center', color: color.error },
  actionLabel: { ...base.title, flexShrink: 1, textAlign: 'center' },
  contact: { flexDirection: 'row', gap: 9, alignItems: 'center', justifyContent: 'center', minHeight: 48,
    backgroundColor: color.primary, paddingHorizontal: 20, borderRadius: 24 },
  panel: { width: '100%', padding: 18, paddingBottom: 6, gap: 9, borderRadius: 18, backgroundColor: color.surface, marginTop: 12 },
  id: { fontFamily: Platform.OS === 'android' ? 'monospace' : 'Menlo', color: color.text, fontSize: 14, lineHeight: 19 },
  share: { flexDirection: 'row', gap: 9, alignItems: 'center', justifyContent: 'center', minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.line },
}));
