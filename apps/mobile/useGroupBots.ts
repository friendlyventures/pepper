import { randomUUID } from 'expo-crypto';
import { useRef, useState } from 'react';

import { currentGroupBotChoice, editableBotVersion, groupBotChoice, groupBotReview, initialNameError, inviteApp, sameGroupApp } from './bots';
import { GroupCreationError, type ChatsProps, type GroupActions, type GroupBotChoice, type Person } from './model';

type Review = { person: Person; choice: GroupBotChoice; draft?: string };

// Keep reviewed identities apart from human invitation IDs. Losing a contact
// while this form is open must never silently drop it from the submission.
export function useGroupBots(chat: ChatsProps, creating: boolean) {
  const [pending, setPending] = useState<Review>();
  const [choices, setChoices] = useState<Review[]>([]);
  const [expanded, setExpanded] = useState<boolean>();
  const [collapsedSearch, setCollapsedSearch] = useState<string>();
  const attempt = useRef<{ key: string; requestId: string } | undefined>(undefined);

  function section(available: Person[], query: string) {
    const search = query.trim().toLowerCase();
    const matches = available.filter(p => p.name.toLowerCase().includes(search));
    const people = creating ? matches.filter(p => !p.bot) : matches;
    const bots = creating ? matches.filter(p => p.bot) : [];
    const open = search ? collapsedSearch !== search : expanded ?? !people.length;
    return {
      visible: creating && bots.length > 0, expanded: open, bots, people,
      label: 'Bots and apps', count: choices.length,
      toggle() {
        if (search) setCollapsedSearch(open ? search : undefined);
        else setExpanded(!open);
      },
    };
  }

  function current({ person, choice }: Review) {
    const contact = chat.contacts.find(p => p.id === person.id);
    return creating && !!chat.bots && !!contact && currentGroupBotChoice(contact, choice) &&
      person.name === contact.name && sameGroupApp(person.bot?.groupApp, contact.bot?.groupApp) &&
      editableBotVersion(person) === editableBotVersion(contact);
  }

  function selected(id: string) {
    return choices.find(item => item.choice.id === id)?.choice;
  }

  function toggle(person: Person) {
    if (pending) return;
    if (selected(person.id)) {
      setChoices(items => items.filter(item => item.choice.id !== person.id));
      return;
    }
    const choice = groupBotChoice(person);
    if (!creating || !chat.bots || !person.bot || !choice) return;
    setPending({ person: { ...person, bot: { ...person.bot } }, choice });
  }

  function reviewFor(item: Review) {
    const { person, choice } = item;
    const stale = !current(item);
    const app = inviteApp(person);
    const canAllowUpdates = !app && !!editableBotVersion(person);
    const nameDraft = item.draft ?? '';
    const review = groupBotReview(person, choice.allowGroup, app);
    return {
      ...review, person, stale, canAllowUpdates,
      creation: stale ? undefined : app?.creation, nameDraft, nameError: initialNameError(nameDraft),
      setName(value: string) { if (!stale && app?.creation) setPending({ ...item, draft: value }); },
      title: 'Add ' + person.name + '?',
      explanation: stale ? 'Access changed. Go back and review the available contacts.' : review.explanation,
      details: stale ? undefined : review.details,
      allowUpdates: choice.allowUpdates,
      setUpdates(value: boolean) {
        if (!stale && canAllowUpdates) setPending({ person, choice: { ...choice, allowUpdates: value } });
      },
      confirm(withApp = false) {
        const reviewed = groupBotChoice(person, choice.allowUpdates, withApp, nameDraft);
        if (stale || !reviewed) return;
        setChoices(items => items.some(p => p.choice.id === choice.id) ? items : [...items, { person, choice: reviewed }]);
        setPending(undefined);
      },
      cancel() { setPending(undefined); },
    };
  }

  const error = choices.every(current) ? '' : 'Access changed. Remove unavailable bots or apps before creating the group.';
  return {
    section, ids: choices.map(item => item.choice.id), selected, toggle, error,
    label(id: string) {
      const choice = selected(id);
      if (choice?.groupApp) return choice.initialName || choices.find(item => item.choice.id === id)?.person.bot?.groupApp?.name;
      return choice && (choice.allowUpdates ? 'Updates allowed' : 'Mentions and replies');
    },
    review: pending && reviewFor(pending),
    removeStale() { setChoices(items => items.filter(current)); },
    async create(actions: GroupActions, members: string[], title?: string, photo?: string) {
      if (!creating || error || pending) throw new GroupCreationError(error || 'Finish reviewing the group first.');
      if (!choices.length) return actions.create(members, title, photo);
      const bots = choices.map(item => item.choice);
      // A transport failure may hide a completed create. Retry this draft
      // with the same ID, never a later, deliberately different group.
      const key = JSON.stringify([chat.account.id, members, title, photo, bots]);
      if (attempt.current?.key !== key) attempt.current = { key, requestId: randomUUID() };
      return actions.create(members, title, photo, { requestId: attempt.current.requestId, bots });
    },
  };
}
