import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { X } from 'lucide-react';
import { useChat } from '../../../mobile/chatContext';
import { editMentions, insertMention, mentionParts } from '../../../mobile/mentions';
import type { Mention, Person } from '../../../mobile/model';
import { useProfilePresence } from '../../../mobile/useProfilePresence';
import { useMentionPicker } from '../../shared/useMentionPicker';
import { mentionPanelHeight, mentionRowHeight } from '../../shared/mentions';
import { useEmojiPicker } from '../../shared/useEmojiPicker';
import { emojiItemWidth, emojiStripHeight, emojiStripPadding, emoticonEdit, emoticonSend, insertEmoji, type EmoticonUndo } from '../../shared/emoji';
import { Avatar, OnlineDot } from './Avatar';
import { Dialog } from './Dialog';
import { Glass } from './Glass';
import { mentionCard } from '../../shared/chatProfile';

export function MentionProfile({ person, dismiss, open }: { person: Person; dismiss: () => void; open?: () => void }) {
  const chat = useChat();
  const presence = useProfilePresence(person, chat, 'member');
  const label = person.id === chat.account.id ? 'You' : presence.label;
  return <Dialog data-testid="mention-profile" data-glass="panel" className="chat-member" aria-label={person.name}
    style={{ ...mentionCard.frame, borderRadius: mentionCard.radius }} dismiss={dismiss}>
    <button className="win-close chat-round" style={mentionCard.close} aria-label="Close profile" onClick={dismiss}><X size={12}/></button>
    <span className="win-chat-photo">
      <Avatar person={person} size={mentionCard.avatar}/>
      <OnlineDot online={presence.online}/>
    </span>
    <strong dir="auto" style={mentionCard.name}>{person.name}</strong>
    {label && <span className={presence.online ? 'win-profile-online' : undefined}>{label}</span>}
    {open && <button className="win-action" onClick={open}>Open Profile</button>}
  </Dialog>;
}

type Input = HTMLTextAreaElement;
function selection(input: Input) {
  return { start: input.selectionStart, end: input.selectionEnd };
}

