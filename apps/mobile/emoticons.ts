// Include unfinished code spans, which are still plain text to the renderer.
export function inCode(text: string, start: number) {
  if (!text.includes('`')) return false;
  let delimiter = '';
  const marks = /```|`|\n/g;
  for (let match; (match = marks.exec(text)) && match.index < start;) {
    const mark = match[0];
    if (!delimiter && mark !== '\n') delimiter = mark;
    else if (delimiter === mark || (delimiter === '`' && mark === '\n')) delimiter = '';
  }
  return !!delimiter;
}

// Keep the spelling, including case and optional nose, for a single undo.
export type EmoticonUndo = { start: number; ascii: string; emoji: string; pending?: string };
type Edit = { text: string; caret: number; undo?: EmoticonUndo };

const faces = new Map<string, string>();
function face(emoji: string, spellings: string) {
  for (const token of spellings.split(' ')) faces.set(token, emoji);
}

face('🙂', ':) =) =]');
face('😏', ':] :-]');
face('😉', ';) ;-) ;] ;-]');
face('😃', ':D :-D =D');
face('😆', 'XD xD X-D x-D');
face('😊', ':-) ^_^ ^^ ^-^ :$ :-$');
face('😇', 'O:) O:-) 0:) 0:-)');
face('😎', '8) B) B-)');
face('😍', '8-)');
face('😛', ':P :-P :p =P =p');
face('😋', ':-p');
face('😜', ';P ;-P ;p ;-p');
face('😝', 'XP xP X-P x-P');
face('😘', ':* :-* ;* ;-*');
face('😮', ':O :-O :o :-o =O =o');
face('😐', ':| :-| -_-');
face('😕', ':/ :-/ :\\ :-\\ =/ =\\ :-S :-s');
face('🙁', ':( :[ :-[ =( =[');
face('😞', ':-(');
face('😩', ':(( :-((');
face('😢', ":'( :'-( :’( :’-( :‘( :‘-(");
face('😭', ':_( T_T T-T ;_;');
face('😂', ":') :'-) :’) :’-) :'D :’D");
face('😡', '>:( >:-( :@ :-@ >((');
face('😠', '>(');
face('😈', '>:) >:-) }:)');
face('😳', 'O_O o_O O_o o_o 8|');
face('😶', ':X :-X :-x');
face('😰', ';o');
face('😲', '8o');
face('😌', '3-)');
face('😔', '3(');
face('😻', ':3 :-3');
face('❤️', '<3');
face('💔', '</3');

export function isEmoticon(token: string) {
  return faces.has(token);
}

const longest = Math.max(...Array.from(faces.keys(), token => token.length));
const lastCharacters = new Set(Array.from(faces.keys(), token => token.at(-1)));

function replace(text: string, start: number, end: number, value: string): Edit {
  return { text: text.slice(0, start) + value + text.slice(end), caret: start + value.length };
}

export function restoreEmoticon(text: string, caret: number, undo?: EmoticonUndo): Edit | undefined {
  if (!undo || undo.pending || caret !== undo.start + undo.emoji.length || !text.startsWith(undo.emoji, undo.start)) return;
  return replace(text, undo.start, caret, undo.ascii);
}

// Send is a boundary too, but only for a pending token just typed at the end.
// A paste, a restored draft and an explicit undo must all stay literal.
export function emoticonSend(text: string, undo?: EmoticonUndo): string {
  return undo?.pending && text.slice(undo.start) === undo.ascii
    ? text.slice(0, undo.start) + undo.pending : text;
}

// Only transform the current edit. Never scan old drafts.
// Offsets use the native editors' UTF-16 convention, including variation selectors.
export function emoticonEdit(previous: string, next: string, undo?: EmoticonUndo, caret?: number): Edit | undefined {
  const delta = next.length - previous.length;
  if (undo) {
    const end = undo.start + undo.emoji.length;
    if (undo.pending && delta === 1 && (caret === undefined || caret === end + 1) &&
        previous.startsWith(undo.ascii, undo.start) && /[ \n]/.test(next[end]) &&
        next === previous.slice(0, end) + next[end] + previous.slice(end)) {
      const emoji = undo.pending + next[end];
      return { ...replace(next, undo.start, end + 1, emoji), undo: { start: undo.start, ascii: undo.ascii, emoji } };
    }
    const restored = restoreEmoticon(previous, end, undo);
    if (restored && (caret === undefined || caret === end + delta)) {
      // Some keyboards remove only the variation selector from a heart.
      if (delta < 0 && -delta <= undo.emoji.length &&
          next === previous.slice(0, end + delta) + previous.slice(end)) return restored;
      if (delta === 1 && !/\s$/.test(undo.emoji) && next === previous.slice(0, end) + next[end] + previous.slice(end)) {
        const ascii = undo.ascii + next[end];
        const emoji = faces.get(ascii);
        if (emoji) return { ...replace(next, undo.start, end + 1, emoji), undo: { start: undo.start, ascii, emoji } };
        // Restore other short faces when they turn out to be part of a word.
        if (/[\w+:-]/.test(next[end])) return replace(next, undo.start, end + 1, ascii);
      }
    }
  }
  if (delta !== 1 || /^@gif /i.test(next)) return;
  if (caret === undefined) {
    // Native selection callbacks can trail an edit. The usual append needs
    // no diff, even when the composer contains a long message.
    caret = next.length;
    if (!next.startsWith(previous)) {
      caret = 1;
      while (caret <= previous.length && previous[caret - 1] === next[caret - 1]) caret++;
    }
  }
  if (caret < 2 || caret > next.length || !lastCharacters.has(next[caret - 1]) ||
      /^[\p{L}\p{N}_]/u.test(next.slice(caret, caret + 2)) ||
      previous !== next.slice(0, caret - 1) + next.slice(caret)) return;
  for (let start = Math.max(0, caret - longest); start <= caret - 2; start++) {
    if (start && !/[\s([{"'“‘]/.test(next[start - 1])) continue;
    const ascii = next.slice(start, caret);
    const emoji = faces.get(ascii);
    if (!emoji || inCode(next, start)) continue;
    // A face like :p can still become :pray, just as <3 can become <30.
    // Wait for a boundary instead of rewriting the editor mid-query.
    if (ascii === '<3' || ascii === '</3' || /^:[a-z0-9]/i.test(ascii)) {
      return { text: next, caret, undo: { start, ascii, emoji: ascii, pending: emoji } };
    }
    return { ...replace(next, start, caret, emoji), undo: { start, ascii, emoji } };
  }
}
