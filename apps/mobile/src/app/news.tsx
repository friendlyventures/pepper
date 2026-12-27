import { Image } from 'expo-image';
import { useIsFocused, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Pressable, StyleSheet, Text, View, type FlatListProps } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { useChat } from '../../chatContext';
import { ChatBackBadge } from '../../ChatBackBadge';
import { ChatsFrame, newsChannel, useDetailRail } from '../../screens/ChatList';
import { conversationHeaderTop } from '../../screens/ConversationHeader';
import { ClipSurface } from '../../screens/MessageClip';
import { useScreen } from '../../screens/Screen';
import { SymbolView } from '../../screens/symbols';
import { actionSize, mediaControl, themedStyles } from '../../screens/theme';
import { Chip } from '../../screens/TranscriptDates';
import { BackButton, ControlSurface, IconButton, NewsAvatar, noScrollIndicators } from '../../screens/ui';
import { showAlert } from '../../showAlert';
import { startsNewDay } from '../../transcriptDates';
import { type NewsPost, usePepperNews } from '../../usePepperNews';

export default function NewsScreen() {
  return <ChatsFrame selected={newsChannel}>{split => <Channel split={split} />}</ChatsFrame>;
}

const visibility = { viewAreaCoveragePercentThreshold: 20, minimumViewTime: 200 };

function Channel({ split }: { split: boolean }) {
  const { s, color, base } = useStyles();
  const { chatBar, vertical, bottom } = useScreen();
  const { left, right } = useDetailRail(split);
  const router = useRouter();
  const { unreadByPeer } = useChat();
  const { subscribed, posts, latest, unread, markRead, setSubscribed, loading, failed, retry } = usePepperNews();
  const timeline = useMemo(() => [...posts].reverse(), [posts]);
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [visible, setVisible] = useState<number[]>([]);
  const onViewableItemsChanged = useCallback<NonNullable<FlatListProps<NewsPost>['onViewableItemsChanged']>>(({ viewableItems }) => {
    setVisible(viewableItems.map(token => token.item.id));
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => sub.remove();
  }, []);
  const active = focused && foreground && subscribed;
  useEffect(() => {
    if (active && unread && latest && visible.includes(latest.id)) markRead();
  }, [active, unread, latest, visible, markRead]);
  useEffect(() => {
    // Another device may leave the channel while this screen is behind Settings.
    if (focused && !subscribed) {
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
  }, [focused, subscribed, router]);

  const top = conversationHeaderTop(vertical);
  const leave = () => showAlert('Unsubscribe from Pepper News?', 'You can subscribe again in Settings → Chats.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Unsubscribe', style: 'destructive', onPress: () => setSubscribed(false) },
  ]);
  if (!subscribed) return null;
  return <View style={[base.screen, { marginLeft: left, marginRight: right }]}>
    <FlatList {...noScrollIndicators} testID="pepper-news" data={timeline} inverted
      keyExtractor={post => String(post.id)} initialNumToRender={4} windowSize={5}
      contentContainerStyle={{ paddingTop: bottom + 12, paddingBottom: top + (chatBar?.marginTop ?? 0) + actionSize + 10 }}
      maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 12 }}
      onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={visibility}
      renderItem={({ item, index }) => <View style={s.entry}>
        {startsNewDay(timeline[index + 1]?.publishedAt, item.publishedAt) && <Chip stamp={item.publishedAt} />}
        <View style={s.bubble}>
          {item.media && <FeatureMedia media={item.media} active={active && visible.includes(item.id)} />}
          <Text selectable style={s.caption}><Text style={s.title}>{item.title}</Text>{'\n'}{item.body}</Text>
        </View>
      </View>}
      ListEmptyComponent={failed
        ? <Pressable accessibilityRole="button" onPress={retry} style={s.retry}>
          <Text style={base.copy}>Couldn’t load Pepper News.</Text>
          <Text style={[base.title, { color: color.primary }]}>Try again</Text>
        </Pressable>
        : loading ? <ActivityIndicator color={color.primary} />
          : <Text style={[base.copy, { textAlign: 'center' }]}>No updates yet.</Text>} />
    <View style={[s.header, chatBar, { top }]} pointerEvents="box-none">
      {!split && !vertical && <ChatBackBadge counts={unreadByPeer} peer={newsChannel} colors={color}>
        {label => <BackButton label={label} />}
      </ChatBackBadge>}
      <View style={s.channel}>
        <ControlSurface radius={actionSize / 2} fallback={color.surface} />
        <NewsAvatar size={32} />
        <Text accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.4} style={s.label}>Pepper News</Text>
        <SymbolView name="checkmark.seal.fill" size={16} tintColor={color.primary} />
      </View>
      <IconButton name="ellipsis" label="Unsubscribe from Pepper News" testID="pepper-news-options" onPress={leave} />
    </View>
  </View>;
}

type Media = NonNullable<NewsPost['media']>;

function FeatureMedia({ media, active }: { media: Media; active: boolean }) {
  const reduced = useReducedMotion();
  const [playing, setPlaying] = useState(!reduced);
  const [failed, setFailed] = useState(false);
  const { s } = useStyles();
  const size = { aspectRatio: media.width / media.height };
  const poster = <Image source={media.image} accessibilityLabel={media.alt} contentFit="contain" style={StyleSheet.absoluteFill} />;
  if (!media.video) return <View style={size}>{poster}</View>;
  const play = active && playing && !failed;
  return <Pressable accessibilityRole="button" style={size} testID="pepper-news-video"
    accessibilityLabel={(failed ? 'Retry' : play ? 'Pause' : 'Play') + ' video. ' + media.alt}
    onPress={() => { setFailed(false); setPlaying(!play); }}>
    {active && (playing || !reduced) && !failed
      ? <InlineVideo uri={media.video} poster={poster} playing={play} loop={!reduced} end={() => setPlaying(false)} fail={() => setFailed(true)} />
      : poster}
    {!play && <View style={s.play}>
      <SymbolView name={failed ? 'arrow.clockwise' : 'play.fill'} size={18} tintColor={mediaControl.ink} />
    </View>}
  </Pressable>;
}

function InlineVideo({ uri, poster, playing, loop, end, fail }: {
  uri: string; poster: React.ReactNode; playing: boolean; loop: boolean; end: () => void; fail: () => void;
}) {
  const [ready, setReady] = useState(false);
  return <>
    <ClipSurface uri={uri} gif={false} loop={loop} previewMuted playing={playing} onEnd={end} fail={fail} onReady={() => setReady(true)} />
    {!ready && poster}
  </>;
}

const useStyles = themedStyles(({ color, base }) => StyleSheet.create({
  header: { position: 'absolute', start: 14, end: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  channel: { flexDirection: 'row', alignItems: 'center', height: actionSize, flexShrink: 1, gap: 8,
    paddingStart: (actionSize - 32) / 2, paddingEnd: 12, marginEnd: 'auto' },
  label: { ...base.title, flexShrink: 1 },
  entry: { gap: 10, paddingVertical: 5, paddingHorizontal: 14 },
  bubble: { backgroundColor: color.surface, borderRadius: 20, borderBottomStartRadius: 6,
    overflow: 'hidden', width: '93%', maxWidth: 384 },
  caption: { fontSize: 16, lineHeight: 22, color: color.text, paddingHorizontal: 14, paddingVertical: 12 },
  title: { fontWeight: '700' },
  play: { ...base.action, position: 'absolute', end: 10, bottom: 10, backgroundColor: mediaControl.fill },
  retry: { ...base.center, gap: 8, padding: 20 },
}));
