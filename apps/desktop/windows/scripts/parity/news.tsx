import { useEffect, useRef } from 'react';
import { News } from '../../src/News';

const posts = Array.from({ length: 8 }, (_, index) => ({
  id: index + 1, publishedAt: Date.UTC(2026, 11, index + 1),
  title: 'New in Pepper',
  body: 'Open a shared photo, then choose Show in Chat to see the messages around it.',
}));
const latest = posts[posts.length - 1];

function reader(mode: 'open' | 'background' | 'history') {
  return function Reader() {
    const reads = useRef(0);
    useEffect(() => {
      if (mode === 'history') document.querySelector('.win-news .win-list')!.scrollTop = 0;
      const check = setTimeout(() => {
        const expected = mode === 'open' ? 1 : 0;
        if (reads.current !== expected) throw Error(`News ${mode}: expected ${expected} reads, got ${reads.current}`);
      }, 650);
      return () => clearTimeout(check);
    }, []);
    return <News active={mode !== 'background'} close={() => {}} news={{
      supported: true, subscribed: true, loading: false, failed: false, posts, latest,
      unread: 1, retry() {}, setSubscribed() {}, markRead() { reads.current++; },
    }} />;
  };
}

// Eight fractional timestamp heights put the end of the list slightly beyond
// the last scrollable pixel, even when the whole caption is visible.
export const cases = {
  'news-open-375': reader('open'), 'news-open': reader('open'),
  'news-background': reader('background'), 'news-history-375': reader('history'),
};
