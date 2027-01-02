import { useLayoutEffect, useRef, useState } from 'react';
import { useBrowserOpen } from './links/browser';
import { isMovingTile, moveTile } from './tileMoves';
import { quickAddIndex, supportsQuickQuantity } from './quickAddSearch';
import type { BotBlock, TileEdit } from './botBlock';
import type { BotConversation, BotFeedback, BotMenuItem, BotView } from './botUi';

type Options = { scope: string; active: boolean; online: boolean; covered?: boolean };
type Panel = { label: string } | Extract<BotMenuItem, { actionId: string }>;
type Restore = {
  control: string; actionId: string; label: string; detail?: string; revision: number;
  offer?: { label: string; edit: TileEdit; values: string[] };
};
type Local = {
  restore?: Restore;
  key: string;
  panel?: Panel;
  draft: string;
  waiting?: boolean;
  canClose?: boolean;
  feedback?: BotFeedback;
  error?: string;
  quantity?: { actionId: string; value: string; revision: number; groupAppRevision?: string };
};

function sameItem(item: BotMenuItem, panel: Panel) {
  if ('blocks' in item) return !('actionId' in panel) && item.label === panel.label;
  return 'actionId' in panel && item.actionId === panel.actionId && item.label === panel.label &&
    item.prompt?.value === panel.prompt?.value && item.prompt?.field === panel.prompt?.field && item.prompt?.title === panel.prompt?.title &&
    item.prompt?.allowEmpty === panel.prompt?.allowEmpty && item.prompt?.placeholder === panel.prompt?.placeholder &&
    item.prompt?.label === panel.prompt?.label && item.prompt?.submit === panel.prompt?.submit &&
    item.confirm === panel.confirm && item.destructive === panel.destructive;
}

// Edits are separate from the tap action and never appear in the tab menu.
// A changed quantity invalidates a prompt that was opened on older data.
function tileEdits(blocks: BotBlock[]): BotMenuItem[] {
  return blocks.flatMap((block): BotMenuItem[] => {
    if ('blocks' in block) return tileEdits(block.blocks);
    if (block.type !== 'button' || block.disabled || !block.tile?.edit) return [];
    return [{ ...block.tile.edit, label: block.label }];
  });
}

function quantityControl(view: BotView) {
  const input = view.blocks[0];
  if (view.surface === 'tab' && input?.type === 'quickAdd' && supportsQuickQuantity(input)) {
    return JSON.stringify([view.groupAppRevision, input.id, input.actionId, input.field, input.collection]);
  }
}

function boardButtons(view: BotView) {
  return view.blocks.flatMap(row => row.type === 'grid' ? row.blocks : []).filter(
    (cell): cell is Extract<BotBlock, { type: 'button' }> => cell.type === 'button' && !!cell.tile);
}

// Disabled previews are presentational and fail the wire board validator.
// Omit just the locally marked cells (and a now-empty grid's caption)
// when validating a second tap while the first one is still in flight.
function withoutPreviews(blocks: BotBlock[]) {
  const result: BotBlock[] = [];
  for (const block of blocks) {
    if (block.type !== 'grid' || !block.blocks.some(isMovingTile)) {
      result.push(block);
      continue;
    }
    const cells = block.blocks.filter(cell => !isMovingTile(cell));
    const previous = result.at(-1);
    if (cells.length) result.push({ ...block, blocks: cells });
    else if (previous?.type === 'text' && previous.style === 'caption') result.pop();
  }
  return result;
}

// Track only a deliberate secondary-grid move. A shelf pick, an incoming
// change from another shopper and a local preview must never open an editor.
function startRestore(view: BotView, actionId: string): Restore | undefined {
  const control = quantityControl(view);
  if (!control) return;
  const buttons = boardButtons(view);
  const blocks = buttons.some(isMovingTile) ? withoutPreviews(view.blocks) : view.blocks;
  const source = moveTile(blocks, actionId);
  if (source?.style !== 'secondary' || source.tile?.move !== 'primary' ||
      buttons.some(b => b !== source && b.label === source.label)) return;
  return { control, actionId, label: source.label, detail: source.tile?.detail, revision: view.revision };
}

