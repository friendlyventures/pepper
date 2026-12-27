import React, { useRef, useState } from 'react';
import { Image, requireNativeComponent, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';
import type { NewsPost, PepperNews } from '../../../mobile/usePepperNews';
import { NewsAvatar } from '../../../mobile/NewsAvatar';
import { newsCardWidth, newsDate, newsOptions, newsTitle } from '../../shared/news';
import { useNewsClip, useNewsReader } from '../../shared/useNewsReader';
import { ClipSurface } from './Clips';
import { Button, Glyph, MacPressable, OverlayScroller, s, useColors } from './ui';

const NewsMenu = requireNativeComponent<ViewProps & {
  channelOptions: typeof newsOptions; contentTintColor: string; onUnsubscribe: () => void;
}>('PepperNewsMenu');

function NewsMedia({ media, visible, active, reduced, transitioning }: {
  media: NonNullable<NewsPost['media']>; visible: boolean; active: boolean; reduced: boolean; transitioning?: boolean;
}) {
  const video = media.video;
  const { mounted, playing, loop, stop, toggle } = useNewsClip(active && visible && !!video, reduced);
  // Freeze the outgoing frame on Back, including a reversed slide. A new
  // pane has only its poster, so no decoder starts until it settles.
  const [showClip, setShowClip] = useState(false);
  if (!transitioning && showClip !== mounted) setShowClip(mounted);
  const frame = { width: '100%' as const, aspectRatio: media.width / media.height };
  const poster = visible && <Image source={{ uri: media.image }} style={StyleSheet.absoluteFill} accessibilityLabel={media.alt} />;
  if (!video) return <View style={frame}>{poster}</View>;
  return <MacPressable focusable accessibilityRole="button" accessibilityLabel={(playing ? 'Pause' : 'Play') + ' video. ' + media.alt}
    onPress={toggle} style={[frame, s.center, { cursor: 'pointer' }]}>
    {poster}
    {showClip && <ClipSurface key={String(loop)} style={StyleSheet.absoluteFill} uri={'pepper-news:' + video} playing={playing} loop={loop}
      muted onDecodeError={stop} onPlaybackEnd={stop} />}
    {visible && active && !playing && <View style={[s.center, styles.play]}><Glyph name="play.fill" color="white" size={17} /></View>}
  </MacPressable>;
}

export function News({ news, active, close, reduced, transitioning }: {
  news: PepperNews; active: boolean; close: () => void; reduced: boolean; transitioning?: boolean;
}) {
  const c = useColors();
  const list = useRef<ScrollView>(null);
  // Show the poster during the slide. Start playback and the read timer
  // only when the channel has settled into place.
  const settled = active && !transitioning;
  const seen = useNewsReader(news, settled);
  const frames = useRef(new Map<number, { y: number; height: number; width: number }>());
  const viewport = useRef({ top: 0, height: 0, content: 0, opened: false }).current;
  const [visible, setVisible] = useState<number[]>([]);

  function update() {
    if (!viewport.height || !viewport.content) return;
    if (!viewport.opened) {
      viewport.opened = true;
      viewport.top = Math.max(0, viewport.content - viewport.height);
      list.current?.scrollToEnd({ animated: false });
    }
    const bottom = viewport.top + viewport.height;
    const ids = news.posts.filter(post => {
      const frame = frames.current.get(post.id);
      if (!frame || !post.media) return false;
      const mediaHeight = frame.width * post.media.height / post.media.width;
      return frame.y < bottom && frame.y + mediaHeight > viewport.top;
    }).map(post => post.id);
    setVisible(old => old.length === ids.length && old.every((id, i) => id === ids[i]) ? old : ids);
    const last = news.latest && frames.current.get(news.latest.id);
    seen(last && last.y + last.height <= bottom + 1 && last.y + last.height > viewport.top
      ? news.latest?.id : undefined);
  }

  return <View style={s.fill}>
    <View style={[s.row, { padding: 8 }]}>
      <Button label="Back" onPress={close}><Glyph name="chevron.left" color={c.muted} size={14} /></Button>
      <NewsAvatar size={28} />
      <View style={[s.fill, s.row, { gap: 4 }]}>
        <Text accessibilityRole="header" accessibilityLabel="Pepper News, official channel" numberOfLines={1}
          style={[s.name, { color: c.text, flexShrink: 1 }]}>{newsTitle}</Text>
        <Glyph name="checkmark.seal.fill" color={c.primary} size={15} />
      </View>
      <NewsMenu style={{ width: 32, height: 30 }} channelOptions={newsOptions}
        contentTintColor={c.muted} onUnsubscribe={() => news.setSubscribed(false)} />
    </View>
    <ScrollView ref={list} showsVerticalScrollIndicator={false} style={s.fill} scrollEventThrottle={48}
      contentContainerStyle={styles.posts}
      onLayout={event => { viewport.height = event.nativeEvent.layout.height; update(); }}
      onContentSizeChange={(_, height) => { viewport.content = height; update(); }}
      onScroll={({ nativeEvent }) => { viewport.top = nativeEvent.contentOffset.y; update(); }}>
      <OverlayScroller />
      {news.posts.map(post => <View key={post.id} style={[styles.card, { backgroundColor: c.surface }]}
        onLayout={({ nativeEvent }) => { frames.current.set(post.id, nativeEvent.layout); update(); }}>
        {post.media && <NewsMedia media={post.media} visible={visible.includes(post.id)} active={settled}
          transitioning={transitioning} reduced={reduced} />}
        <View style={styles.caption}>
          <Text selectable style={[styles.title, { color: c.text }]}>{post.title}</Text>
          <Text selectable style={{ color: c.text, fontSize: 14, lineHeight: 20 }}>{post.body}</Text>
          <Text style={[s.tiny, { color: c.muted, textAlign: 'right' }]}>{newsDate(post.publishedAt)}</Text>
        </View>
      </View>)}
      {news.failed && <Button label="Refresh news" onPress={news.retry} />}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  posts: { paddingHorizontal: 14, paddingTop: 8, alignItems: 'center', flexGrow: 1, justifyContent: 'flex-end' },
  card: { maxWidth: newsCardWidth, width: '100%', overflow: 'hidden', borderRadius: 16, borderBottomLeftRadius: 5, marginBottom: 14 },
  caption: { paddingTop: 11, paddingHorizontal: 13, paddingBottom: 9, gap: 4 },
  title: { fontWeight: '600', fontSize: 15, lineHeight: 20 },
  play: { borderRadius: 20, width: 40, height: 40, backgroundColor: '#0008' },
});
