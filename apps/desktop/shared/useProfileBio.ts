import { useRef, useState } from 'react';
import { useChat } from '../../mobile/chatContext';
import { bioError, bioLimit } from '../../mobile/profileBio';

export function useProfileBio() {
  const { account, canEditBio, setBio } = useChat();
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const original = account.bio ?? '';
  const value = draft?.trim();
  const validation = bioError(value ?? '');
  const supported = !!(canEditBio && setBio);
  const editing = supported && draft !== undefined;
  const canSave = editing && !saving && !validation && value !== original;

  function start() {
    setDraft(original);
    setError('');
  }
  function cancel() {
    if (!pending.current) setDraft(undefined);
  }
  async function save() {
    if (pending.current || !canSave || !setBio || value === undefined) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await setBio(value);
      setDraft(undefined);
    } catch {
      setError('Couldn’t save your bio. Please try again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return {
    supported, editing, saving, canSave, save, cancel, start, draft,
    change(text: string) { setDraft(text); setError(''); },
    counter: Array.from(value ?? '').length + '/' + bioLimit,
    error: validation || error,
    label: original ? 'Edit bio' : 'Add bio',
  };
}