export function useComposerSuggestions(input: RefObject<Input | null>, peer: Person, text: string, mentions: Mention[] | undefined,
  enabled: boolean, allowGif: boolean, change: (text: string, mentions: Mention[]) => void, editingId?: string) {
  const { account, quickReactions } = useChat();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const before = useRef<ReturnType<typeof selection>>(undefined);
  const restore = useRef<number>(undefined);
  const undo = useRef<EmoticonUndo & { text: string }>(undefined);
  const [composing, setComposing] = useState(false);
  const picker = useMentionPicker(text, mentions, peer, account, enabled && !composing, allowGif);
  const emoji = useEmojiPicker(text, peer.id, enabled && !composing && !picker.menu, quickReactions);
  const { menu } = picker;
  const active = menu ? picker : emoji;
  const current = active.selected;
  function updateSelection(range?: ReturnType<typeof selection>) {
    const last = undo.current;
    // Tab to Send blurs the editor without changing the pending token.
    if (last && range && input.current?.value === last.text &&
        (range.start !== range.end || range.end !== last.start + last.emoji.length)) undo.current = undefined;
    picker.selection(range);
    emoji.selection(range);
  }

  useLayoutEffect(() => { undo.current = undefined; }, [peer.id, editingId, enabled]);
  useLayoutEffect(() => {
    if (undo.current?.text !== text) undo.current = undefined;
  }, [text]);
  useLayoutEffect(() => {
    const field = input.current!;
    const remember = () => { before.current = selection(field); };
    field.addEventListener('beforeinput', remember);
    return () => field.removeEventListener('beforeinput', remember);
  }, [input]);
  function choose(i: number) {
    undo.current = undefined;
    if (menu) {
      const result = insertMention(text, mentions, menu, menu.choices[i]);
      restore.current = result.caret;
      change(result.text, result.mentions);
    } else if (emoji.menu) {
      const result = insertEmoji(text, emoji.menu, emoji.menu.choices[i]);
      restore.current = result.caret;
      change(result.text, editMentions(text, result.text, mentions, emoji.menu));
    }
    updateSelection();
  }
  function key(event: KeyboardEvent<Input>) {
    const action = active.key(event.key);
    if (action === undefined) return;
    event.preventDefault();
    if (action === 'choose' && !event.repeat) choose(current);
    return true;
  }
  function scroll() {
    if (mirror.current && input.current) mirror.current.scrollTop = input.current.scrollTop;
  }
  useLayoutEffect(() => {
    if (restore.current !== undefined && input.current) {
      input.current.setSelectionRange(restore.current, restore.current);
      restore.current = undefined;
    }
    scroll();
  });
  useLayoutEffect(() => {
    const item = list.current?.children[current];
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current, active.menu?.choices.length, active.menu?.query]);

  return {
    key,
    composing,
    sendText: () => emoticonSend(text, undo.current),
    visible: !!active.menu,
    field: {
      'aria-autocomplete': 'list' as const,
      'aria-description': emoji.menu ? 'Use arrow keys to choose an emoji, Enter or Tab to insert, Escape to dismiss' : undefined,
      'aria-controls': active.menu ? id : undefined,
      'aria-activedescendant': active.menu ? id + '-' + current : undefined,
      onFocus: (event: React.FocusEvent<Input>) => updateSelection(selection(event.currentTarget)),
      onBlur: () => updateSelection(),
      onSelect: (event: React.SyntheticEvent<Input>) => updateSelection(selection(event.currentTarget)),
      onScroll: scroll,
      onCompositionStart: () => { undo.current = undefined; setComposing(true); },
      onCompositionEnd: () => setComposing(false),
      onChange: (event: React.ChangeEvent<Input>) => {
        const field = event.currentTarget;
        const { inputType, isComposing } = event.nativeEvent as InputEvent;
        const previous = before.current;
        before.current = undefined;
        // Only ordinary keystrokes can convert or undo. Leave paste, drop,
        // history, replacement selections and IME commits to Chromium.
        const edit = enabled && !composing && !isComposing && previous && previous.start === previous.end &&
          (inputType === 'insertText' || inputType === 'deleteContentBackward')
          ? emoticonEdit(text, field.value, undo.current, field.selectionEnd) : undefined;
        undo.current = edit?.undo && { ...edit.undo, text: edit.text };
        const next = edit?.text ?? field.value;
        if (edit) restore.current = edit.caret;
        change(next, editMentions(text, next, mentions, previous));
        updateSelection(edit ? { start: edit.caret, end: edit.caret } : selection(field));
      },
    },
    // A paint-only bold layer preserves the native textarea's exact caret,
    // selection, IME and wrapping metrics, including in a scrolling caption.
    mirror: mentions?.length ? <div ref={mirror} aria-hidden className="chat-token-layer">
      {mentionParts(text, mentions, peer, account).map(part => part.person
        ? <span key={part.start}>{part.text}</span> : part.text)}
      {text.endsWith('\n') && '\u200b'}
    </div> : null,
    panel: emoji.menu ? <>
      <div className="chat-emoji-dismiss" aria-hidden onMouseDown={e => e.preventDefault()} onClick={() => emoji.setIndex()}/>
      <div data-testid="emoji-suggestions" className="chat-suggestions chat-emojis chat-glass"
        style={{ height: emojiStripHeight, paddingInline: emojiStripPadding }}
        onMouseDown={e => e.preventDefault()}>
        <Glass/>
        <div ref={list} role="listbox" id={id} aria-label="Emoji suggestions" aria-orientation="horizontal"
          onWheel={e => {
            if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += e.deltaY;
          }}>
          {emoji.menu.choices.map((item, i) => <div role="option" id={id + '-' + i} aria-selected={i === current}
            key={item} aria-label={'Insert ' + item} style={{ width: emojiItemWidth }}
            onMouseMove={() => { if (i !== current) emoji.setIndex(i); }} onClick={() => choose(i)}>
            {item}
          </div>)}
        </div>
      </div>
    </> : menu && <div data-testid="mention-suggestions" className="chat-suggestions chat-glass"
      style={{ maxHeight: `min(${mentionPanelHeight(menu.choices.length, window.innerHeight)}px, 100vh - 78px - 100%)` }}
      onMouseDown={e => e.preventDefault()}>
      <Glass/>
      <div ref={list} role="listbox" id={id} aria-label="Suggestions">
      {menu.choices.map((item, i) => <div role="option" id={id + '-' + i} aria-selected={i === current}
        aria-label={item.kind === 'gif' ? 'Search GIFs with @gif' : 'Mention ' + item.person.name + (item.person.bot ? ', Bot' : '')}
        key={item.kind === 'gif' ? 'gif' : item.person.id} style={{ height: mentionRowHeight }}
        onMouseMove={() => { if (i !== current) picker.setIndex(i); }} onClick={() => choose(i)}>
        {item.kind === 'person' ? <><Avatar person={item.person} size={32}/><bdi>{item.person.name}</bdi></>
          : <><span className="chat-gif-avatar">GIF</span>GIF Search <span>@gif</span></>}
      </div>)}
      </div>
    </div>,
  };
}
