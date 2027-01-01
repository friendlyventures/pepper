import { useLayoutEffect, useRef } from 'react';
import type { ChatAttachment, ChatsProps, Person } from './model';
import { showAlert } from './showAlert';

const detail = 'A linked Apple device can download and transcribe new voice messages you send. Everyone in each chat can read and search the saved text. It may contain errors.';

export function voiceTranscriptSettings(chat: ChatsProps) {
  if (chat.voiceTranscriptSharing === undefined || !chat.setVoiceTranscriptSharing) return;
  return {
    title: 'Share voice transcripts',
    detail: detail + (chat.voiceTranscriptSharing ? ' Turning this off keeps existing transcripts.' : ''),
    value: chat.voiceTranscriptSharing === true,
    onValueChange: chat.setVoiceTranscriptSharing,
  };
}

// Never open a prompt automatically or delay Send. A choice on another linked
// device, leaving the draft or ending the session invalidates an open alert.
export function useVoiceTranscriptChoice(chat: ChatsProps, peer: Person | undefined, draft?: ChatAttachment) {
  const eligible = peer && !peer.bot && !peer.deleted && draft?.kind === 'voice' &&
    chat.voiceTranscriptSharing === null && !!chat.setVoiceTranscriptSharing;
  const pending = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => () => { pending.current = undefined; }, [chat.account.id, peer?.id, draft, eligible]);
  const choose = chat.setVoiceTranscriptSharing;
  if (!eligible || !choose) return;
  function open() {
    const ticket = pending.current = Symbol();
    function finish(enabled?: boolean) {
      if (pending.current !== ticket) return;
      pending.current = undefined;
      if (enabled !== undefined) choose?.(enabled);
    }
    showAlert('Share transcripts?', detail, [
      { text: 'Cancel', style: 'cancel', onPress: () => finish() },
      { text: 'Keep Off', onPress: () => finish(false) },
      { text: 'Turn On', onPress: () => finish(true) },
    ]);
  }
  return { label: 'Share transcripts?', open };
}
