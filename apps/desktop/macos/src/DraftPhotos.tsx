import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { DeviceEventEmitter, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { botMediaError } from '../../shared/botContacts';
import { isDocumentDrop } from '../../shared/documentDrop';
import { mediaUri, type ChatImage, type Person } from '../../../mobile/model';
import { maxPhotos, type Draft } from '../../shared/composer';
import { desktopQualityLayout as g, discardDesktopMedia, type DesktopMediaItem } from '../../shared/desktopMedia';
import { mediaQualityLabel } from '../../../mobile/mediaQuality';
import { useChat } from '../../../mobile/chatContext';
import { draftPhotoStyles } from '../../shared/transcript';
import { randomUUID } from './crypto';
import { Glass } from './Glass';
import { ClipSurface } from './Clips';
import { macMediaPoster, stageMacMedia } from './mediaExports';
import { Glyph, MacPressable, useColors } from './ui';

type PhotoEvent = { composer: string; fileTicket?: string; fileExtension?: string; hover?: boolean; preparing?: boolean; images?: ChatImage[]; error?: string };

export function usePhotoAttachments(person: Person, drafts: Map<string, Draft>, update: (draft: Draft) => void,
  setError: (error: string) => void, enabled: boolean, takeDrop: (ticket: string) => void) {
  // Paste, the file picker and a drop all target the specific composer that
  // started them, even while two conversations are mounted during navigation.
  const { id: peer, bot } = person;
  const { canSendVideos, sendAttachment, canSendExtendedMedia, canSendLargeFiles, photoQuality, videoQuality } = useChat();
  const stage = useEffectEvent((images: ChatImage[]) =>
    stageMacMedia(images, { photoQuality, videoQuality }, !!canSendExtendedMedia && !bot, !!canSendLargeFiles));
  const fileDrop = useEffectEvent((ticket: string) => {
    const draft = drafts.get(peer);
    if (bot) setError('Choose one still photo.');
    else if (!sendAttachment) setError('Update your node to send files.');
    else if (draft?.images?.length || draft?.attachment) setError('Remove the existing attachment first.');
    else takeDrop(ticket);
  });
  // Bind native results to the same authorization that opened the picker.
  const composerID = useMemo(() => (bot ? 'photo-composer:still:' : 'photo-composer:') + randomUUID(),
    [peer, !!bot, bot?.accessRevision]);
  const [pending, setPending] = useState(0);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    setPending(0);
    setHover(false);
  }, [composerID, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const listener = DeviceEventEmitter.addListener('PepperPhotoPaste', (event: PhotoEvent) => {
      if (event.composer !== composerID) return;
      if (event.hover !== undefined) return setHover(event.hover);
      setHover(false);
      if (event.preparing) return setPending(count => count + 1);
      if (event.error) {
        setError(event.error);
      } else if (event.fileTicket) {
        if (typeof event.fileExtension === 'string' && isDocumentDrop('.' + event.fileExtension)) fileDrop(event.fileTicket);
        else setError('To attach this file, choose + and then Choose File.');
      } else if (event.images) {
        const draft = drafts.get(peer) ?? { text: '' };
        try {
          const added = stage(event.images);
          const images = [...(draft.images ?? []), ...added];
          const next = { ...draft, images, botPhotoRevision: bot?.accessRevision };
          const error = draft.attachment ? 'Remove the existing attachment first.' : botMediaError(person, next) ||
            (!canSendVideos && added.some(item => item.kind) && 'Update your node to send GIFs and videos.') ||
            (images.length > maxPhotos && 'Attach up to six items at a time.');
          if (error) {
            discardDesktopMedia(added);
            setError(error);
          } else update(next);
        } catch (error) {
          setError(error instanceof Error ? error.message : 'Couldn’t prepare this media.');
        }
      }
      setPending(count => Math.max(count - 1, 0));
    });
    return () => listener.remove();
  }, [bot, canSendVideos, composerID, drafts, enabled, peer, person, setError, update]);
  const canAttach = enabled && !pending && (drafts.get(peer)?.images?.length ?? 0) < (bot ? 1 : maxPhotos);
  return { composerID, preparing: pending > 0, canAttach, hovering: canAttach && hover };
}

