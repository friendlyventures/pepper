import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { ContactActions, ContactInvitation } from './model';
import { NodeError } from './nodeApi';

// Keep management handles in memory only. An invite can be claimed or
// revoked elsewhere without a chat message or a change to the contact list.
export function useContactInvitations(requests: ContactActions | undefined, active: boolean) {
  const list = requests?.listInvites;
  const remove = requests?.revokeInvite;
  const [invitations, setInvitations] = useState<ContactInvitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<string>();
  const mutation = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const [revision, reload] = useState(0);
  const refresh = useCallback(() => reload(n => n + 1), []);

  useEffect(() => {
    setInvitations([]);
    setError('');
    setLoading(true);
  }, [list]);

  useEffect(() => {
    if (!active) return;
    if (!list) {
      setLoading(false);
      setError('Connect to your node to manage invitations.');
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      ++generation.current;
      clearTimeout(timer);
    };
    const load = async () => {
      stop();
      if (AppState.currentState === 'background' || mutation.current) return;
      const turn = generation.current;
      try {
        const rows = await list();
        if (turn !== generation.current) return;
        const now = Date.now();
        const live = rows.filter(row => row.expiresAt > now);
        setInvitations(live);
        setError('');
        timer = setTimeout(load, Math.min(15_000, ...live.map(row => row.expiresAt - now)));
      } catch (reason) {
        if (turn !== generation.current) return;
        const unsupported = reason instanceof NodeError && [400, 404, 422].includes(reason.status);
        setError(unsupported ? 'Update your node to manage invitations.' : 'Couldn’t refresh invitations. Check your connection.');
        if (!unsupported) timer = setTimeout(load, 30_000);
      } finally {
        if (turn === generation.current) setLoading(false);
      }
    };
    void load();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void load();
      else stop();
    });
    return () => { stop(); listener.remove(); };
  }, [active, list, revision]);

  const revoke = useCallback(async (id: string) => {
    if (!remove || mutation.current) throw new Error('Invitation unavailable');
    mutation.current = id;
    ++generation.current;
    setRevoking(id);
    try {
      await remove(id);
      setInvitations(previous => previous.filter(item => item.id !== id));
    } finally {
      mutation.current = undefined;
      setRevoking(undefined);
      // A lost acknowledgement may still mean the link was revoked.
      refresh();
    }
  }, [remove, refresh]);

  return { invitations, loading, error, refresh, revoke, revoking };
}
