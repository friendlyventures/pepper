import { Image } from 'expo-image';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { useChat } from '../../chatContext';
import { openLink } from '../../links/MessageText';
import { canShowInChat, galleryKey } from '../../mediaGallery';
import { type MediaAnchor, PhotoPresentation, usePhotoSource } from '../../MessagePhoto';
import { DownloadProgress } from '../../TransferProgress';
import { mediaLabel, type Message } from '../../model';
import { AttachmentRow } from '../../screens/AttachmentRow';
import { VideoBadge, useVideoBadge } from '../../screens/VideoBadge';
import { ClipThumbnail } from '../../screens/MessageClip';
import { MotionBadge } from '../../screens/MotionBadge';
import { Screen, useScreen } from '../../screens/Screen';
import { MediaButton, useShowInChat } from '../../screens/ShowInChat';
import { SymbolView } from '../../screens/symbols';
import { mediaControl, themedStyles } from '../../screens/theme';
import { IconButton, noScrollIndicators } from '../../screens/ui';
import { type SharedItem, type SharedKind, sharedKinds, sharedLabel, sharedLinkDetails } from '../../sharedMedia';
import { useSharedMedia } from '../../useSharedMedia';

type Anchors = Map<string, MediaAnchor>;

function Tile({ message, anchors, focused, jump }: { message: Message; anchors: Anchors; focused: boolean; jump?: () => void }) {
  const { base, s } = useStyles();
  const viewer = useContext(PhotoPresentation);
  const thumbnail = useRef<React.ComponentRef<typeof View>>(null);
  const key = galleryKey(message);
  const badge = useVideoBadge(message, focused && !viewer?.viewing);
  useLayoutEffect(() => {
    anchors.set(key, { thumbnail });
    return () => { anchors.delete(key); };
  }, [anchors, key]);

  function open(uri?: string) {
    viewer?.present({ message, thumbnail, uri, anchors });
  }

  return <View ref={thumbnail} collapsable={false}
    style={[StyleSheet.absoluteFill, { opacity: viewer?.active === key ? 0 : 1 }]}>
    {message.image?.kind ? (
      <MediaButton tile onShowInChat={jump} accessibilityRole="button" accessibilityLabel={badge ? `Open video, ${badge}` : 'Open ' + mediaLabel(message.image)}
        onPress={() => open()} style={[base.center, s.fill]}>
        <ClipThumbnail message={message} focused={focused} viewing={!!viewer?.viewing} />
        <VideoBadge label={badge} tile />
        <View style={s.play}>
          {message.image.kind === 'gif' ? <Text style={s.gif}>GIF</Text> :
            <SymbolView name="play.fill" size={12} tintColor={mediaControl.ink} />}
        </View>
      </MediaButton>
    ) : <Photo message={message} open={open} jump={jump} />}
  </View>;
}

