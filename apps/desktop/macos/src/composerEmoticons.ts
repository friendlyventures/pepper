import { emoticonEdit, type EmoticonUndo } from '../../../mobile/emoticons';

export type ComposerInput = {
  key?: string;
  undo?: EmoticonUndo;
  raw?: string;
  pendingText?: string;
};

// NSTextView can advance the caret before JS receives the matching edit.
// Keep the key and undo together until we can check the actual text delta.
export function selectionChanged(input: ComposerInput, { start, end }: { start: number; end: number }): ComposerInput {
  const { key, undo } = input;
  if (!undo) return input;
  const caret = undo.start + undo.emoji.length;
  if (start === end && (end === caret ||
      ((key?.length === 1 || key === 'Enter') && end === caret + 1) ||
      (key === 'Backspace' && end >= undo.start && end < caret))) return input;
  return {};
}

export function textChanged(input: ComposerInput, previous: string, text: string, eligible: boolean) {
  const { key, undo } = input;
  // A prefilled edit may report its new value through both callbacks.
  // Ignore the echo even when React hasn't committed the first update yet.
  if (text === previous || (!key && (text === input.raw || text === input.pendingText))) return;
  // Pasted text and IME commits have no matching plain keyDown.
  const typed = (key?.length === 1 || key === 'Enter') && text.length === previous.length + 1;
  const backspace = key === 'Backspace' && text.length < previous.length;
  const next = eligible && (typed || backspace) ? emoticonEdit(previous, text, undo) : undefined;
  if (next && next.text !== text) return { input: { raw: text, undo: next.undo }, replacement: next };
  return { input: next ? { pendingText: text, undo: next.undo } : {} };
}
