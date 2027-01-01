import { useState } from 'react';
import { editableBotVersion, groupBotChoice, groupBotReview, initialNameError, inviteApp, reviewPair, sameReview } from './bots';
import { GroupCreationError, type ChatsProps } from './model';

// Both the contact profile and the member picker capture the pair when the
// review opens. Never apply a posting choice to a different pair or grant.
export function useBotInvite(chat: ChatsProps, choice: ReturnType<typeof reviewPair>) {
  const [updatesFor, setUpdatesFor] = useState<ReturnType<typeof reviewPair>>();
  const [draft, setDraft] = useState<{ choice: typeof choice; value: string }>();
  const current = choice && reviewPair(chat, choice.bot.id, choice.target.id);
  const eligible = sameReview(choice, current);
  const revision = choice?.target.group?.botAdditionRevision;
  const app = revision && choice ? inviteApp(choice.bot) : undefined;
  const canAllowUpdates = eligible && !app && !!revision && !!editableBotVersion(choice?.bot);
  const allowUpdates = canAllowUpdates && sameReview(updatesFor, current);
  const approval = !!revision && choice?.bot.bot?.groupCreation === 'approve';
  const stale = 'The contact or group changed. Go back and review access again.';
  const review = choice && groupBotReview(choice.bot, approval, app, choice.target.name);

  const nameDraft = draft && sameReview(draft.choice, current) ? draft.value : '';
  function reset() { setUpdatesFor(undefined); setDraft(undefined); }
  return {
    eligible, canAllowUpdates, allowUpdates, reset,
    creation: eligible ? app?.creation : undefined, nameDraft, nameError: initialNameError(nameDraft),
    setName(value: string) { if (eligible && app?.creation) setDraft({ choice, value }); },
    explanation: eligible && review ? review.explanation : stale,
    details: eligible ? review?.details : undefined,
    updatesHint: review?.updatesHint ?? '',
    confirmLabel: review?.confirmLabel ?? 'Add to group',
    chatOnlyLabel: review?.chatOnlyLabel,
    setUpdates(value: boolean) {
      setUpdatesFor(value && canAllowUpdates ? choice : undefined);
    },
    async confirm(withApp = false) {
      if ((withApp && !app) || !eligible || !choice || !chat.bots) throw new GroupCreationError(stale);
      const { bot, target } = choice;
      if (revision) {
        if (withApp && app?.creation && initialNameError(nameDraft)) throw new GroupCreationError(initialNameError(nameDraft));
        const reviewed = groupBotChoice(bot, allowUpdates, withApp, nameDraft);
        if (!reviewed) throw new GroupCreationError(stale);
        await chat.bots.addToGroup(bot.id, target.id, { botAdditionRevision: revision, bot: reviewed });
      } else {
        await chat.bots.addToGroup(bot.id, target.id);
      }
      reset();
    },
  };
}
