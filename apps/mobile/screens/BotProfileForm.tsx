import { usePreventRemove } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useChat } from '../chatContext';
import type { Person } from '../model';
import { showAlert } from '../showAlert';
import { botDescriptionLimit, botNameLimit, type useBotProfileEditor } from '../useBotProfileEditor';
import { ProfilePhoto } from './ProfilePhoto';
import { Screen, useScreen } from './Screen';
import { themedStyles } from './theme';
import { noScrollIndicators } from './ui';

type Editor = NonNullable<ReturnType<typeof useBotProfileEditor>>;

export function BotProfileForm({ person, editor }: { person: Person; editor: Editor }) {
  const { setBusy } = useChat();
  const { base, color, s } = useStyles();
  const { bottom, vertical } = useScreen();
  const [picking, setPicking] = useState(false);
  const description = useRef<ComponentRef<typeof TextInput>>(null);
  const busy = picking || editor.busy;
  const disabled = picking || !editor.canSave;
  const selectionColor = Platform.OS === 'android' ? color.selection : color.primary;

  useEffect(() => {
    setBusy(true);
    return () => setBusy(false);
  }, [setBusy]);

  function cancel() {
    if (busy) return;
    if (!editor.dirty) return editor.cancel();
    showAlert('Discard changes?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: editor.cancel },
    ]);
  }
  usePreventRemove(true, cancel);

  return <Screen extendBottom>
    <View style={[s.bar, vertical && s.rail]} onAccessibilityEscape={cancel}>
      <Pressable accessibilityRole="button" onPress={cancel} disabled={busy}
        style={({ pressed }) => [s.action, (pressed || busy) && base.pressed]}>
        <Text style={s.link}>Cancel</Text>
      </Pressable>
      <Text accessibilityRole="header" style={s.title}>Edit bot</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Save" testID="save-bot-profile"
        disabled={disabled} accessibilityState={{ disabled, busy: editor.busy }}
        onPress={() => { Keyboard.dismiss(); void editor.save(); }}
        style={({ pressed }) => [s.action, s.save, (pressed || disabled) && base.pressed]}>
        {editor.busy ? <ActivityIndicator color={color.primary} /> : <Text style={s.link}>Save</Text>}
      </Pressable>
    </View>
    <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never" automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
      <ProfilePhoto person={{ ...person, name: editor.name, photo: editor.photo }} busy={picking}
        setBusy={setPicking} disabled={editor.busy} onChange={editor.setPhoto} />
      <View style={s.field}>
        <Text style={base.note}>Name</Text>
        <TextInput accessibilityLabel="Bot name" testID="bot-name" value={editor.name} onChangeText={editor.setName}
          maxLength={botNameLimit} autoCorrect={false} autoCapitalize="words" returnKeyType="next" submitBehavior="submit"
          onSubmitEditing={() => description.current?.focus()} editable={!busy} onAccessibilityEscape={cancel}
          selectionColor={selectionColor} cursorColor={color.primary} style={s.input} />
      </View>
      <View style={s.field}>
        <Text style={base.note}>Description</Text>
        <TextInput ref={description} accessibilityLabel="Bot description" testID="bot-description"
          value={editor.description} onChangeText={editor.setDescription} placeholder="What does this bot do?"
          placeholderTextColor={color.muted} multiline submitBehavior="blurAndSubmit" returnKeyType="done"
          editable={!busy} onAccessibilityEscape={cancel} selectionColor={selectionColor} cursorColor={color.primary}
          style={[s.input, s.description]} />
        <Text style={s.count}>{Array.from(editor.description).length}/{botDescriptionLimit}</Text>
      </View>
      {!!editor.error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.error}>{editor.error}</Text>}
    </ScrollView>
  </Screen>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  bar: { ...base.bar, paddingHorizontal: 24, width: '100%', maxWidth: 540, alignSelf: 'center' },
  rail: { marginTop: 8 },
  action: { flex: 1, minHeight: 48, alignItems: 'flex-start', justifyContent: 'center' },
  save: { alignItems: 'flex-end' },
  link: { ...base.title, color: color.primary },
  title: { ...base.title, textAlign: 'center', flexShrink: 1 },
  content: { width: '100%', maxWidth: 540, alignSelf: 'center', paddingHorizontal: 24, gap: 16, paddingTop: 12 },
  field: { gap: 6 },
  input: { fontSize: 17, color: color.text, minHeight: 48, paddingHorizontal: 14, paddingVertical: 12,
    borderRadius: 14, backgroundColor: color.surface },
  description: { minHeight: 96, textAlignVertical: 'top' },
  count: { ...base.note, textAlign: 'right' },
  error: { ...base.copy, color: color.error },
}));
