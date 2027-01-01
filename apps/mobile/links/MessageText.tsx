import React, { useContext, useMemo } from 'react';
import { Clipboard, Image, NativeModules, Platform, Pressable as NativePressable, Text, View, type PressableProps, type StyleProp, type TextStyle } from 'react-native';
import { showAlert } from '../showAlert';

import type { Message } from '../model';
import { isLink, type MessagePart, type WebLink } from './messageLinks';
import { openWebLink } from './openWebLink';
import { CodeCopy, CopyCode } from './CodeCopy';
import { messageContent, pendingLink } from './preview';
import { linkCaption, linkCard, loadingLinkAspect, loadingLinkWidth } from './linkCard';
import { runStyle } from './runStyle';

type OpenMention = (id: string) => void;

type Colors = Record<'primary' | 'primaryHover' | 'panel' | 'muted' | 'text' | 'background', string>;

function write(text: string) {
  Clipboard.setString(text);
}

export function CodeClipboard({ colors, bottom, left = 0, right = 0, children }: {
  colors: Colors; bottom: number; left?: number; right?: number; children: React.ReactNode;
}) {
  return <CodeCopy write={write} systemConfirmation={Platform.OS === 'android' && Platform.Version >= 33} notice={message => (
    <View pointerEvents="none" style={{ position: 'absolute', bottom, left, right, zIndex: 10, alignItems: 'center' }}>
      <View style={{ backgroundColor: colors.text, borderRadius: 18, paddingHorizontal: 15, paddingVertical: 8 }}>
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
          style={{ color: colors.background, fontSize: 13, fontWeight: '500' }}>{message}</Text>
      </View>
    </View>
  )}>{children}</CodeCopy>;
}

function activate(part: MessagePart, copy: (text: string) => void, onMention?: OpenMention) {
  if (typeof part === 'string') return;
  if (part.mentionId) onMention?.(part.mentionId);
  else if (part.code) copy(part.text);
  else if (isLink(part)) openLink(part);
}

// AppKit reports a UTF-16 index into the rendered paragraph. JS string
// lengths use the same units, even after emoji or stripped formatting.
export function activateRun(parts: MessagePart[], offset: number, copy: (text: string) => void, onMention?: OpenMention) {
  if (!Number.isInteger(offset) || offset < 0) return;
  for (const part of parts) {
    const length = typeof part === 'string' ? part.length : part.text.length;
    if (offset < length) return activate(part, copy, onMention);
    offset -= length;
  }
}

export const messageMatch = { color: '#271D0B', backgroundColor: '#FFD86A' };

// Keep the same native attributed text layout in the transcript, the
// measured send destination and the moving copy. Only live runs handle taps.
export function messageRuns(parts: MessagePart[], c: Colors, copy?: (text: string) => void, desktop = false,
  match?: [number, number], onMention?: OpenMention) {
  let offset = 0;
  return parts.map((part, i) => {
    const text = typeof part === 'string' ? part : part.text;
    let run: React.ReactNode = text;
    if (match) {
      // Match offsets are UTF-16 positions in the rendered text. A match
      // can cross style boundaries, links and inline code without reflow.
      const start = Math.max(0, match[0] - offset);
      const end = Math.min(text.length, match[1] - offset);
      if (start < end) run = <Text key={i}>{text.slice(0, start)}
        <Text style={messageMatch}>{text.slice(start, end)}</Text>{text.slice(end)}</Text>;
      offset += text.length;
    }
    if (typeof part === 'string') return run;
    const link = isLink(part);
    const press = copy && (part.code || link || (part.mentionId && onMention)) ? () => activate(part, copy, onMention) : undefined;
    return <Text key={i} testID={part.mentionId ? 'message-mention' : part.code ? 'message-code' : link ? 'message-link' : undefined}
      accessibilityRole={part.mentionId || part.code ? 'button' : link ? 'link' : undefined}
      accessibilityHint={part.mentionId ? 'View profile' : part.code ? 'Copy code' : link && part.destination ? part.host : undefined}
      onPress={desktop && String(Platform.OS) !== 'windows' ? undefined : press}
      accessibilityActions={desktop && press ? [{ name: 'activate', label: part.mentionId ? 'View profile' : part.code ? 'Copy code' : 'Open link' }] : undefined}
      onAccessibilityAction={desktop ? press : undefined}
      style={{
        ...runStyle(part, c.primaryHover, desktop),
        ...(part.mentionId && { cursor: 'pointer' }),
        ...(part.strike && { textDecorationLine: link ? 'underline line-through' : 'line-through' }),
        ...(link && { color: c.primaryHover, cursor: 'pointer', ...(!part.strike && { textDecorationLine: 'underline' }) }),
        ...(part.code && { fontFamily: Platform.OS === 'android' ? 'monospace' : String(Platform.OS) === 'windows' ? 'Consolas' : 'Menlo',
          color: c.primaryHover, backgroundColor: c.background + '80', cursor: 'pointer' }),
      }}>{run}</Text>;
  });
}

