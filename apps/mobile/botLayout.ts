import type { BotBlock, DrawingShape } from './botBlock';

export type RangeBlock = Extract<BotBlock, { type: 'range' }>;
export type PanelBlock = Extract<BotBlock, { type: 'panel' }>;
export type IntentBlock = Extract<BotBlock, { type: 'intent' }>;

export function rangeValue(block: RangeBlock, fraction: number) {
  const { min, max, step = 1 } = block;
  if (!Number.isFinite(fraction)) return block.value;
  return min + step * Math.round(Math.max(0, Math.min(1, fraction)) * ((max - min) / step));
}

export function rangeLabel(block: RangeBlock, value: number) {
  return String(value) + (block.unit ? ' ' + block.unit : '');
}

// Resolve lines in display coordinates so that a non-square viewport
// changes the angle but never distorts the stroke.
export function drawingFrame(shape: DrawingShape, width: number, height: number) {
  const left = shape.x * width / 1000;
  const top = shape.y * height / 1000;
  const dx = (shape.x2 - shape.x) * width / 1000;
  const dy = (shape.y2 - shape.y) * height / 1000;
  if (shape.kind === 'line') {
    const length = Math.hypot(dx, dy);
    const stroke = shape.thickness ?? 2;
    return { left: left + (dx - length) / 2, top: top + (dy - stroke) / 2,
      width: length, height: stroke, angle: Math.atan2(dy, dx) };
  }
  return { left: left + Math.min(0, dx), top: top + Math.min(0, dy),
    width: Math.abs(dx), height: Math.abs(dy), angle: 0 };
}

export const inputModes = {
  text: 'text', number: 'numeric', phone: 'tel', decimal: 'decimal', email: 'email',
} as const;

export type ShareText = (text: string, active: () => boolean) => Promise<unknown>;