function resolveRestore(view: BotView, intent: Restore): Restore | undefined {
  if (intent.control !== quantityControl(view) || view.revision < intent.revision) return;
  if (view.revision === intent.revision) return intent;
  if (intent.offer) return;
  // Earlier taps may have settled while our tap is still queued.
  const buttons = boardButtons(view);
  if (buttons.some(b => b.actionId === intent.actionId && isMovingTile(b))) return intent;
  if (buttons.some(b => b.actionId === intent.actionId)) return;
  const matches = buttons.filter(b => b.label === intent.label);
  const cell = matches[0];
  const edit = cell?.tile?.edit;
  const input = view.blocks[0];
  if (matches.length !== 1 || cell.style !== 'primary' || cell.tile?.checked || cell.tile?.detail !== intent.detail ||
      !moveTile(view.blocks, cell.actionId) || !edit || input.type !== 'quickAdd' ||
      edit.prompt.field !== input.collection?.quantity) return;
  const index = quickAddIndex(input, view.blocks, undefined, view.packs?.get(input.collection?.pack ?? ''));
  const values = index.quantityChoices(edit.prompt.value);
  if (!values.length || index.activeLabel(cell.label) !== cell.label) return;
  return { ...intent, revision: view.revision, offer: { label: cell.label, edit, values } };
}

export type BotAppKit = ReturnType<typeof useBotAppKit>;

// Advance account progress only after this exact page has settled on screen.
// The visit keeps its first marker even as our acknowledgement comes back.
function useActivity(bot: BotConversation | undefined, view: BotView | undefined, key: string,
  active: boolean, exposed: boolean) {
  const browsing = useBrowserOpen();
  const tab = active && view?.approved && view.surface === 'tab' ? view : undefined;
  const visit = tab && key;
  // Show cached markers offline, but only freeze the first synced position.
  // Another device may have advanced it while this one was away.
  const cursor = bot?.loading ? undefined : tab?.seenCursor;
  const [start, setStart] = useState({ visit, cursor, returning: false });
  // Closing a native viewer may settle before Pepper regains focus. Keep
  // this visit's New markers until focus returns to the same app surface.
  const returning = !active && start.visit === key && (browsing || start.returning);
  const reset = !returning && (visit !== start.visit || (start.cursor === undefined && cursor !== undefined));
  if (reset) setStart({ visit, cursor, returning: false });
  else if (returning !== start.returning) setStart({ ...start, returning });

  const latest = useRef({ bot, tab });
  useLayoutEffect(() => { latest.current = { bot, tab }; });
  const notices = tab && bot?.notices?.filter(n => n.unread && n.botId === tab.botId &&
    n.viewId === 'notice:' + tab.id && n.noticeFor === tab.viewId);
  // Ignore unrelated mailbox repaints while measuring exposure.
  const pending = exposed && !browsing && tab && !bot?.loading &&
    (tab.unread || (tab.cursor ?? 0) > (tab.seenCursor ?? 0) || notices?.length)
    ? JSON.stringify([key, tab.revision, notices?.map(n => [n.id, n.revision])]) : undefined;
  useLayoutEffect(() => {
    if (!pending) return;
    let release: void | (() => void);
    const timer = setTimeout(() => {
      const current = latest.current;
      if (current.tab) release = current.bot?.seen(current.tab);
    }, 450);
    return () => {
      clearTimeout(timer);
      if (typeof release === 'function') release();
    };
  }, [pending]);
  return reset ? tab?.seenCursor : start.cursor ?? tab?.seenCursor;
}

