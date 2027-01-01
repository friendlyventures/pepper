import { useState } from 'react';
import { editableBotVersion, groupBotChoice, groupBotReview, reviewPair, sameReview } from './bots';
import { GroupCreationError, type ChatsProps } from './model';

// Both the contact profile and the member picker capture the pair when the
// review opens. Never apply a posting choice to a different pair or grant.
export function useBotInvite(chat: ChatsProps, choice: ReturnType<typeof reviewPair>) {
  const [updatesFor, setUpdatesFor] = useState<ReturnType<typeof reviewPair>>();
  const current = choice && reviewPair(chat, choice.bot.id, choice.target.id);
  const eligible = sameReview(choice, current);
  const revision = choice?.target.group?.botAdditionRevision;
  const canAllowUpdates = eligible && !!revision && !!editableBotVersion(choice?.bot);
  const allowUpdates = canAllowUpdates && sameReview(updatesFor, current);
  const approval = !!revision && choice?.bot.bot?.groupCreation === 'approve';
  const stale = 'The contact or group changed. Go back and review access again.';
  const review = choice && groupBotReview(choice.bot, approval);

  function reset() { setUpdatesFor(undefined); }
  return {
    eligible, canAllowUpdates, allowUpdates, reset,
    explanation: eligible && review ? review.explanation : stale,
    updatesHint: review?.updatesHint ?? '',
    confirmLabel: review?.confirmLabel ?? 'Add to group',
    setUpdates(value: boolean) {
      setUpdatesFor(value && canAllowUpdates ? choice : undefined);
    },
    async confirm() {
      if (!eligible || !choice || !chat.bots) throw new GroupCreationError(stale);
      const { bot, target } = choice;
      if (revision) {
        const reviewed = groupBotChoice(bot, allowUpdates);
        if (!reviewed) throw new GroupCreationError(stale);
        await chat.bots.addToGroup(bot.id, target.id, { botAdditionRevision: revision, bot: reviewed });
      } else {
        await chat.bots.addToGroup(bot.id, target.id);
      }
      reset();
    },
  };
}
