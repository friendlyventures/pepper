import { requireNativeComponent, UIManager, type ViewProps } from 'react-native';

// PepperCallVideo is an NSView. Its native hitTest passes through clicks.
// RN's pointerEvents setter would send it the UIKit-only setUserInteractionEnabled:.
export const CallVideo = UIManager.hasViewManagerConfig('PepperCallVideo')
  ? requireNativeComponent<Pick<ViewProps, 'style' | 'accessibilityLabel' | 'accessibilityHint'> & {
    callId: string;
    local: boolean;
    cameraOnly?: boolean;
    contentFit: 'cover' | 'contain';
  }>('PepperCallVideo') : undefined;