// Scope this to the mounted page, not its content revision. An article repaint
// must update the sheet without clearing an in-progress prompt or its error.
export function useBotAppKit(bot: BotConversation | undefined, view: BotView | undefined,
  { scope, active, online, covered }: Options) {
  const visible = !!bot && view?.approved && (!bot.appOnly || bot.appOnly.id === view.id);
  useLayoutEffect(() => {
    if (visible && view && active) bot?.loadPack?.(view);
  }, [visible, active, bot, view, online]);
  const key = JSON.stringify([scope, visible && view?.botId, visible && view?.id, visible && view?.viewId]);
  const [state, set] = useState<Local>({ key, draft: '' });
  const local = key === state.key ? state : { key, draft: '' };
  if (local !== state) set(local);
  const menu = visible && view?.surface === 'tab' ? view.menu ?? [] : [];
  const panel = local.panel;
  const seenCursor = useActivity(bot, view, key, !!visible && active,
    online && !covered && !panel && local.feedback?.kind !== 'alert');
  const editing = panel && 'actionId' in panel && panel.prompt?.value !== undefined;
  const current = panel && (editing && visible && view?.surface === 'tab' ? tileEdits(view.blocks) : menu)
    .find(item => sameItem(item, panel));
  const sheet = current && 'blocks' in current ? current : undefined;
  const action = panel && 'actionId' in panel ? panel : undefined;
  const prompt = action?.prompt;
  const confirmation = action && !prompt ? {
    label: action.label, confirm: action.confirm ?? action.label + '?', destructive: action.destructive,
  } : undefined;
  const waiting = !!local.waiting;
  const pending = !!bot?.pending || (waiting && !local.canClose);
  const menuDisabled = !active || !visible || pending;
  const stale = !!panel && !current;
  const disabled = menuDisabled || !online || !!bot?.loading || waiting || stale;
  const quantity = local.quantity?.revision === view?.revision && local.quantity?.groupAppRevision === view?.groupAppRevision
    ? local.quantity : undefined;
  // Keep quantity taps separate from prompts. An enqueue acknowledgement
  // alone doesn't release the same revision for a second quick edit.
  const quantityScope = !disabled && !panel && !covered && !quantity && local.feedback?.kind !== 'alert' && view?.surface === 'tab'
    ? JSON.stringify([key, view.groupAppRevision, view.revision]) : undefined;
  const scopeRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    scopeRef.current = quantityScope;
    return () => { scopeRef.current = undefined; };
  });
  useLayoutEffect(() => {
    if (!quantity) return;
    const timeout = setTimeout(() => {
      set(old => old.quantity === quantity ? { ...old, quantity: undefined,
        error: 'Couldn’t confirm the quantity. Check the list before trying again.' } : old);
    }, 10_000);
    return () => clearTimeout(timeout);
  }, [quantity]);
  const queue = local.restore && view && bot?.quickAdd?.(view);
  const restore = local.restore && visible && active && online && !covered && !panel && !bot.loading && !bot.error &&
    local.feedback?.kind !== 'alert' && queue && !queue.pending && !queue.error ? resolveRestore(view, local.restore) : undefined;
  // Settle the old intent in this render, before handlers see the next view.
  if (restore !== local.restore) set({ ...local, restore });
  useLayoutEffect(() => {
    if (restore && !restore.offer) {
      // The move queue abandons an unconfirmed tap after ten seconds.
      const timeout = setTimeout(() => set(old => old.restore === restore ? { ...old, restore: undefined } : old), 10_000);
      return () => clearTimeout(timeout);
    }
  }, [restore]);
  const ticket = useRef<object | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const slow = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lock = useRef(false);
  function cancel() {
    ticket.current = undefined;
    lock.current = false;
    clearTimeout(timer.current);
    clearTimeout(slow.current);
  }
  useLayoutEffect(() => () => {
    ticket.current = undefined;
    lock.current = false;
    clearTimeout(timer.current);
    clearTimeout(slow.current);
  }, [key, active]);
  if (stale && !action) set({ key, draft: '' });
  if (!active && (local.waiting || local.feedback)) {
    set({ ...local, waiting: false, feedback: undefined,
      error: local.waiting && prompt ? 'Check the latest update before trying again.' : local.error });
  }

  function patch(change: Partial<Local>) {
    set(old => old.key === key ? { ...old, ...change } : old);
  }
  async function dispatch(actionId: string, fields: Record<string, string>, fromMenu: boolean, inline = false) {
    if (!bot || !view || disabled || lock.current) throw new Error('This action is unavailable.');
    const wait = !!(fromMenu && prompt);
    const request = ticket.current = {};
    lock.current = true;
    patch({ waiting: true, canClose: false, error: undefined, feedback: undefined,
      ...(!inline && { restore: !fromMenu && !panel && !covered && !Object.keys(fields).length
        ? startRestore(view, actionId) : undefined }) });
    if (wait) {
      timer.current = setTimeout(() => {
        if (ticket.current !== request) return;
        cancel();
        patch({ waiting: false, error: 'No response yet. Check for updates before trying again.' });
      }, 60_000);
    }
    try {
      await bot.invoke(view, actionId, fields, result => {
        if (ticket.current !== request) return;
        cancel();
        if (result.kind === 'error') {
          patch({ waiting: false, error: result.text, quantity: undefined, restore: undefined });
        } else {
          patch({ waiting: false, feedback: inline && result.kind === 'toast' ? undefined : result, error: undefined,
            ...(fromMenu && { panel: undefined, draft: '' }) });
        }
      });
      if (ticket.current !== request) return;
      if (wait) {
        // Once the node accepts the action, leaving the prompt does not
        // cancel it. Keep submission locked while the worker is responding.
        slow.current = setTimeout(() => {
          if (ticket.current === request) patch({ canClose: true });
        }, 3000);
      } else {
        lock.current = false;
        patch({ waiting: false, ...(fromMenu && { panel: undefined }) });
      }
    } catch (error) {
      if (ticket.current === request) {
        cancel();
        patch({ waiting: false, quantity: undefined, restore: undefined, error: 'Couldn’t send this action. Check for updates and try again.' });
      }
      if (!fromMenu && !inline) throw error;
    }
  }
  return {
    packs: view?.packs, menu, sheet, prompt, confirmation, draft: local.draft, pending, waiting, disabled, menuDisabled, seenCursor,
    quantity, restored: restore?.offer,
    dismissRestore() { if (local.restore) patch({ restore: undefined }); },
    quickQuantity(label: string, edit: TileEdit, value: string) {
      if (!bot || !view || !quantityScope || scopeRef.current !== quantityScope || lock.current ||
          value === edit.prompt.value) return false;
      const input = view.blocks[0];
      const queue = bot.quickAdd?.(view);
      if (!queue || queue.error || queue.pending || input?.type !== 'quickAdd' || !supportsQuickQuantity(input) ||
          input.collection?.quantity !== edit.prompt.field) return false;
      const index = quickAddIndex(input, view.blocks, undefined, view.packs?.get(input.collection?.pack ?? ''));
      if (index.activeLabel(label) !== label || !index.quantityChoices(edit.prompt.value).includes(value)) return false;
      const matches = boardButtons(view).filter(b =>
        b.style === 'primary' && !b.disabled && !b.confirm && !b.tile?.checked &&
        b.label === label && b.tile?.edit && sameItem({ label, ...b.tile.edit }, { label, ...edit }));
      if (matches.length !== 1) return false;
      // Consume this render's permission even if invoke settles before the next render.
      scopeRef.current = undefined;
      patch({ quantity: { actionId: edit.actionId, value, revision: view.revision, groupAppRevision: view.groupAppRevision } });
      void dispatch(edit.actionId, { [edit.prompt.field]: value }, false, true);
      return true;
    },
    error: local.error ?? (stale && !waiting ? 'This option has changed. Close and reopen it.'
      : waiting && local.canClose ? 'Still waiting. You can close this and check later.'
      : visible && !online ? 'Connect to use this app.' : undefined),
    feedback: active ? local.feedback : undefined,
    dismissFeedback() { patch({ feedback: undefined }); },
    edit(label: string, edit: TileEdit) {
      if (disabled || lock.current || panel || !visible || view?.surface !== 'tab') return;
      const matches = tileEdits(view.blocks).filter(item => sameItem(item, { label, ...edit }));
      if (matches.length !== 1) return;
      cancel();
      set({ key, draft: edit.prompt.value, panel: { label, ...edit } });
    },
    choose(original: BotMenuItem) {
      if (menuDisabled || lock.current) return;
      // Native menus can outlast a repaint. Recheck consent, not the index.
      const matches = menu.filter(item => sameItem(item, original));
      if (matches.length !== 1) return;
      const [item] = matches;
      cancel();
      if ('blocks' in item || item.prompt || item.confirm || item.destructive) {
        set({ key, draft: '', panel: 'blocks' in item ? { label: item.label } : item });
      } else if (!disabled) {
        void dispatch(item.actionId, {}, true);
      }
    },
    close() {
      if (pending || (lock.current && !local.canClose)) return;
      cancel();
      set({ key, draft: '' });
    },
    setDraft(text: string) {
      if (!pending && !lock.current && prompt) patch({ draft: text, error: undefined });
    },
    submit() {
      if (!action || disabled || lock.current) return;
      const input = local.draft.trim();
      if (prompt && ((!input && !prompt.allowEmpty) || input.includes('\0') || (editing && /\p{Cc}/u.test(input)) || new TextEncoder().encode(input).length > 4096)) {
        patch({ error: !input ? 'Enter a value.' : editing ? 'Enter one line up to 4,096 bytes.' : 'Enter valid text up to 4,096 bytes.' });
        return;
      }
      void dispatch(action.actionId, prompt ? { [prompt.field]: input } : {}, true);
    },
    invoke: (id: string, fields: Record<string, string> = {}) => dispatch(id, fields, false),
  };
}
