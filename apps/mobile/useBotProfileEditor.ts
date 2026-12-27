import { useRef, useState } from 'react';
import { botProfileConflict, editableBotVersion } from './bots';
import type { BotProfileEdit, ChatsProps, Person } from './model';
import { validDisplayName } from './pairing';

export const botNameLimit = 100;
export const botDescriptionLimit = 300;

type Draft = BotProfileEdit & {
  account: string;
  id: string;
  busy: boolean;
  error: string;
};

export function useBotProfileEditor(chat: ChatsProps, person: Person | undefined) {
  const [draft, setDraft] = useState<Draft>();
  const saving = useRef(false);
  // A profile can also be opened from a group roster. Only the synced
  // direct contact can advertise permission to edit the hosted bot.
  const contact = person?.bot && chat.contacts.find(p => p.id === person.id);
  const version = editableBotVersion(contact);
  const edit = chat.bots?.editProfile;
  const account = chat.account.id;
  if (draft && (!version || !edit || draft.id !== person?.id || draft.account !== account)) {
    setDraft(undefined);
    return;
  }
  if (!contact?.bot || !version || !edit) return;

  const initial: Draft = {
    account, id: contact.id, profileVersion: version,
    name: contact.name, description: contact.bot.description, busy: false, error: '',
  };
  const fields = draft ?? initial;
  const name = fields.name.trim();
  const description = fields.description.trim();
  const photo = fields.photo === undefined ? contact.photo : fields.photo ?? undefined;
  const dirty = name !== initial.name || description !== initial.description || photo !== contact.photo;
  const validation = fields.profileVersion !== version ? botProfileConflict :
    !name ? 'Enter a bot name.' :
    !validDisplayName(name) ? 'Choose a shorter name without special formatting.' :
    Array.from(description).length > botDescriptionLimit || /[\p{Cc}\u2028\u2029]/u.test(description)
      ? 'Use a single line of up to 300 characters.' :
    photo !== undefined && (!photo || photo.length > 24576) ? 'Choose a smaller photo.' : '';
  const canSave = dirty && !validation && !fields.busy;

  function update(change: Partial<BotProfileEdit>) {
    setDraft(current => current?.busy ? current : { ...(current ?? initial), ...change, error: '' });
  }

  return {
    editing: !!draft, busy: fields.busy, dirty, canSave,
    error: fields.busy ? '' : validation || fields.error,
    name: fields.name, description: fields.description, photo,
    start: () => update({}),
    cancel: () => setDraft(current => current?.busy ? current : undefined),
    setName: (value: string) => update({ name: value }),
    setDescription: (value: string) => update({ description: value }),
    setPhoto: (value: string | null) => update({ photo: value }),
    async save(): Promise<boolean> {
      if (!draft || !canSave || saving.current) return false;
      saving.current = true;
      const pending = { ...draft, busy: true, error: '' };
      setDraft(pending);
      try {
        await edit(draft.id, { profileVersion: draft.profileVersion, name, description, photo: draft.photo });
        setDraft(current => current === pending ? undefined : current);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Couldn’t save the bot profile. Try again.';
        setDraft(current => current === pending ? { ...draft, error: message } : current);
        return false;
      } finally {
        saving.current = false;
      }
    },
  };
}
