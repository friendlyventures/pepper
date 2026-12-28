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
  thumbnail?: React.ReactElement;
  label?: string;
};

export function editTitle(message: Message) {
  return message.image || message.attachment ? 'Edit caption' : 'Edit message';
}

export function MessagePreview({ message, peer, accountId, colors: c, Label = Text, editing, thumbnail, label }:
  PreviewProps & { editing?: boolean }) {
  const photo = !editing && thumbnail;
  return <View style={[!editing && { borderLeftColor: c.primary, borderLeftWidth: 2, paddingLeft: 7 },
    photo && { flexDirection: 'row', alignItems: 'center', gap: 7 }]}>
    {photo}
    <View style={{ flexShrink: 1, gap: 2 }}>
      <Label numberOfLines={1} style={{ fontSize: 12, color: c.primary, fontWeight: '600' }}>
        {editing ? editTitle(message) : message.sender === accountId ? 'You' : groupAuthor(peer, message.sender).name}
      </Label>
      <Label numberOfLines={1} ellipsizeMode="tail" style={{ fontSize: 12, color: c.muted }}>
        {editing ? messagePreview(message) : label ?? messagePreview(message)}
      </Label>
    </View>
  </View>;
}

// Both platforms put the context inside the field surface. The host supplies
// its own pencil and dismiss button, including hover and keyboard behavior.
export function ComposerContext({ pencil, children, previewRef, wrapPreview, ...preview }: PreviewProps & {
  pencil?: React.ReactElement;
  children: React.ReactNode;
  previewRef?: React.Ref<View>;
  wrapPreview?: (preview: React.ReactElement) => React.ReactElement;
}) {
  const content = <MessagePreview {...preview} editing={!!pencil} />;
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: pencil ? 12 : 10,
    paddingRight: 5, paddingTop: 7 }}>
    {pencil}
    <View ref={previewRef} collapsable={false} style={{ flex: 1 }}>{wrapPreview ? wrapPreview(content) : content}</View>
    {children}
  </View>;
}
