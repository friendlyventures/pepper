import type { Mention } from '../model';
import { rootDomains } from './rootDomains';

type LineStyle = { quote?: true; heading?: 1 | 2 | 3 };
export type StyledText = LineStyle & {
  text: string;
  bold?: true;
  italic?: true;
  strike?: true;
  code?: true;
  mentionId?: string;
  quoteMarker?: true;
};
export type WebLink = StyledText & { href: string; host: string; destination?: string };
export type MessagePart = string | StyledText | WebLink;

export function isLink(part: MessagePart): part is WebLink {
  return typeof part !== 'string' && 'href' in part;
}

// Keep sentence punctuation outside the link, but preserve balanced brackets
// in URLs such as Wikipedia article names and IPv6 literals.
function trimLink(value: string) {
  const closing = new Map([[')', '('], [']', '['], ['}', '{']]);
  const excess = new Map<string, number>();
  let end = value.length;
  while (end > 0) {
    const last = value[end - 1];
    const open = closing.get(last);
    if (open) {
      const extra = excess.get(last) ?? value.split(last).length - value.split(open).length;
      if (extra <= 0) break;
      excess.set(last, extra - 1);
    } else if (!/[.,!?;:'…。，！？]/u.test(last)) break;
    end--;
  }
  return value.slice(0, end);
}

// Only infer HTTPS for complete DNS names. Some real TLDs are also common
// file extensions. Prefer plain text when there's no other URL context.
const fileSuffixes = new Set(['java', 'md', 'mov', 'py', 'rs', 'sh', 'zip']);
function publicDomain(text: string) {
  const host = text.split(/[/?#]/, 1)[0].replace(/:\d{1,5}$/, '').toLowerCase();
  if (host.length > 253 || host.endsWith('.ts.net')) return false;
  const labels = host.split('.');
  const suffix = labels.at(-1)!;
  if (fileSuffixes.has(suffix) && text.length === host.length) return false;
  return labels.length >= 2 && rootDomains.has(suffix) && suffix !== 'arpa' &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function linkFor(text: string): WebLink | undefined {
  if (/[\\\p{Cc}\p{Cf}]/u.test(text)) return;
  if (!/^(?:https?:\/\/|www\.)/i.test(text) && !publicDomain(text)) return;
  const target = /^https?:\/\//i.test(text) ? text : 'https://' + text;
  const authority = target.split('/')[2]?.split(/[?#]/)[0];
  if (!authority || /[@%]/.test(authority)) return;
  let url: URL;
  try {
    url = new URL(target);
  } catch { return; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return;
  return { text, href: url.href, host: url.host };
}

const marks = {
  '*': { italic: true }, '_': { italic: true }, '__': { italic: true },
  '**': { bold: true }, '***': { bold: true, italic: true }, '~~': { strike: true },
} as const;

// Scan once through a labeled destination, including balanced URL parentheses.
// Invalid targets and image syntax stay literal, without exposing their contents
// to the bare URL scanner (which also drives automatic preview requests).
function labeledLink(body: string, start: number, targetStart: number, label: string) {
  let depth = 1;
  let end = targetStart;
  while (end < body.length && !/\s/.test(body[end])) {
    if (body[end] === '(') depth++;
    if (body[end] === ')' && --depth === 0) break;
    end++;
  }
  if (depth) return { end };
  const destination = body.slice(targetStart, end);
  end++;
  if (body[start] === '!' || !label.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(label) ||
      /[<>"“”‘’`]/.test(destination)) return { end };
  const link = linkFor(destination);
  return { end, link: link && { ...link, text: label, destination } };
}

function codeText(token: string) {
  if (!token.startsWith('```')) return token.slice(1, -1);
  // Only strip structural fence lines, never trim the code itself.
  const inner = token.slice(3, -3);
  const opening = /^(?:[\w.+#-]+)?[ \t]*\r?\n/.exec(inner);
  return opening ? inner.slice(opening[0].length).replace(/\r?\n$/, '') : inner;
}

// Both the renderer and the sender's preview fetch use this scanner. Code
// and URLs are opaque, and formatting never joins fragments into a new URL.
export function messageLinks(body: string, mentions?: readonly Mention[]): MessagePart[] {
  const parts: MessagePart[] = [];
  let line: LineStyle | undefined;
  function append(part: MessagePart) {
    if (!line) parts.push(part);
    else {
      const run = typeof part === 'string' ? { text: part } : part;
      parts.push({ ...line, ...run, ...(line.heading && !run.code && { bold: true }) });
    }
  }
  // Only split plain source ranges. Display offsets change when markdown
  // delimiters disappear, and code and link destinations must stay opaque.
  let next = 0;
  let offset = 0;
  function plainUntil(end: number) {
    let from = offset;
    while (mentions && next < mentions.length && mentions[next]?.start < end) {
      const { id, start, length } = mentions[next++];
      if (start < from || start + length > end) continue;
      if (start > from) append(body.slice(from, start));
      append({ text: body.slice(start, start + length), bold: true, mentionId: id });
      from = start + length;
    }
    if (from < end) append(body.slice(from, end));
  }
  const open: { mark: string; index: number; start: number }[] = [];
  // In order: line prefixes, line endings, escapes, code, link labels,
  // emphasis delimiters and bare URLs. Keep targets out of the label pattern.
  const pattern = /^([ \t]{0,3})(#{1,3}|>|[-*+])[ \t]+(?=\S)|\r?\n|\\[\\`*_~#>\[\]!-]|```[\s\S]+?```|`[^`\r\n]+`|!?\[([^\[\]\r\n]*)\]\(|\*+|_+|~{2,}|(?:https?:\/\/|www\.)[^\s<>"“”‘’`]+|(\b[a-z0-9][a-z0-9-]{0,62}\.(?=[a-z0-9]))/gim;
  const domainToken = /[^\s<>"“”‘’`]+/y;
  let match;
  while ((match = pattern.exec(body))) {
    const [token, indent, prefix, label, domain] = match;
    const start = match.index;
    const top = open.at(-1);
    if (prefix) {
      plainUntil(start);
      if (prefix === '>') {
        // The visible marker also counts toward native selection offsets.
        parts.push({ text: '▎', quoteMarker: true });
        line = { quote: true };
      } else if (prefix.startsWith('#')) line = { heading: prefix.length as 1 | 2 | 3 };
      else append(indent + '• ');
    } else if (token.endsWith('\n')) {
      if (!line) continue;
      plainUntil(start);
      line = undefined;
      parts.push(token);
    } else if (token.startsWith('\\')) {
      plainUntil(start);
      append(token[1]);
    } else if (label !== undefined) {
      plainUntil(start);
      const result = labeledLink(body, start, pattern.lastIndex, label);
      append(result.link ?? body.slice(start, result.end));
      pattern.lastIndex = result.end;
    } else if (token.startsWith('`')) {
      const text = codeText(token);
      if (!text) continue;
      plainUntil(start);
      append({ text, code: true });
      if (token.includes('\n')) line = undefined;
    } else if (/^[*_~]/.test(token)) {
      if (!(token in marks)) continue;
      // A valid mention label can itself contain single underscores or stars.
      if (mentions?.some(m => m.start <= start && start < m.start + m.length)) continue;
      // A trailing *** may close two nested runs, e.g. **bold *both***.
      const mark = token === '***' && top && token.startsWith(top.mark) ? top.mark : token;
      const before = body[start - 1] ?? '';
      const after = body[start + mark.length] ?? '';
      if (mark.length === 1 && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)) continue;
      if (top?.mark === mark && start > top.start && /\S/.test(before)) {
        plainUntil(start);
        pattern.lastIndex = start + mark.length;
        open.pop();
        parts[top.index] = '';
        const style = marks[mark as keyof typeof marks];
        for (let i = top.index + 1; i < parts.length; i++) {
          const part = parts[i];
          if (!part || (typeof part !== 'string' && (part.code || part.quoteMarker))) continue;
          parts[i] = { ...(typeof part === 'string' ? { text: part } : part), ...style };
        }
      } else if (!open.some(entry => entry.mark === token) && /\S/.test(body[pattern.lastIndex] ?? '')) {
        plainUntil(start);
        open.push({ mark: token, index: parts.length, start: pattern.lastIndex });
        append(token); // Remains literal if no closing delimiter appears.
      } else continue;
    } else {
      if (start && !/[\s([{"'“‘<]/.test(body[start - 1]) && top?.start !== start) continue;
      // Match just the first label in the scanner so failed candidates
      // cannot consume nearby Markdown or turn a mention into a web link.
      if (domain && mentions?.some(m => m.start <= start && start < m.start + m.length)) continue;
      domainToken.lastIndex = start;
      let text = trimLink(domain ? domainToken.exec(body)![0] : token);
      for (let i = open.length - 1; i >= 0 && text.endsWith(open[i].mark); i--) {
        text = trimLink(text.slice(0, -open[i].mark.length));
      }
      const link = linkFor(text);
      if (!link) continue;
      plainUntil(start);
      append(link);
      pattern.lastIndex = start + text.length;
    }
    offset = pattern.lastIndex;
  }
  plainUntil(body.length);
  return parts.filter(Boolean);
}
