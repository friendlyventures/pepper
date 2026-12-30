// A map can reuse the same initials and swatch without the contact's ID.
export function Initials({ name, size, color }: { name: string; size: number; color: string }) {
  const words = name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : '']
    .map(word => Array.from(word ?? '')[0]).join('').toUpperCase();
  return <span aria-hidden className="win-avatar" style={{
    width: size, height: size, fontSize: Math.round(size * .38), backgroundColor: 'var(--' + color + ')',
  }}>{initials}</span>;
}
