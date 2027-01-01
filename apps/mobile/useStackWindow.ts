import { useState } from 'react';

// Rapid steps can move the selected index four or five places ahead of
// the visible cover. Retain previously mounted neighbors until the album
// changes. Albums have at most six photos, so these windows always overlap.
export function useStackWindow(members: string, index: number) {
  const [window, setWindow] = useState({ members, first: index, last: index });
  const first = members === window.members ? Math.min(index, window.first) : index;
  const last = members === window.members ? Math.max(index, window.last) : index;
  if (members !== window.members || first !== window.first || last !== window.last) {
    setWindow({ members, first, last });
  }
  return (slot: number) => slot >= first - 3 && slot <= last + 3;
}
