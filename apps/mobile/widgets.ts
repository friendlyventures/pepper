import { requireOptionalNativeModule } from 'expo';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

import { widgetDirectory } from './widgetDirectory';

const native = Platform.OS === 'ios' || Platform.OS === 'android'
  ? requireOptionalNativeModule<{ update: (json: string) => Promise<void> }>('PepperWidgets') : null;
export const widgetHash = (input: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input);
export const widgets = native && widgetDirectory(widgetHash, json => native.update(json));
