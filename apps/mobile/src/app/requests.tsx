import { useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, ScrollView, Text } from 'react-native';

import { useChat } from '../../chatContext';
import { IncomingRequests } from '../../screens/contacts';
import { GroupInvitation } from '../../screens/Groups';
import { Screen, useScreen } from '../../screens/Screen';
import { useTheme } from '../../screens/theme';
import { BackButton, noScrollIndicators } from '../../screens/ui';

// Both Chats and notification taps review the same authenticated requests.
export default function Requests() {
  const { connection, checkingConnection, catchingUp, requests, groups } = useChat();
  const { requestVisit } = useLocalSearchParams<{ requestVisit?: string }>();
  const { base } = useTheme();
  const { vertical, bottom } = useScreen();
  const pending = !!(groups?.invitations.length || requests?.incoming.length);
  const loading = connection === 'connecting' || checkingConnection || catchingUp;
  const offline = connection === 'revoked' || connection === 'offline';
  return <Screen title="Requests" extendBottom navigation={!vertical && <BackButton label="Back" />}>
    <ScrollView key={requestVisit} {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ width: '100%', maxWidth: 560, alignSelf: 'center', paddingBottom: bottom + 24 }}>
      {offline ? <Text style={[base.copy, { padding: 20 }]}>Reconnect to check requests and invitations.</Text> :
        loading ? <ActivityIndicator accessibilityLabel="Checking requests" style={{ margin: 20 }} /> :
        !pending ? <Text style={[base.copy, { padding: 20 }]}>No pending requests or invitations.</Text> : <>
          {requests && <IncomingRequests requests={requests} />}
          {!!groups?.invitations.length && <>
            <Text accessibilityRole="header" style={[base.title, { marginHorizontal: 20, marginTop: 18, marginBottom: 4 }]}>
              Group invitations
            </Text>
            {groups.invitations.map(invite => <GroupInvitation key={invite.id} invite={invite} actions={groups} />)}
          </>}
        </>}
    </ScrollView>
  </Screen>;
}
