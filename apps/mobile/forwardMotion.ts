import type { Message } from './model';

// The thumbnail represents only the first item. Count the entire selection,
// independently of whether the sender or captions are hidden.
export function forwardMotion(messages: readonly Pick<Message, 'image'>[]) {
  const count = messages.reduce((n, message) => n + ((message.image?.motionSize ?? 0) > 0 ? 1 : 0), 0);
  if (!count) return null;
  const batch = messages.length > 1;
  const photos = batch ? `${count} Live Photo${count === 1 ? '' : 's'}` : 'Live Photo';
  return {
    label: batch ? `${count} Live` : 'Live',
    description: `${photos} with motion and any recorded sound`,
  };
}
