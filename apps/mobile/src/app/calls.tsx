import { useRouter } from 'expo-router';

import { HistoryList } from '../../screens/CallHistory';
import { MenuPage } from '../../screens/MenuPage';

export default function Calls() {
  const router = useRouter();
  return <MenuPage title="Calls">
    <HistoryList open={person => router.push({ pathname: '/conversation', params: { peer: person.id, fromMenu: 'calls' } })} />
  </MenuPage>;
}
