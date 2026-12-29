import { BadgeCheck, ChevronLeft, Ellipsis, Play } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { NewsPost, PepperNews } from '../../../mobile/usePepperNews';
import { newsCardWidth, newsDate, newsOptions, newsTitle } from '../../shared/news';
import { useNewsClip, useNewsReader } from '../../shared/useNewsReader';
import { NewsAvatar } from './Avatar';
import { Dialog } from './Dialog';
import { OverlayScrollbar } from './OverlayScrollbar';
import { newsMenu } from './shell';
import './news.css';

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
function observeMotion(update: () => void) {
  motion.addEventListener('change', update);
  return () => motion.removeEventListener('change', update);
}

export function NewsTitle() {
  return <span className="win-news-title"><bdi>{newsTitle}</bdi>
    <BadgeCheck aria-hidden size={16} fill="var(--primary)" color="var(--onPrimary)" strokeWidth={2.2} />
  </span>;
}

function NewsMedia({ media, active }: { media: NonNullable<NewsPost['media']>; active: boolean }) {
  const frame = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const reduced = useSyncExternalStore(observeMotion, () => motion.matches);
  const clip = useNewsClip(active && visible, reduced);
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    if (!clip.playing) player.pause();
    else void player.play().catch(() => {
      if (video.current === player && player.paused && !player.ended) clip.stop();
    });
  }, [clip.playing, clip.stop, media.video]);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.05 });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [media.video]);
  const poster = <img src={media.image} alt={media.alt} width={media.width} height={media.height}
    loading="lazy" draggable={false} referrerPolicy="no-referrer" crossOrigin="anonymous" />;
  if (!media.video) return poster;
  return <button ref={frame} onClick={clip.toggle} aria-label={(clip.playing ? 'Pause' : 'Play') + ' video. ' + media.alt}>
    {poster}
    {clip.mounted && <video ref={video} src={media.video} playsInline muted loop={clip.loop} crossOrigin="anonymous"
      disablePictureInPicture onEnded={clip.stop} onError={clip.stop} />}
    {!clip.playing && <span><Play size={17} fill="currentColor" /></span>}
  </button>;
}

export function News({ news, active, close }: { news: PepperNews; active: boolean; close: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const cancel = () => setConfirming(false);
  async function options(button: HTMLButtonElement) {
    const { left, bottom } = button.getBoundingClientRect();
    if (await newsMenu(Math.round(left), Math.round(bottom)) && button.isConnected) setConfirming(true);
  }
  const list = useRef<HTMLDivElement>(null);
  const lastDate = useRef<HTMLTimeElement>(null);
  const seen = useNewsReader(news, active && !confirming);
  useLayoutEffect(() => {
    const node = list.current!;
    node.scrollTop = node.scrollHeight;
    node.focus({ preventScroll: true });
  }, []);
  const id = news.latest?.id;
  useEffect(() => {
    // Fractional row heights can leave a zero-height end marker beyond
    // Chromium's maximum scroll offset. Observe the caption's date instead.
    const date = lastDate.current;
    if (!date) return;
    const observer = new IntersectionObserver(entries => {
      seen(entries.at(-1)?.intersectionRatio === 1 ? id : undefined);
    }, { root: list.current, threshold: 1 });
    observer.observe(date);
    return () => observer.disconnect();
  }, [id, seen]);
  return <section className="win-news" aria-label={newsTitle}>
    <header>
      <button aria-label="Back" onClick={close} title="Back (Esc)"><ChevronLeft size={17} /></button>
      <NewsAvatar size={28} />
      <h1 aria-label="Pepper News, official channel"><NewsTitle /></h1>
      <button aria-label={newsOptions.label} title={newsOptions.label} aria-haspopup="menu"
        onClick={event => options(event.currentTarget)}><Ellipsis size={19} aria-hidden /></button>
    </header>
    <div className="win-list" ref={list} tabIndex={0} aria-label="Posts">
      <OverlayScrollbar />
      <div className="win-news-posts" style={{ maxWidth: newsCardWidth }}>
        {news.posts.map(post => <article key={post.id}>
          {post.media && <NewsMedia media={post.media} active={active} />}
          <div>
            <h2>{post.title}</h2>
            <p>{post.body}</p>
            <time ref={post.id === id ? lastDate : undefined} dateTime={new Date(post.publishedAt).toISOString()}>
              {newsDate(post.publishedAt)}
            </time>
          </div>
        </article>)}
        {news.failed && <button onClick={news.retry}>Refresh news</button>}
      </div>
    </div>
    {confirming && <Dialog data-glass="panel" className="chat-confirm" dismiss={cancel}
      aria-labelledby="news-leave-title" aria-describedby="news-leave-detail">
      <div className="win-form">
        <h2 id="news-leave-title">{newsOptions.title}</h2>
        <p id="news-leave-detail">{newsOptions.detail}</p>
        <div className="win-buttons">
          <button className="win-action" data-initial-focus onClick={cancel}>{newsOptions.cancel}</button>
          <button className="win-action danger" onClick={() => {
            cancel();
            news.setSubscribed(false);
          }}>{newsOptions.action}</button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
