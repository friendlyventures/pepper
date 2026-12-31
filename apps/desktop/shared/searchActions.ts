import { useLayoutEffect, useRef } from 'react';
import { canForward } from '../../mobile/forwarding';
import { peerId } from '../../mobile/groups';
import { messageLocation } from '../../mobile/location';
import { resolveSelection } from '../../mobile/messageSelection';
import type { ChatsProps, Message, Person } from '../../mobile/model';

type Command = 'reply' | 'forward' | 'edit' | 'select';
type Handlers = Partial<Record<Command, (message: Message) => void>>;
export type SearchActions = {
  options(message: Message): Record<Command, boolean> | undefined;
  choose(message: Message, action?: string): void;
};
export type PublishSearchActions = (actions?: SearchActions) => void;

// The search list is a sibling of the conversation, which owns draft, edit
// and selection state. Publish only changes in availability to the list.
export function useSearchActions(publish: PublishSearchActions | undefined, chat: ChatsProps, peer: Person,
  close: (() => void) | undefined, handlers: Handlers) {
  const latest = useRef({ chat, close, handlers });
  useLayoutEffect(() => { latest.current = { chat, close, handlers }; });
  const account = chat.account.id, id = peer.id;
  const reply = !!handlers.reply, forward = !!handlers.forward, edit = !!handlers.edit, select = !!handlers.select;
  const disabled = !close || !!peer.deleted;
  useLayoutEffect(() => {
    if (!publish || disabled) return;
    let live = true;
    function options(message: Message) {
      if (!live || peerId(message, account) !== id || !canForward(message)) return;
      return {
        reply, forward, select,
        edit: edit && message.sender === account && !message.forwardedFrom && !messageLocation(message),
      };
    }
    publish({
      options,
      choose(message, action) {
        if (action !== 'reply' && action !== 'forward' && action !== 'edit' && action !== 'select') return;
        const current = latest.current;
        const apply = current.handlers[action];
        if (!apply || !options(message)?.[action]) return;
        // This may be a distant hit. Don't act on a stale edit, deletion,
        // replaced account, or a row that disappeared while the menu tracked.
        const [stored] = resolveSelection(current.chat, id, [message]);
        if (!stored) return;
        if (action !== 'forward') current.close?.();
        apply(stored);
      },
    });
    return () => { live = false; publish(undefined); };
  }, [publish, disabled, account, id, reply, forward, edit, select]);
}
