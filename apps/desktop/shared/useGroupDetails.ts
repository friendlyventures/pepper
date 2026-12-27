import { useState } from 'react';
import { groupAuthor } from '../../mobile/groups';
import type { GroupActions, Person } from '../../mobile/model';
import { validDisplayName } from '../../mobile/pairing';

export const maxMembers = 10;

export function useGroupDetails(peer: Person, account: Person, actions: GroupActions | undefined,
  working: boolean, perform: (action: () => Promise<string>) => Promise<void>) {
  const [title, setTitle] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const { members = [], pending = [], creator } = peer.group ?? {};
  const owner = creator === account.id;
  const editable = !!actions && !!peer.group && !peer.deleted;
  const name = title?.trim();
  const invalid = !!name && !validDisplayName(name);
  const canSave = editable && !working && !!name && name !== peer.name && !invalid;

  function save() {
    if (!actions || !canSave) return;
    void perform(async () => {
      await actions.rename(peer.id, name);
      setTitle(undefined);
      return '';
    });
  }

  function member(person: Person, invited: boolean) {
    // An invite can become a membership during confirmation. Never apply
    // a pending cancellation to a newly joined member.
    const key = (invited ? 'pending:' : 'member:') + person.id;
    const mine = account.id === person.id;
    const canRemove = editable && owner && !mine;
    return {
      key, canRemove, removing: confirm === key,
      name: mine ? 'You' : invited ? person.name : groupAuthor(peer, person.id).name,
      enabled: !invited && !peer.deleted && !person.deleted && !working,
      creator: !invited && person.id === creator,
      label: invited ? 'Cancel invite' : 'Remove',
      remove() {
        if (!actions || !canRemove || working || confirm !== key) return;
        void perform(async () => {
          await actions.remove(peer.id, person.id);
          setConfirm(undefined);
          return '';
        });
      },
    };
  }
  return {
    members, pending, member, editable, canSave, invalid, save, title: title ?? peer.name, setTitle,
    canAdd: editable && owner && members.length + pending.length < maxMembers,
    canLeave: editable && !owner, leaving: confirm === 'leave', setConfirm,
  };
}
