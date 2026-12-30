import { Component, type ReactNode } from 'react';
import { removedRowKeys } from './layout';
import { albumKey, type AlbumRow } from '../../mobile/albums';
import { canShowInChat, hasChatMessage } from '../../mobile/mediaGallery';
import type { ChatsProps } from '../../mobile/model';

// The gap closes quickly, then settles without bouncing while the grains disperse.
export const closeGap = { duration: 350, curve: [.37, .69, .205, 1] } as const;

type Props = {
  chat: ChatsProps;
  peer: string;
  rows: readonly AlbumRow[];
  beforeRemoval?: (keys: string[]) => void;
  children: ReactNode;
};

// Observe the commit, not the delete request. Responses may precede or follow
// the UI update, and one update can remove several rows on any paired device.
export class DeletionMotion extends Component<Props> {
  getSnapshotBeforeUpdate(previous: Props) {
    const { chat, peer, rows, beforeRemoval } = this.props;
    if (!beforeRemoval || !previous.beforeRemoval || rows === previous.rows ||
        previous.peer !== peer || previous.chat.account.id !== chat.account.id ||
        // A pager-only update never needs an archive lookup.
        (previous.chat.history === chat.history && previous.chat.messages === chat.messages) ||
        chat.connection === 'revoked') return null;

    const removed = removedRowKeys(previous.rows, rows, albumKey,
      row => canShowInChat(row) && !(row.album ?? [row]).some(item => hasChatMessage(chat, peer, item)));
    if (removed.length) beforeRemoval(removed);
    return null;
  }

  // React requires the update lifecycle with a snapshot. Each platform
  // applies the recorded offsets after its own scroll anchor has moved.
  componentDidUpdate() {}
  render() { return this.props.children; }
}
