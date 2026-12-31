import { useRouter } from 'expo-router';
import { Keyboard } from 'react-native';

import { useChat } from '../../chatContext';
import { ContactLinkNotice, useContactShare } from '../../screens/contacts';
import { MenuPage } from '../../screens/MenuPage';
import { RecipientList, useRecipientList } from '../../screens/RecipientList';

export default function Contacts() {
  const router = useRouter();
  const { requests } = useChat();
  const list = useRecipientList();
  const { sharing, share, progress, notice, dismissNotice } = useContactShare(requests);
  return <MenuPage title="Contacts">
    <RecipientList {...list} directory share={share} sharing={sharing} add={requests?.add}
      open={person => {
        Keyboard.dismiss();
        router.push({ pathname: '/conversation', params: { peer: person.id, fromMenu: 'contacts' } });
      }} />
    {progress}
    {notice && <ContactLinkNotice dismiss={dismissNotice} />}
  </MenuPage>;
}
