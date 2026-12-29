import { requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

type VideoProps = ViewProps & {
  callId: string;
  local: boolean;
  contentFit: 'cover' | 'contain';
};

// Older PepperIroh modules support voice but have no video view. Check
// registration before asking Expo for a component, even on a voice-only call.
const props = globalThis.expo?.getViewConfig?.('PepperIroh')?.validAttributes;
export const CallVideo = props?.callId && props.local && props.contentFit
  ? requireNativeView<VideoProps>('PepperIroh') : null;

export const callKinds = CallVideo ? ['voice', 'video'] as const : ['voice'] as const;
