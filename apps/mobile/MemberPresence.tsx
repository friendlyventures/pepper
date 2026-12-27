import React from 'react';
import { Text } from 'react-native';

import { useChat } from './chatContext';
import type { Person } from './model';
import { useProfilePresence } from './useProfilePresence';

export function MemberPresence({ person, colors, size = 13 }: {
  person: Person; colors: { muted: string; online: string }; size?: number;
}) {
  const { online, label } = useProfilePresence(person, useChat(), 'member');
  if (!label) return null;
  return <Text style={{ fontSize: size, color: online ? colors.online : colors.muted }}>{label}</Text>;
}
