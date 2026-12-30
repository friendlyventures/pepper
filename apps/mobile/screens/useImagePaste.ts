import { type NativeModule, requireNativeModule } from 'expo';
import { type ComponentRef, type RefObject, useEffect, useEffectEvent } from 'react';
import { findNodeHandle, type TextInput } from 'react-native';

import type { DraftMedia } from '../draftMedia';
import { releaseDraftSource } from '../mobileMediaExport';

type Paste = { tag: number; images: DraftMedia[]; skipped: boolean; error?: string };
declare class Actions extends NativeModule<{
  onImagePaste: (paste: Paste) => void;
  onTextPaste: (paste: { tag: number; text: string }) => void;
}> {
  setImagePaste(tag: number, enabled: boolean): Promise<boolean>;
}

// The existing media paste delegate also reports text it is about to insert.
export function useTextPaste(input: RefObject<ComponentRef<typeof TextInput> | null>, enabled: boolean,
  paste: (text: string) => void) {
  const receive = useEffectEvent((text: string) => {
    if (enabled) paste(text);
  });
  useEffect(() => {
    if (!enabled || !input.current) return;
    const tag = findNodeHandle(input.current);
    if (tag == null) return;
    const listener = requireNativeModule<Actions>('PepperActions').addListener('onTextPaste', event => {
      if (event.tag === tag) receive(event.text);
    });
    return () => listener.remove();
  }, [enabled, input]);
}

export function useImagePaste(input: RefObject<ComponentRef<typeof TextInput> | null>, enabled: boolean,
  onImages: (images: DraftMedia[], warning?: string) => void) {
  const append = useEffectEvent((images: DraftMedia[], warning?: string) => {
    if (!enabled) {
      for (const image of images) releaseDraftSource(image.source);
      return;
    }
    // A paste may be a preview, an edited copy or clipboard conversion.
    // Never offer it as an unmodified original.
    onImages(images.map(image => image.source
      ? { ...image, source: { ...image.source, originalAvailable: false } } : image), warning);
  });
  useEffect(() => {
    if (!enabled || !input.current) return;
    const tag = findNodeHandle(input.current);
    if (tag == null) return;
    const native = requireNativeModule<Actions>('PepperActions');
    const listener = native.addListener('onImagePaste', paste => {
      if (paste.tag !== tag) return;
      append(paste.images, paste.error || (paste.skipped
        ? 'Paste up to six supported attachments. Try choosing the missing items from Photos.'
        : undefined));
    });
    // Fabric can commit the native editor one frame after React mounts.
    let alive = true;
    void native.setImagePaste(tag, true).then(attached => {
      if (!attached) requestAnimationFrame(() => {
        if (alive) void native.setImagePaste(tag, true);
      });
    });
    return () => {
      alive = false;
      listener.remove();
      void native.setImagePaste(tag, false);
    };
  }, [enabled, input]);
}
