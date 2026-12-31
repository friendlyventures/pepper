import { useChat } from '../../../mobile/chatContext';
import { pendingReceipt } from '../../../mobile/receipt';

export function SendingClock({ receipt = false, compact = false }: { receipt?: boolean; compact?: boolean }) {
  const { caption, label, wake, action } = pendingReceipt(useChat());
  const size = receipt ? 13 : 12;
  const clock = <svg width={size} height={size} viewBox="0 0 14 14" className="win-sending-clock"
    aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
    <circle cx="7" cy="7" r="6.2" />
    <path d="M7 7H4" />
    <path d="M7 7V2.8" />
  </svg>;
  if (!receipt) return <span role="img" className="win-state" aria-label={label}>{clock}</span>;
  const style = 'chat-status win-pending' + (compact ? ' chat-saving' : '');
  const content = <>{clock}{!compact && caption && <span>
    {caption}{action && <> · <strong>{action}</strong></>}
  </span>}</>;
  return wake
    ? <button className={style} title={compact ? label + ' · Try connecting now' : 'Try connecting now'} aria-label={label}
        onClick={wake}>{content}</button>
    : <span role="status" aria-label={label} className={style} title={compact ? label : undefined}>{content}</span>;
}
