import { File } from 'expo-file-system';
import { ImageManipulator, type ImageRef, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync, UIImagePickerPreferredAssetRepresentationMode } from 'expo-image-picker';
import { Platform } from 'react-native';

import { avatarCrop, transparentAvatar } from '../avatarPhoto';

type Crop = ReturnType<typeof avatarCrop>;
export type CropRequest = {
  uri: string; width: number; height: number; finish: (crop?: Crop) => void;
};

async function portrait(image: ImageRef) {
  const file = new File((await image.saveAsync({ format: SaveFormat.PNG })).uri);
  try {
    const bytes = await file.bytes();
    const png = transparentAvatar(bytes);
    if (png) {
      if (png.length > 18_432) return;
      if (png !== bytes) file.write(png);
      return await file.base64();
    }
    if (image.width === 160) {
      for (const compress of [0.8, 0.55, 0.35]) {
        const jpeg = new File((await image.saveAsync({ format: SaveFormat.JPEG, compress })).uri);
        try {
          if (jpeg.size <= 18_432) return await jpeg.base64();
        } finally {
          jpeg.delete();
        }
      }
      throw new Error('This photo is too large. Choose a different photo.');
    }
  } finally {
    file.delete();
  }
}

// Android crops to PNG for PNG input at quality 1. On iOS the legacy
// editor can return JPEG even for PNGs. Request the original and use
// native scroll/zoom to choose the region before rendering it.
export async function pickAvatar(edit: (request: CropRequest) => void) {
  const result = await launchImageLibraryAsync({
    mediaTypes: ['images'], allowsEditing: Platform.OS === 'android', aspect: [1, 1],
    preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current, quality: 1,
  });
  if (result.canceled) return;
  const { uri, width, height } = result.assets[0];
  const crop = Platform.OS === 'ios'
    ? await new Promise<Crop | undefined>(finish => edit({ uri, width, height, finish }))
    : avatarCrop({ width, height });
  if (!crop) return;

  const context = ImageManipulator.manipulate(uri).crop(crop).resize({ width: 160, height: 160 });
  const original = await context.renderAsync();
  context.release();
  try {
    const first = await portrait(original);
    if (first) return first;
    for (const size of [144, 128, 112, 96, 80, 64, 48]) {
      const resize = ImageManipulator.manipulate(original).resize({ width: size, height: size });
      const image = await resize.renderAsync();
      resize.release();
      try {
        const photo = await portrait(image);
        if (photo) return photo;
      } finally {
        image.release();
      }
    }
    throw new Error('This photo is too large. Choose a different photo.');
  } finally {
    original.release();
  }
}
