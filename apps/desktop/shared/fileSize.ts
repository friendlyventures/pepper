export function sizeLabel(size: number) {
  if (size < 1024) return size + ' B';
  if (size < 1024 ** 2) return Math.ceil(size / 1024) + ' KB';
  if (size >= 1024 ** 3) return (size / 1024 ** 3).toFixed(2) + ' GB';
  return (size / 1024 ** 2).toFixed(1) + ' MB';
}
