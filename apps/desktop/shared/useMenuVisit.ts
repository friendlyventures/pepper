import { useState } from 'react';

type Root = 'settings' | 'contacts' | 'profile' | 'saved' | 'newGroup';
type Parent = 'settings' | 'contacts';
type Visit = {
  account: string;
  root?: Root;
  // Keep the destination below a conversation mounted, including its
  // search and scroll state. Selecting an unrelated chat replaces this trip.
  parent?: Parent;
  previous: string | null;
};

export function useMenuVisit(account: string) {
  const [state, set] = useState<Visit>();
  const visit = state?.account === account ? state : undefined;
  const [returning, restore] = useState<Root>();
  return {
    parent: visit?.parent,
    previous: visit?.previous ?? null,
    root: visit?.root,
    returning,
    enter(root: Root, previous: string | null) {
      set({ account, root, previous });
    },
    follow(parent: Parent, previous: string | null) {
      set({ account, parent, previous, root: visit?.root === parent ? parent : undefined });
    },
    back() {
      if (visit?.parent) {
        set({ ...visit, parent: undefined });
      } else {
        restore(visit?.root);
        set(undefined);
      }
    },
    reset() {
      set(undefined);
      restore(undefined);
    },
  };
}
