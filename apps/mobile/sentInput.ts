import type { MentionSelection } from './mentions';

// iOS can accept a pending suggestion on the same tap as Send. Until React
// commits the empty field, native edits still address the submitted text.
export function sentInput(text: string, selection?: MentionSelection) {
  let inserted = '';
  return {
    press(key: string) {
      // Fabric reports control keys by name, not by their replacement text.
      inserted = key === 'Backspace' || key === 'Enter' || key === 'Tab' || key === 'Escape' ? '' : key;
    },
    change(value: string, cursor?: MentionSelection) {
      const replacement = inserted;
      inserted = '';
      if (!selection || !cursor || cursor.start !== cursor.end) return value;
      const { start: from, end: to } = selection;
      if (from < 0 || from > to || to > text.length || cursor.end < 0 || cursor.end > value.length ||
          value.slice(cursor.end) !== text.slice(to)) return value;
      // Native ranges and replacement lengths use UTF-16 offsets. A
      // replacement ending at the caret consumes already-sent characters.
      const start = cursor.end - replacement.length;
      if (from === to && replacement && start >= 0 && start < from &&
          value.startsWith(text.slice(0, start)) && value.slice(start, cursor.end) === replacement) {
        text = value;
        selection = cursor;
        return;
      }
      // Typing, pasting or replacing an explicit selection in the same
      // batch contributes only the inserted characters to the next draft.
      if (cursor.end >= from && (cursor.end > from || to > from) && value.startsWith(text.slice(0, from))) {
        return value.slice(from, cursor.end);
      }
      return value;
    },
  };
}
