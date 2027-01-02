import type { BotBlock } from '../../../mobile/botBlock';
import type { IntentBlock, ShareText } from '../../../mobile/botLayout';
import { useBotIntent } from '../../../mobile/useBotIntent';
import { shareText } from './shareSelection';

const copy: ShareText = async text => navigator.clipboard.writeText(text);
const colors = { ink: 'var(--text)', muted: 'var(--muted)', accent: 'var(--primary)',
  surface: 'var(--surface)', danger: 'var(--error)', success: 'var(--online)' };

export function Drawing({ block }: { block: Extract<BotBlock, { type: 'drawing' }> }) {
  return <svg role="img" aria-label={block.label} width="100%" height={block.height}
    viewBox="0 0 1000 1000" preserveAspectRatio="none">
    {block.shapes.map(({ kind, x, y, x2, y2, thickness, color }, i) => {
      const fill = colors[color];
      const width = Math.abs(x2 - x);
      const height = Math.abs(y2 - y);
      if (kind === 'line') return <line key={i} x1={x} y1={y} x2={x2} y2={y2}
        stroke={fill} strokeWidth={thickness ?? 2} vectorEffect="non-scaling-stroke" />;
      if (kind === 'oval') return <ellipse key={i} fill={fill}
        cx={(x + x2) / 2} cy={(y + y2) / 2} rx={width / 2} ry={height / 2} />;
      return <rect key={i} fill={fill} x={Math.min(x, x2)} y={Math.min(y, y2)} width={width} height={height} />;
    })}
  </svg>;
}

export function Intent({ block, disabled }: { block: IntentBlock; disabled: boolean }) {
  const state = useBotIntent(block, disabled, shareText, copy);
  return <div className="bb-field">
    {state.reviewing ? <>
      <strong>{state.verb} this text?</strong>
      <span style={{ whiteSpace: 'pre-wrap' }}>{block.text}</span>
      <div className="bb-axis">
        <button className="bb-control" type="button" onClick={state.cancel}>Cancel</button>
        <button className="bb-control" type="button" onClick={state.confirm} disabled={disabled}>{state.verb}</button>
      </div>
    </> : <button className="bb-control" type="button" disabled={disabled || state.busy}
      aria-label={state.verb + ', ' + block.label} onClick={state.review}>{block.label}</button>}
    {state.status && <span role="status">{state.status}</span>}
  </div>;
}
