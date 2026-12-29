// A single range covers native player probes and seeking. Reject ambiguous
// ranges instead of silently downloading the full video on every seek.
export function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (offset <= end) return { offset, length: end - offset + 1 };
}
