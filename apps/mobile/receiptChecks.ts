// Center both glyphs in the same slot so the name and time stay put
// when a message moves from sent to delivered. The trailing stroke
// echoes the first tick without crossing it or masking the row behind it.
export const receiptChecks = {
  width: 14,
  height: 10,
  stroke: 1.5,
  single: [[3, 5.5, 5.75, 8.25], [5.75, 8.25, 11, 1.75]],
  double: [[1, 5.5, 3.75, 8.25], [3.75, 8.25, 9, 1.75], [7.75, 8.25, 13, 1.75]],
} as const;
