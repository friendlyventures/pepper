// A listener may tap Transcribe while their outgoing note is already being
// processed. Share only the recognition work. Publication belongs to the
// opted-in sender's queue, never this player.
const recognition = new Map<string, Promise<string>>();
export function transcribeMemo(io: { transcribeVoice(data: string): Promise<string> }, wav: string): Promise<string> {
  const pending = recognition.get(wav);
  if (pending) return pending;
  const result = io.transcribeVoice(wav).then(text => {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('No speech recognized');
    return trimmed;
  }).finally(() => recognition.delete(wav));
  recognition.set(wav, result);
  return result;
}
