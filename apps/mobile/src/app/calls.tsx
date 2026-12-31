import { useRouter } from 'expo-router';

import { HistoryList } from '../../screens/CallHistory';
import { Screen, useScreen } from '../../screens/Screen';
import { BackButton } from '../../screens/ui';

export default function Calls() {
  const router = useRouter();
  const { vertical } = useScreen();
  return <Screen title="Calls" navigation={vertical ? undefined : <BackButton label="Back to main menu" />}>
    <HistoryList open={person => router.push({ pathname: '/conversation', params: { peer: person.id } })} />
  </Screen>;
}
