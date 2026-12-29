import { requireNativeComponent, UIManager, type ViewProps } from 'react-native';

// Decoded frames stay on the native side. Older app builds have no surface.
export const CallVideo = UIManager.hasViewManagerConfig('PepperCallVideo')
  ? requireNativeComponent<ViewProps & {
    callId: string;
    local: boolean;
    contentFit: 'cover' | 'contain';
  }>('PepperCallVideo') : undefined;
