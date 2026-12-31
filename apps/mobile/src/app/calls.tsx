import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useLayoutEffect, useRef } from 'react';

import { useChat } from '../../chatContext';
import { HistoryList } from '../../screens/CallHistory';
import { Screen, useScreen } from '../../screens/Screen';
import { BackButton } from '../../screens/ui';

export default function Calls() {
  const { calls } = useChat();
  const router = useRouter();
  const { vertical } = useScreen();
  // Only mark history seen while this destination is actually visible.
  // Call actions refresh frequently as the underlying engine synchronizes.
  const current = useRef(calls);
  useLayoutEffect(() => { current.current = calls; }, [calls]);
  const available = !!calls;
  useFocusEffect(useCallback(() => {
    const actions = current.current;
    if (!available || !actions) return;
    actions.openHistory();
    return actions.closeHistory;
  }, [available]));
  return <Screen title="Calls" navigation={vertical ? undefined : <BackButton label="Back to main menu" />}>
    <HistoryList open={person => router.push({ pathname: '/conversation', params: { peer: person.id } })} />
  </Screen>;
}
