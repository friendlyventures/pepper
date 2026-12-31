import { useMemo, useRef, useState } from 'react';
import { useChat } from '../../mobile/chatContext';
import { staticLocationBody } from '../../mobile/location';
import {
  createShareDelivery, forwardChoices, forwardPreview, forwardTargets, initialForwardOptions,
} from '../../mobile/forwarding';
import { isLink, messageLinks } from '../../mobile/links/messageLinks';
import { forwardMotion } from '../../mobile/forwardMotion';
import type { Message, Person } from '../../mobile/model';

export const recipientColumns = (width: number) => Math.max(3, Math.floor(width / 76));

// One delivery session per picker. A partial retry must skip completed chats
// and must not forward a second copy if only the comment failed to queue.
export function useForwardPicker(messages: readonly Message[], close: (notice?: string) => void) {
  const chat = useChat();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string>();
  // AppKit can deliver arrows and Return before React commits the highlight.
  const keyboardTarget = useRef<string | undefined>(undefined);
  const [comment, setComment] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [deliver] = useState(createShareDelivery);
  const [options, setOptions] = useState(() => initialForwardOptions(messages, chat.hideSenderByDefault));
  const [selected, setSelected] = useState<string[]>([]);
  const [sent, setSent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);

  const { contacts, account, messages: recent, botUI } = chat;
  const all = useMemo(() => forwardTargets({ contacts, account, messages: recent, botUI }, ''), [contacts, account, recent, botUI]);
  const rows = useMemo(() => query ? forwardTargets({ contacts, account, messages: recent, botUI }, query) : all,
    [contacts, account, recent, botUI, query, all]);
  const recipients = all.filter(p => selected.includes(p.id));
  const first = messages[0];
  const motion = useMemo(() => forwardMotion(messages), [messages]);
  const { title, attribution, preview } = useMemo(() => forwardPreview({ contacts, account }, messages, options),
    [contacts, account, messages, options]);
  const canSubmit = !!chat.forward && recipients.length > 0 && !busy;
  const copy = messages.length === 1 && !first.image && !first.attachment ? staticLocationBody(first.body) : '';
  const link = useMemo(() => {
    const parts = messageLinks(copy.trim());
    return parts.length === 1 && isLink(parts[0]);
  }, [copy]);

  function highlightTarget(id?: string) {
    keyboardTarget.current = id;
    setHighlight(id);
  }
  function moveTarget(key: string, columns: number) {
    // While editing a query, leave left/right to the caret and traverse every match.
    const stride = query ? 1 : columns;
    const step = key === 'ArrowDown' ? stride : key === 'ArrowUp' ? -stride
      : key === 'ArrowLeft' && !query ? -1 : key === 'ArrowRight' && !query ? 1 : 0;
    if (!step) return;
    const index = rows.findIndex(p => p.id === keyboardTarget.current);
    const next = index < 0 ? (step < 0 ? rows.length - 1 : 0) : index + step;
    if (!rows[next]) return;
    setExpanded(false);
    highlightTarget(rows[next].id);
    return next;
  }
  function changeQuery(value: string) {
    highlightTarget();
    setExpanded(false);
    setQuery(value);
  }
  function toggleRecipient(person: Person) {
    if (sending.current || sent.includes(person.id)) return;
    setExpanded(false);
    setSelected(ids => ids.includes(person.id) ? ids.filter(id => id !== person.id) : [...ids, person.id]);
  }
  async function submit() {
    if (!chat.forward || !canSubmit || sending.current) return;
    sending.current = true;
    setExpanded(false);
    setBusy(true);
    setError('');
    const delivered = [...sent];
    let failure = '';
    for (const destination of recipients) {
      try {
        await deliver(chat, messages, destination.id, options, comment);
        delivered.push(destination.id);
      } catch (cause) {
        if (!failure) failure = (cause instanceof Error && cause.message) || 'Couldn’t forward message.';
      }
    }
    sending.current = false;
    if (!failure) {
      close(delivered.length > 1 ? 'Forwarded to ' + delivered.length + ' chats'
        : 'Forwarded to ' + recipients[0].name);
      return;
    }
    setSent(delivered);
    setSelected(ids => ids.filter(id => !delivered.includes(id)));
    setBusy(false);
    setError(failure);
    changeQuery('');
  }

  return {
    rows, recipients, first, title, attribution, preview, motion, canSubmit, copy, link, sent, busy, error,
    previewLabel: ['Forwarding options', motion?.description, attribution, preview].filter(Boolean).join('. '),
    highlight, highlightTarget, moveTarget, query, changeQuery, comment, setComment, expanded,
    setExpanded, selected, toggleRecipient, submit,
    clearSelection() { setSelected([]); setExpanded(false); },
    choices: forwardChoices(messages, options).map(({ label, next }) => ({
      label, choose() { setOptions(next); setExpanded(false); setError(''); },
    })),
    dismiss() { if (!sending.current) close(); },
    // Return selects a result. It should never send to a previous selection.
    // AppKit may commit the final character together with Return.
    keyboardMatch(term = query) {
      if (term !== query) return term.trim() ? forwardTargets(chat, term)[0] : undefined;
      return rows.find(p => p.id === keyboardTarget.current) ?? (term.trim() ? rows[0] : undefined);
    },
  };
}
