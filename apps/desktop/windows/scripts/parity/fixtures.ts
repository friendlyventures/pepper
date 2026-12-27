import type { ChatsProps } from '../../../../mobile/model';

export function makeChat(overrides: Partial<ChatsProps> = {}): ChatsProps {
  return {
    account: { id: 'me', name: 'Demo' },
    contacts: [{ id: 'river', name: 'River Park' }],
    messages: [], connection: 'online',
    canReply: true, canReact: true, supportsCaptionReactions: true,
    canSendImages: true, canSendVideos: true,
    send() { throw new Error('Unexpected send in parity fixture'); },
    sendPhotos() { throw new Error('Unexpected photo send in parity fixture'); },
    sendAttachment() { throw new Error('Unexpected attachment send in parity fixture'); },
    react() {}, retry() {}, markRead() {}, setBusy() {}, async endSession() {},
    ...overrides,
  };
}
