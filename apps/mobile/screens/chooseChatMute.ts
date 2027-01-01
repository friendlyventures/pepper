import { requireNativeModule } from 'expo';
import { ActionSheetIOS, findNodeHandle, Platform } from 'react-native';
import type { ChatMuteMenu } from '../chatMuteMenu';

type Options = {
  anchor?: Parameters<typeof findNodeHandle>[0]; tab?: ChatMuteMenu['choices'][number]; onDismiss?: () => void;
};

// Keep the exact actions offered when the menu opened. Another device
// can mute or unmute this chat while the native picker is visible.
export function chooseChatMute(menu: ChatMuteMenu, { anchor, tab, onDismiss }: Options = {}) {
  const choices = tab ? [...menu.choices, tab] : menu.choices;
  const title = menu.muted ? menu.status : 'Chat notifications';
  const options = choices.map(choice => choice.label);
  function select(index: number) {
    onDismiss?.();
    choices[index]?.run();
  }
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({
      title, options: [...options, 'Cancel'], cancelButtonIndex: choices.length,
      anchor: findNodeHandle(anchor) ?? undefined,
    }, select);
  } else {
    const actions = requireNativeModule<{
      showMuteChoices(title: string, options: string[]): Promise<number>;
    }>('PepperActions');
    void actions.showMuteChoices(title, options).then(select, () => onDismiss?.());
  }
}
