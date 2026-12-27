import { useRef, type ReactNode } from 'react';
import { Camera } from 'lucide-react';
import type { useAction } from './useAction';

async function portrait(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 40 * 1024 * 1024) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error();
    const edge = Math.min(bitmap.width, bitmap.height);
    // Only downsize for transparency. Always draw from the original pixels.
    for (const size of [160, 144, 128, 112, 96, 80, 64, 48]) {
      canvas.width = canvas.height = size;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, (bitmap.width - edge) / 2, (bitmap.height - edge) / 2, edge, edge, 0, 0, size, size);
      if (size === 160 && !ctx.getImageData(0, 0, size, size).data.some((v, i) => i % 4 === 3 && v < 255)) {
        for (const quality of [.86, .72, .55, .35]) {
          const jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
          if (jpeg && jpeg.length <= 24576) return jpeg;
        }
        break;
      }
      const png = canvas.toDataURL('image/png').split(',')[1];
      if (png && png.length <= 24576) return png;
    }
    throw Error();
  } finally {
    bitmap.close();
  }
}

export function PhotoPicker({ disabled, label, pick, children, perform, failure }: {
  disabled: boolean; label: string; pick: (photo: string) => Promise<string>; children?: ReactNode;
  perform: ReturnType<typeof useAction>['perform']; failure: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input type="file" hidden ref={input} accept="image/jpeg,image/png,image/webp" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) void perform(async () => pick(await portrait(file)), failure);
    }} />
    <button type="button" className={children ? 'win-pick-avatar' : 'win-action'} disabled={disabled}
      title={label} aria-label={label} onClick={() => input.current?.click()}>
      {children ?? <><Camera size={15} />{label}</>}</button>
  </>;
}
