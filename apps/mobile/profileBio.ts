export const profileAudience = 'Your contacts and people in groups you join can see your name, photo and bio.';
export const joinAudience = 'If you join, members can see your name, photo and bio.';
export const bioLimit = 160;

// Match the node's scalar count and allow line breaks in multiline editors.
export function bioError(text: string) {
  const value = text.trim();
  if (Array.from(value).length > bioLimit) return `Use up to ${bioLimit} characters.`;
  if (/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', ''))) {
    return 'Remove special formatting from your bio.';
  }
  return '';
}

export function validBio(text: string) {
  return !bioError(text);
}
