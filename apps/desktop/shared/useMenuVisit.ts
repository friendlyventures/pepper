import { useState } from 'react';

type Root = 'settings' | 'contacts' | 'profile' | 'saved' | 'newGroup';
export type MenuDestination = Root | 'calls';
type Parent = 'settings' | 'contacts';
type Visit = {
  account: string;
  root?: Root;
  // Keep the destination below a conversation mounted, including its
  // search and scroll state. Selecting an unrelated chat replaces this trip.
  parent?: Parent;
  // Calls owns its own visible/seen state. Remember the route to return
  // through without keeping the history marked seen under a transcript.
  history?: 'menu' | 'direct';
  returning?: Root;
  previous: string | null;
};

export function useMenuVisit(account: string) {
  const [state, set] = useState<Visit>();
  const visit = state?.account === account ? state : undefined;
  return {
    parent: visit?.parent,
    history: visit?.history,
    backLabel: visit?.history ? 'Back to Calls' :
      visit?.parent === 'contacts' ? 'Back to Contacts' :
      visit?.parent === 'settings' ? 'Back to Settings' :
      visit?.root === 'saved' ? 'Back to menu' : undefined,
    previous: visit?.previous ?? null,
    root: visit?.root,
    returning: visit?.returning,
    enter(root: Root, previous: string | null) {
      set({ account, root, previous });
    },
    follow(parent: Parent, previous: string | null) {
      set({ account, parent, previous, root: visit?.root === parent ? parent : undefined });
    },
    followHistory(previous: string | null, fromMenu: boolean) {
      set({ account, previous, history: fromMenu ? 'menu' : 'direct' });
    },
    back() {
      if (visit?.parent) {
        set({ ...visit, parent: undefined });
      } else {
        set(visit?.root ? { account, returning: visit.root, previous: null } : undefined);
      }
    },
    reset() {
      set(undefined);
    },
  };
}
