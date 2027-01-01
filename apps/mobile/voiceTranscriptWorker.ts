import * as mail from './mailbox';
import type { Device, Message } from './model';
import { NodeError, postVoiceTranscript, rejected } from './nodeApi';
import { transcribeMemo } from './voiceRecognition';

export type VoiceRecognizer = {
  canTranscribeVoice(): Promise<boolean>;
  transcribeVoice(data: string): Promise<string>;
};

// Only an opted-in outgoing message can enter this queue. Local recognition
// can start offline. Transmission always needs a current authenticated sync,
// the server's eligibility marker and the committed message ID.
export function voiceTranscriptWorker(device: Device, io: VoiceRecognizer, context: {
  active(): boolean;
  online(): boolean;
  downloadAllowed(): boolean;
  load(message: Message, active: () => boolean): Promise<string>;
  publish(): void;
  revoke(): Promise<void>;
}) {
  let running = false;
  let unavailableUntil = 0;

  async function drain() {
    if (running || !context.active()) return;
    running = true;
    try {
      while (context.active()) {
        // Skip uncached audio when downloads are restricted so a cache
        // eviction cannot block recognition of a new local recording.
        const online = context.online();
        const job = mail.nextVoiceTranscript(device, online, online && context.downloadAllowed());
        if (!job) return;
        const { message, text } = job;
        const current = () => context.active() && mail.isPendingVoiceTranscript(device, message);
        if (!current()) return;
        try {
          if (text !== undefined) {
            if (!context.online()) return;
            const saved = await postVoiceTranscript(device, message, text);
            if (current() && mail.finishVoiceTranscript(device, message, saved)) context.publish();
            continue;
          }
          if (Date.now() < unavailableUntil) return;
          // No paired download until we know the model can consume it.
          if (!await io.canTranscribeVoice()) {
            unavailableUntil = Date.now() + 60_000;
            return;
          }
          if (!current()) continue;
          let wav = await mail.readCachedVoice(message, current);
          if (!current()) continue;
          if (!wav) {
            // The upload may have completed while the old draft ID was
            // being read. Re-select the promoted row, never fetch by draft.
            if (message.status === 'queued') {
              if (mail.pendingDraft(message.id)) mail.deferVoiceTranscript(device, message);
              continue;
            }
            const visible = () => current() && context.online() && context.downloadAllowed();
            if (!visible()) return;
            wav = await context.load(message, visible);
            if (!current()) continue;
          }
          const candidate = await transcribeMemo(io, wav);
          if (current() && !mail.stageVoiceTranscript(device, message, candidate)) {
            mail.finishVoiceTranscript(device, message);
          }
        } catch (error) {
          if (error instanceof NodeError && error.status === 401) {
            await context.revoke();
            return;
          }
          if (!current()) continue;
          if (rejected(error)) mail.finishVoiceTranscript(device, message);
          else mail.deferVoiceTranscript(device, message);
        }
      }
    } finally {
      running = false;
    }
  }

  // The ordinary mailbox timer also wakes deferred and paired jobs. Never
  // turn a speech or cache failure into an inbox connectivity failure.
  return () => { void drain().catch(() => {}); };
}
