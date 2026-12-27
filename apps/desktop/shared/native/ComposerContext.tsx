import React from 'react';
import { Text, View, type TextProps } from 'react-native';
import { groupAuthor } from '../../../mobile/groups';
import { messagePreview } from '../../../mobile/chatPreview';
import type { Message, Person } from '../../../mobile/model';

type PreviewProps = {
  message: Message;
  peer: Person;
  accountId: string;
  colors: { primary: string; muted: string };
  Label?: React.ComponentType<TextProps>;
};

export function editTitle(message: Message) {
  return message.image || message.attachment ? 'Edit caption' : 'Edit message';
}

export function MessagePreview({ message, peer, accountId, colors: c, Label = Text, editing }: PreviewProps & { editing?: boolean }) {
  return <View style={[{ gap: 2 }, !editing && { borderLeftColor: c.primary, borderLeftWidth: 2, paddingLeft: 7 }]}>
    <Label numberOfLines={1} style={{ fontSize: 12, color: c.primary, fontWeight: '600' }}>
      {editing ? editTitle(message) : message.sender === accountId ? 'You' : groupAuthor(peer, message.sender).name}
    </Label>
    <Label numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 12, color: c.muted }}>
      {messagePreview(message)}
    </Label>
  </View>;
}

// Both platforms put the context inside the field surface. The host supplies
// its own pencil and dismiss button, including hover and keyboard behavior.
export function ComposerContext({ pencil, children, previewRef, ...preview }: PreviewProps & {
  pencil?: React.ReactElement;
  children: React.ReactNode;
  previewRef?: React.Ref<View>;
}) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: pencil ? 12 : 10,
    paddingRight: 5, paddingTop: 7 }}>
    {pencil}
    <View ref={previewRef} collapsable={false} style={{ flex: 1 }}><MessagePreview {...preview} editing={!!pencil} /></View>
    {children}
  </View>;
}
