import type { Person } from '../../mobile/model';
import type { MessageSelection } from '../../mobile/useMessageSelection';

export function deletionImpact(peer: Person, choices: MessageSelection['deleteChoices']) {
  const impact = peer.saved ? 'These items will be removed from Saved Messages on all your devices.' :
    choices.length > 1 ? 'Choose who to delete these items for.' :
      choices[0]?.scope === 'everyone' ? 'Everyone in this group will lose these items.' :
        'This removes these items from your devices. Other members keep their copies.';
  return impact + ' This can’t be undone.';
}
