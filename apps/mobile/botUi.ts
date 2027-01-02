import type { BotBlock, BotFeedback, BotMenuItem } from './botBlock';
import type { CollectionPack } from './collectionPack';

export type { BotBlock, BotFeedback, BotMenuItem, BotPrompt } from './botBlock';

export type BotView = {
  /** Opaque, scoped node key. A worker's viewId alone is not unique. */
  id: string;
  viewId: string;
  botId: string;
  botName: string;
  surface: 'tab' | 'message' | 'keyboard';
  title: string;
  fallback: string;
  blocks: BotBlock[];
  /** Local, validated content for this approved view only. Never sent on the wire. */
  packs?: ReadonlyMap<string, CollectionPack>;
  menu?: BotMenuItem[];
  /** Account progress on a public tab, independent of its revision or badge. */
  cursor?: number;
  seenCursor?: number;
  /** Transient notice tied to this bot's tab. Never a transcript message. */
  noticeFor?: string;
  revision: number;
  /** Client key for form state only. Callbacks always use the current revision. */
  contentVersion?: number;
  /** Unix seconds, anchored to first publication. */
  created: number;
  // Account time in milliseconds of the last notifying publication, even after read.
  alertAt?: number;
  /** Last accepted action by this account, in milliseconds. Independent of unread. */
  interactedAt?: number;
  /** Node-issued marker for a scoped, non-archived card in this bot's DM. */
  direct?: true;
  /** Direct cards can arrive in the same second as their triggering DM. */
  createdMs?: number;
  private: boolean;
  /** Decorates a durable direct message matching both id and sender. */
  archive?: boolean;
  open: boolean;
  openRequestId?: string;
  feedbackOnly?: true;
  notify: boolean;
  unread: boolean;
  alerts: boolean;
  /** Group creator's scoped app grant. Absent on ordinary published tabs. */
  groupAppRevision?: string;
  instanceOf?: string;
  approved: boolean;
  canApprove: boolean;
  /** May be offered to a group creator. This flag alone never hides Chat. */
  supportsAppOnly?: boolean;
  /** Creator may approve and activate this pending group tab atomically. */
  directAppOnly?: boolean;
  /** Confirmed by the authenticated home node for this conversation. */
  appOnly?: boolean;
};

export type BotConversation = {
  loadPack?(view: BotView): void;
  tabs: BotView[];
  selected?: BotView;
  /** Takes precedence over temporary Chat navigation and the saved selection. */
  appOnly?: BotView;
  keyboards: BotView[];
  messages: BotView[];
  notices: BotView[];
  approvals: BotView[];
  pendingGroupApps?: BotView[];
  /** In-memory request to supersede a temporary Chat destination once. */
  tabVisit?: { view: BotView; local: boolean; consume: () => boolean };
  loading: boolean;
  pending?: string;
  error?: string;
  quickAdd?: (view: BotView) => {
    pending: number; error: string; draft: string; setDraft(value: string): void;
    send(value: string): boolean; retry(): void; discard(): void;
  };
  /** Only explicit tab choices persist. Jumps to messages temporarily show Chat. */
  select: (tab?: BotView, local?: boolean) => void;
  /** Release queued activity reads when the tab is covered or left. */
  seen: (view: BotView) => void | (() => void);
  /** Take a live keyboard request once, including requests we suppress. */
  consume: (view: BotView) => boolean;
  alerts: (view: BotView, enabled: boolean) => void;
  approve: (view: BotView, enabled: boolean) => Promise<void>;
  setAppOnly: (view: BotView, enabled: boolean) => Promise<void>;
  /** Resolves on enqueue. Worker feedback is optional and never replayed. */
  invoke: (view: BotView, actionId: string, fields?: Record<string, string>,
    onFeedback?: (result: BotFeedback) => void) => Promise<void>;
};

export function tabUnread(bot: BotConversation | undefined, tab: BotView): boolean {
  return tab.approved && (tab.unread || !!bot?.notices?.some(v => v.unread && v.botId === tab.botId &&
    v.noticeFor === tab.viewId && v.viewId === 'notice:' + tab.id));
}

/** Only the group creator can choose an app or restore the current chat. */
export function appOnlyOptions(bot: BotConversation): BotView[] {
  const candidates = bot.appOnly ? [bot.appOnly] : [...bot.tabs, ...bot.approvals];
  return candidates.filter(view => view.surface === 'tab' && !view.private && view.canApprove && view.supportsAppOnly);
}

export type BotUI = {
  focus: (peer: string) => () => void;
  forPeer: (peer: string) => BotConversation | undefined;
};

export type BotPreference =
  | { action: 'select'; id: string | null; seq: number }
  | { action: 'alerts'; id: string; enabled: boolean; seq: number };

export type BotCommand = { peer: string } & (
  | BotPreference
  | { action: 'pack'; id: string; revision: number; pack: string; offset: number }
  | { action: 'sync' }
  | { action: 'seen'; id: string; revision: number }
  | { action: 'approve' | 'appOnly'; id: string; enabled: boolean }
  | { action: 'activateApp'; id: string; revision: number }
  | { action: 'invoke'; id: string; revision: number; requestId: string; actionId: string; fields: Record<string, string> }
);
