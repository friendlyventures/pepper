import { useEffect, useMemo, useState } from 'react';
import type { Person } from './model';
import { typingHeads } from './typingHeads';

export function useTypingHeads(peer: Person, accountId: string, ids?: readonly string[]) {
  const { heads, label } = useMemo(() => typingHeads(peer, accountId, ids), [peer, accountId, ids]);
  // Let departing portraits finish fading without duplicating a member who
  // resumed typing or keeping outgoing names in the accessibility label.
  const [prior, setPrior] = useState(heads);
  const departing = prior.filter(h => !heads.some(n => h.person.id === n.person.id));
  const leaving = departing.length > 0;
  useEffect(() => {
    if (!leaving) {
      setPrior(heads);
      return;
    }
    const timer = setTimeout(() => setPrior(heads), 180);
    return () => clearTimeout(timer);
  }, [heads, leaving]);
  return { heads, departing, label };
}