export function PhotoDropFeedback() {
  const c = useColors();
  return <View pointerEvents="none" style={[s.drop, { borderColor: c.primary + '99', backgroundColor: c.primary + '12' }]}>
    <Glass style={s.hint}>
      <Glyph name="photo.badge.plus" color={c.primary} size={18} />
      <Text style={{ color: c.text, fontWeight: '600', fontSize: 13 }}>Add attachment</Text>
    </Glass>
  </View>;
}

// Use exactly the same still for the thumbnail and its send animation.
// A legacy clip or GIF has no poster. Never hand video bytes to Image.
export function draftPoster(image: ChatImage) {
  return image.kind ? macMediaPoster(image) : mediaUri(image, image.jpeg);
}

export function DraftPhotos({ images, items, open, disabled, remove, ref }: {
  images: ChatImage[]; remove: (index: number) => void; ref?: React.Ref<View>;
  items: readonly DesktopMediaItem[];
  open: (item: DesktopMediaItem) => void; disabled: boolean;
}) {
  const c = useColors();
  const strip = useRef<ScrollView>(null);
  const launch = images.some(image => image.kind) ? images.length - 1 : 0;
  return <ScrollView ref={strip} testID="draft-photos" horizontal showsHorizontalScrollIndicator={false}
    style={{ flexGrow: 0 }} contentContainerStyle={s.strip}
    onContentSizeChange={() => strip.current?.scrollToEnd({ animated: true })}>
    {images.map((photo, index) => {
      const item = items.find(entry => entry.index === index);
      const name = (photo.kind === 'gif' ? 'GIF ' : photo.kind ? 'video ' : 'photo ') + (index + 1);
      const poster = draftPoster(photo);
      const unsupported = item && !item.choices.includes(item.quality);
      return <View ref={index === launch ? ref : undefined} key={item?.id ?? 'legacy-' + index} collapsable={false}>
        <View style={[s.thumbnail, { overflow: 'hidden' }]} pointerEvents="none">
          {poster ? <Image style={s.thumbnail} source={{ uri: poster }} /> :
            <ClipSurface style={StyleSheet.absoluteFill} uri={mediaUri(photo, photo.jpeg)} playing={photo.kind === 'gif'} loop={photo.kind === 'gif'} />}
          {photo.kind === 'video' && <View style={[s.remove, { left: 4, bottom: 4, top: undefined, right: undefined }]}>
            <Glyph name="play.fill" color="white" size={10} />
          </View>}
          {unsupported && <View style={[s.warning, { backgroundColor: c.panel }]}>
            <Glyph name="exclamationmark.triangle.fill" color={c.error} size={14} />
          </View>}
          {images.length > 1 && <View style={[s.ordinal, { backgroundColor: c.primary }]}>
            <Text style={{ fontSize: 11, fontWeight: '600', color: c.onPrimary }}>{index + 1}</Text>
          </View>}
        </View>
        {item && <MacPressable testID={'draft-media-preview-' + index} accessibilityRole="button"
          accessibilityLabel={'Preview ' + name}
          accessibilityValue={{ text: unsupported ? 'Choose quality' : mediaQualityLabel(item.quality) }}
          disabled={disabled} focusable={!disabled} onPress={() => open(item)} highlight="#0002"
          style={[StyleSheet.absoluteFill, { cursor: 'pointer', borderRadius: s.thumbnail.borderRadius }]} />}
        <MacPressable accessibilityRole="button" accessibilityLabel={'Remove ' + name} disabled={disabled}
          focusable={!disabled} onPress={() => remove(index)} style={({ pressed }) => [s.remove, pressed && { opacity: 0.7 }]}>
          <Glyph name="xmark" color="white" size={12} />
        </MacPressable>
      </View>;
    })}
  </ScrollView>;
}

const s = StyleSheet.create({
  drop: { ...StyleSheet.absoluteFill, zIndex: 4, margin: 5, borderRadius: 17, borderWidth: 2,
    alignItems: 'center', justifyContent: 'center' },
  hint: { flexDirection: 'row', alignItems: 'center', height: 36, paddingHorizontal: 15, gap: 8 },
  ...draftPhotoStyles,
  ordinal: { position: 'absolute', left: 4, top: 4, width: g.ordinal, height: g.ordinal, borderRadius: g.ordinal / 2,
    alignItems: 'center', justifyContent: 'center' },
  warning: { position: 'absolute', right: 4, bottom: 4, width: 23, height: 23, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center' },
  remove: { ...draftPhotoStyles.remove, cursor: 'pointer' },
});