export function openLink(link: WebLink, onDismiss?: () => void) {
  const open = () => { openWebLink(link.href).catch(() => showAlert('Couldn’t open this link')); };
  if (!link.destination) return open();
  const title = `Open ${link.host}?`;
  if (String(Platform.OS) === 'macos' && NativeModules.MacWindow?.confirmWebLink) {
    NativeModules.MacWindow.confirmWebLink(title, link.href).then((confirmed: boolean) => {
      if (confirmed) open();
      onDismiss?.();
    }, () => onDismiss?.());
    return;
  }
  showAlert(title, link.href, [
    { text: 'Cancel', style: 'cancel', onPress: onDismiss },
    { text: 'Open', onPress: () => { open(); onDismiss?.(); } },
  ], { onDismiss });
}

export function useMessageContent({ body, mentions, linkPreview, linkPreviewRemoved, previewPending, editedAt }: Message) {
  const preview = linkPreviewRemoved ? undefined : linkPreview;
  const loading = previewPending && !preview && !linkPreviewRemoved && !editedAt;
  return useMemo(() => {
    const result = messageContent(body, preview, mentions);
    return { ...result, pending: loading ? pendingLink(result.links) : undefined };
  }, [body, preview, mentions, loading]);
}

export function MessageText({ content, colors: c, style, outgoing, flushArtwork, desktop = false, pressable: Pressable = NativePressable, remove, hover, moving, match, onMention, mapPin, wrapText }: {
  content: ReturnType<typeof messageContent> & { pending?: WebLink };
  colors: Colors & Record<'onOutgoing' | 'outgoingNote', string>;
  outgoing?: boolean;
  flushArtwork?: boolean;
  style: StyleProp<TextStyle>;
  desktop?: boolean;
  pressable?: React.ComponentType<PressableProps>;
  remove?: () => void;
  hover?: boolean;
  mapPin?: React.ReactNode;
  moving?: boolean;
  wrapText?: (text: React.ReactElement) => React.ReactNode;
  match?: [number, number];
  onMention?: OpenMention;
}) {
  const copy = useContext(CopyCode);
  const { parts } = content;
  const card = linkCard(content);
  const pending = !card && content.pending;
  const caption = !match && (card || pending) ? linkCaption(content) : undefined;
  const bare = pending && !pending.destination && content.text.trim() === pending.text;
  // A bare link owns the top edge. Keep artwork below any preceding text,
  // author, reply or caption, and reserve its final bounds before decode.
  const flush = flushArtwork && card?.standalone && card.artwork;
  const inset = desktop ? 12 : 13;
  const radius = desktop ? 15 : 18;
  // The hover button spans the domain and the first line of a long title.
  const removeSpace = (remove || (desktop && outgoing)) && !card?.artwork ? 28 : 0;
  const nativeID = Platform.OS === 'android' && !desktop && !moving ? 'pepper-message-body' : undefined;
  const testID = Platform.OS === 'ios' && !desktop && !moving ? 'message-body' : undefined;
  if (!match && parts.length === 1 && typeof parts[0] === 'string') {
    return <Text nativeID={nativeID} testID={testID} selectable={desktop} style={style}>{parts[0]}</Text>;
  }
  const text = !bare && !card?.standalone && <Text nativeID={nativeID} selectable={desktop} style={style}
      testID={desktop && !moving && !caption && (content.codes.length || content.links.length || parts.some(part => typeof part !== 'string' && part.mentionId)) ? 'message-inline' : testID}>
      {caption?.text ?? messageRuns(parts, c, moving ? undefined : copy, desktop, match, onMention)}
    </Text>;
  const label = text && wrapText ? wrapText(text) : text;
  const spacing = caption?.after ? { marginBottom: 8 } : { marginTop: 8 };
  return <>
    {!caption?.after && label}
    {pending && <Pressable accessibilityRole="link" accessibilityLabel={'Loading preview for ' + pending.host}
      onPress={() => openLink(pending)} style={{ width: loadingLinkWidth, maxWidth: '100%', ...(!bare && spacing) }}>
      <View style={{ marginBottom: 8, aspectRatio: loadingLinkAspect, backgroundColor: outgoing ? c.onOutgoing : c.text,
        opacity: 0.07, ...(flushArtwork && bare ? { marginHorizontal: -inset, marginTop: -7,
          borderTopLeftRadius: radius, borderTopRightRadius: radius } : { borderRadius: 10 }) }} />
      <View style={{ minHeight: 36, gap: 6 }}>
        <Text style={{ color: c.primaryHover, fontSize: desktop ? 11 : 13, fontWeight: '600' }}
          numberOfLines={1} ellipsizeMode="head">{pending.host}</Text>
        <View style={{ width: '65%', height: 9, borderRadius: 5, backgroundColor: outgoing ? c.onOutgoing : c.text, opacity: 0.14 }} />
      </View>
    </Pressable>}
    {card && <View style={{ width: card.width, maxWidth: '100%', ...(!card.standalone && spacing) }}>
      <Pressable testID="link-preview" nativeID={Platform.OS === 'android' && !desktop ? 'pepper-link-preview' : undefined} accessibilityRole="link"
        accessibilityLabel={card.label}
        onPress={() => openLink(card.link)} style={({ pressed }) => ({
          ...(flush && { marginHorizontal: -inset, marginTop: -7 }),
          cursor: 'pointer', opacity: pressed ? 0.8 : 1,
        })}>
        {/* Clip the view. AppKit rounds all four corners on Image itself. */}
        {card.artwork && <View style={{ width: '100%', overflow: 'hidden', marginBottom: 8,
          ...(flush ? { borderTopLeftRadius: radius, borderTopRightRadius: radius } : { borderRadius: 10 }) }}>
          <Image fadeDuration={0} accessible={false} source={{ uri: card.artwork.uri }} resizeMode="contain"
            style={{ width: '100%', aspectRatio: card.artwork.aspectRatio, backgroundColor: '#fff' }} />
        </View>}
        {card.place ? <View style={{ gap: 3 }}>
          <Text numberOfLines={3} style={{ color: outgoing ? c.onOutgoing : c.text,
            fontWeight: '600', fontSize: desktop ? 14 : 16, marginRight: removeSpace }}>{card.place.name}</Text>
          {!!card.place.address && <Text numberOfLines={3} style={{ color: outgoing ? c.onOutgoing : c.text,
            fontSize: desktop ? 13 : 14, marginRight: removeSpace }}>{card.place.address}</Text>}
          {!!card.place.details && <Text numberOfLines={2} style={{ color: outgoing ? c.outgoingNote : c.muted,
            fontSize: desktop ? 12 : 13 }}>{card.place.details}</Text>}
          <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center', marginTop: 2 }}>
            {mapPin}
            <Text numberOfLines={1} ellipsizeMode="head" style={{ flexShrink: 1, fontSize: desktop ? 11 : 13,
              color: c.primaryHover, fontWeight: '600' }}>{card.link.host}</Text>
          </View>
        </View> : <View style={{ paddingHorizontal: flush ? inset : 0, gap: 3 }}>
          <Text style={{ color: c.primaryHover, fontSize: desktop ? 11 : 13, fontWeight: '600', marginRight: removeSpace }}
            numberOfLines={1} ellipsizeMode="head">{card.link.host}</Text>
          <Text style={{ color: outgoing ? c.onOutgoing : c.text, fontWeight: '600', fontSize: desktop ? 13 : 15, marginRight: removeSpace }} numberOfLines={3}>
            {card.page.title}
          </Text>
          {!card.artwork && !!card.page.description && <Text style={{ color: outgoing ? c.outgoingNote : c.muted, fontSize: desktop ? 12 : 14 }} numberOfLines={2}>
            {card.page.description}
          </Text>}
        </View>}
      </Pressable>
      {remove && hover && <Pressable testID="link-preview-remove" accessibilityRole="button"
        accessibilityLabel="Remove link preview" onPress={remove}
        style={({ pressed }) => ({
          position: 'absolute', right: 0, top: 0, width: 24, height: 24, alignItems: 'center',
          backgroundColor: c.panel, borderRadius: 12,
          justifyContent: 'center', cursor: 'pointer', opacity: pressed ? 0.55 : 1,
        })}>
        <Text style={{ fontSize: 18, color: c.muted }}>×</Text>
      </Pressable>}
    </View>}
    {caption?.after && label}
  </>;
}
