import { useContext } from 'react';
import { CopyCode } from '../../../mobile/links/CodeCopy';
import { isLink, type MessagePart, type WebLink } from '../../../mobile/links/messageLinks';
import { runStyle } from '../../../mobile/links/runStyle';

export function writeCode(text: string) {
  return navigator.clipboard.writeText(text);
}

export function MessageRuns({ parts, open, match, onMention }: { onMention: (id: string) => void; match?: [number, number]; parts: MessagePart[]; open: (link: WebLink) => void }) {
  const copy = useContext(CopyCode);
  // Locate in displayed text so matches crossing inline formatting retain their styles and actions.
  let offset = 0;
  return parts.map((part, index) => {
    const text = typeof part === 'string' ? part : part.text;
    const start = match ? Math.max(0, match[0] - offset) : 0;
    const end = match ? Math.min(text.length, match[1] - offset) : 0;
    offset += text.length;
    const value = end > start ? <span key={index}>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</span> : text;
    if (typeof part === 'string') return value;
    if (part.code) return <code key={index} role="button" tabIndex={0} title="Copy code"
      onClick={() => { if (!window.getSelection()?.toString()) copy(part.text); }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        copy(part.text);
      }}>{value}</code>;
    const style = {
      ...runStyle(part, 'var(--primaryHover)', true),
      textDecorationLine: part.strike ? (isLink(part) ? 'underline line-through' : 'line-through') : undefined,
    };
    const id = part.mentionId;
    if (id) return <span key={index} role="button" tabIndex={0} className="chat-mention" style={style}
      aria-haspopup="dialog"
      onClick={() => { if (!window.getSelection()?.toString()) onMention(id); }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onMention(id);
      }}>{value}</span>;
    return isLink(part)
      ? <a key={index} style={style} href={part.href} title={part.href}
          aria-label={part.destination ? part.text + ' · ' + part.host : undefined}
          onClick={event => { event.preventDefault(); open(part); }}>{value}</a>
      : <span key={index} style={style}>{value}</span>;
  });
}
