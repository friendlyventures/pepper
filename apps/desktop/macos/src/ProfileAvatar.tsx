import React from 'react';
import { NativeModules } from 'react-native';
import { EditablePortrait, type PortraitProps } from '../../shared/native/ProfilePhoto';
import { Avatar, Glyph, MacPressable, useColors } from './ui';

export const pickProfilePhoto: (() => Promise<string | null>) | undefined = NativeModules.PepperAttachments?.pickProfilePhoto;

export function ProfileAvatar({ person, choose, size }: PortraitProps) {
  const c = useColors();
  const portrait = <Avatar person={person} size={size} />;
  if (!choose) return portrait;
  return <MacPressable accessibilityRole="button" focusable accessibilityLabel={person.photo ? 'Change profile photo' : 'Add profile photo'}
    onPress={choose} style={({ pressed }) => ({ cursor: 'pointer', opacity: pressed ? 0.65 : 1 })}>
    <EditablePortrait person={person} size={size} colors={c}
      camera={(diameter, color) => <Glyph name="camera.fill" size={diameter} color={color} />}>
      {portrait}
    </EditablePortrait>
  </MacPressable>;
}
