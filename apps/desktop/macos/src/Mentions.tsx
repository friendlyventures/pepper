import React, { createContext, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { mentionParts } from '../../../mobile/mentions';
import type { Mention, Person } from '../../../mobile/model';
import { useProfilePresence } from '../../../mobile/useProfilePresence';
import { mentionCard } from '../../shared/chatProfile';
import { Glass } from './Glass';
import { Avatar, focusMacControl, Glyph, MacPressable, s, useColors } from './ui';

export const MentionProfile = createContext<((id: string) => void) | undefined>(undefined);

export function MentionCard({ person, close, open }: { person: Person; close: () => void; open?: () => void }) {
  const c = useColors();
  const chat = useChat();
  const { online, label } = useProfilePresence(person, chat, 'member');
  const subtitle = person.id === chat.account.id ? 'You' : label;
  const button = useRef<View>(null);
  const profile = useRef<View>(null);
  const tab = [{ key: 'Tab' }, { key: 'Tab', shiftKey: true }];
  const focusClose = () => focusMacControl(button.current);
  return <View testID="mention-profile" accessibilityViewIsModal
    style={[StyleSheet.absoluteFill, s.center, { backgroundColor: '#00000040', padding: 20 }]}>
    <MacPressable focusable={false} accessibilityLabel="Dismiss profile" onPress={close} style={StyleSheet.absoluteFill} />
    <Glass radius={mentionCard.radius} style={mentionCard.frame}>
      <Avatar person={person} size={mentionCard.avatar} />
      <Text style={[mentionCard.name, { color: c.text }]}
        numberOfLines={3}>{person.name}</Text>
      {subtitle && <Text style={{ color: online ? c.online : c.muted, fontSize: 13 }}>{subtitle}</Text>}
      {open && <MacPressable ref={profile} focusable accessibilityRole="button" accessibilityLabel="Open Profile"
        keyDownEvents={tab} onKeyDown={focusClose} onPress={open} highlight={c.surface}
        style={[s.center, { minHeight: 30, borderRadius: 8, paddingHorizontal: 10, cursor: 'pointer' }]}>
        <Text style={{ color: c.primary, fontWeight: '600', fontSize: 13 }}>Open Profile</Text>
      </MacPressable>}
      <MacPressable ref={button} accessibilityLabel={'Close profile of ' + person.name} accessibilityRole="button" focusable
        keyDownEvents={tab} onKeyDown={() => focusMacControl(profile.current ?? button.current)}
        onLayout={focusClose} onPress={close} highlight={c.surface}
        style={[s.center, mentionCard.close]}>
        <Glyph name="xmark" size={12} color={c.muted} />
      </MacPressable>
    </Glass>
  </View>;
}

export const mentionKeys = ['ArrowUp', 'ArrowDown', 'Tab'].map(key =>
  ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }));

// Let NSTextView own the caret and selection. Only drafts with actual tokens
// need an attributed string, and the exact same plain text goes to the node.
export function editorText(text: string, mentions: Mention[] | undefined, peer: Person, account: Person) {
  if (!mentions?.length) return { value: text };
  return { children: <Text>{mentionParts(text, mentions, peer, account).map(part => part.person ?
    <Text key={part.start} style={{ fontWeight: '700' }}>{part.text}</Text> : part.text)}</Text> };
}