function Photo({ message, open, jump }: { message: Message; open: (uri: string) => void; jump?: () => void }) {
  const { base, s } = useStyles();
  const { source, failed, retry } = usePhotoSource(message);
  const label = message.image?.motionSize ? 'Open Live Photo' : 'Open photo';
  return <MediaButton tile onShowInChat={jump} accessibilityRole="button"
    accessibilityLabel={source === undefined ? 'Loading photo' : source ? label : 'Retry loading photo'}
    onPress={source === undefined ? undefined : () => source ? open(source) : retry()}
    style={({ pressed }) => [s.fill, base.center, !source && pressed && base.pressed]}>
    {source === undefined ? <DownloadProgress message={message} /> : source ?
      <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory" onError={failed} />
      : <Text style={base.copy}>Retry</Text>}
    {!!source && !!message.image?.motionSize && <MotionBadge compact />}
  </MediaButton>;
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const thumbnailSize = 58;
const linkGap = 12;

function LinkRow({ url, message, jump }: { url: string; message: Message; jump?: () => void }) {
  const { base, color, s } = useStyles();
  const { title, host, subtitle, image, initial, swatch } = sharedLinkDetails(message, url);
  const posted = date.format(message.createdAt);
  return (
    <MediaButton onShowInChat={jump} accessibilityRole="link" accessibilityLabel={[title, subtitle, url, posted].filter(Boolean).join(', ')}
      onPress={() => openLink({ href: url, host, text: url })}
      style={({ pressed }) => [s.link, pressed && base.pressed]}>
      <View style={[base.center, s.thumbnail, { backgroundColor: color[swatch] }]}>
        <Text style={s.letter} allowFontScaling={false}>{initial}</Text>
        {image && <Image accessible={false} source={image} style={StyleSheet.absoluteFill}
          contentFit="cover" cachePolicy="memory" recyclingKey={url} />}
      </View>
      <View style={s.details}>
        <Text style={base.title} numberOfLines={2}>{title}</Text>
        {!!subtitle && <Text style={s.subtitle} numberOfLines={1}>{subtitle}</Text>}
        <View style={s.metadata}>
          {host !== title && <Text style={[base.note, s.host]} numberOfLines={1} ellipsizeMode="middle">{host}</Text>}
          <Text style={base.note}>{posted}</Text>
        </View>
      </View>
    </MediaButton>
  );
}

function LinkSeparator() {
  const { s } = useStyles();
  return <View style={s.separator} />;
}

const itemKey = (item: SharedItem) => galleryKey(item.message) + ':' + item.ordinal;

export default function SharedMedia() {
  const { peer, kind } = useLocalSearchParams<{ peer: string; kind: SharedKind }>();
  const router = useRouter();
  const showInChat = useShowInChat();
  const chat = useChat();
  const contact = chat.contacts.find(person => person.id === peer);
  const allowed = contact && sharedKinds.includes(kind);
  const { items, loadMore, loading } = useSharedMedia(allowed ? peer : '', chat, kind);
  const { vertical, bottom, paddingLeft, paddingRight } = useScreen();
  const { width } = useWindowDimensions();
  const { base, s, color } = useStyles();
  const anchors = useRef<Anchors>(new Map()).current;
  const [visible, setVisible] = useState(new Set<string>());
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  const grid = kind === 'photos' || kind === 'videos' || kind === 'gifs';
  const columns = grid ? Math.max(3, Math.floor((width - paddingLeft - paddingRight) / 112)) : 1;
  const track = useCallback(({ viewableItems }: { viewableItems: { item: SharedItem }[] }) => {
    setVisible(new Set(viewableItems.map(token => itemKey(token.item))));
  }, []);

  return (
    <Screen title={allowed ? sharedLabel(kind) : 'Shared media'} extendBottom
      navigation={!vertical && <IconButton name="chevron.left" label="Back to details"
        onPress={() => router.canGoBack() ? router.back() : router.replace('/')} />}>
      <FlatList {...noScrollIndicators} key={columns} numColumns={columns} data={items}
        contentInsetAdjustmentBehavior="never" keyExtractor={itemKey} onEndReached={loadMore}
        onViewableItemsChanged={grid || kind === 'files' ? track : undefined} extraData={visible}
        contentContainerStyle={[!grid && s.list, { paddingBottom: bottom + 24 }]}
        ItemSeparatorComponent={kind === 'links' ? LinkSeparator : undefined}
        ListEmptyComponent={loading ? <ActivityIndicator style={s.empty} color={color.primary} /> :
          <Text style={[base.copy, s.empty]}>{allowed ? 'No items left' : 'Chat unavailable'}</Text>}
        renderItem={({ item }) => {
          const jump = canShowInChat(item.message) ? () => showInChat(peer, item.message) : undefined;
          if (grid) return (
            <View style={[s.tile, { width: (100 / columns) + '%' }]}>
              {visible.has(itemKey(item)) && <Tile message={item.message} anchors={anchors} focused={focused} jump={jump} />}
            </View>
          );
          if (item.url) return <LinkRow url={item.url} message={item.message} jump={jump} />;
          return <View style={s.file}>
            <AttachmentRow onShowInChat={jump} message={item.message} loadAttachment={chat.loadAttachment}
              visible={focused && visible.has(itemKey(item))} />
          </View>;
        }}
      />
    </Screen>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  fill: { flex: 1 },
  list: { width: '100%', maxWidth: 620, alignSelf: 'center', paddingHorizontal: 18 },
  empty: { textAlign: 'center', marginTop: 40 },
  tile: { aspectRatio: 1, overflow: 'hidden', borderColor: color.background, borderWidth: 1, backgroundColor: color.background },
  play: { position: 'absolute', bottom: 5, left: 5, backgroundColor: mediaControl.fill, paddingHorizontal: 6,
    minHeight: 21, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  gif: { fontSize: 10, fontWeight: '700', color: mediaControl.ink },
  link: { flexDirection: 'row', gap: linkGap, alignItems: 'center', paddingVertical: 13 },
  thumbnail: { width: thumbnailSize, height: thumbnailSize, borderRadius: 13, overflow: 'hidden' },
  letter: { color: color.text, fontSize: 25, fontWeight: '600' },
  details: { flex: 1, gap: 2 },
  subtitle: { fontSize: 14, color: color.muted },
  metadata: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 10, marginTop: 1 },
  host: { color: color.primary, fontWeight: '500' },
  separator: { height: StyleSheet.hairlineWidth, marginStart: thumbnailSize + linkGap, backgroundColor: color.line },
  file: { paddingVertical: 10 },
}));
