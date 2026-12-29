import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { connectLink } from '../../nodeLink';
import { showAlert } from '../../showAlert';

import { useChat } from '../../chatContext';
import { usePepperNews } from '../../usePepperNews';
import { relayDetail } from '../../useConnectionTitle';
import { setDebugMode, useDebugMode } from '../../debugMode';
import { setNodeIndicator, useNodeIndicator } from '../../nodeIndicator';
import { hideSenderHint, hideSenderLabel } from '../../forwarding';
import { mediaQualitySettings } from '../../mediaQualitySettings';
import { chooseNotifications, notificationLabels, notificationMode } from '../../notificationChoice';
import { AppearancePicker, SettingSwitchRow } from '../../screens/AppearancePicker';
import { accountInviteHint, accountInviteTitle } from '../../invitationLink';
import { NodeInvitationSheet } from '../../screens/AddPerson';
import { Screen, useScreen } from '../../screens/Screen';
import { SessionSheet } from '../../screens/SessionSheet';
import { SettingContent, settingRows } from '../../screens/SettingRow';
import { SymbolView, type SFSymbol } from '../../screens/symbols';
import { themedStyles } from '../../screens/theme';
import { Avatar, BackButton, Connection, noScrollIndicators } from '../../screens/ui';

const notificationIssues = {
  node: 'Notifications are unavailable on this node. Ask its operator to update to the latest version (0.18.0 or later).',
  build: 'This build lacks push support. Install the Google Play beta.',
  blocked: Platform.OS === 'android' ? 'Allow notifications and the Messages channel in Android settings.'
    : 'Allow Pepper notifications in Settings on this device.',
  repair: 'Couldn’t reconnect notifications. We’ll retry when you return to the app.',
};

export default function Settings() {
  const { base, color, s } = useStyles();
  const router = useRouter();
  const chat = useChat();
  const news = usePepperNews();
  const { nodeUpdates, nodeId, account, contacts, connection, relayed, endSession, linkDesktop, notifications, people,
    hideSenderByDefault, setHideSenderByDefault, canSyncForwarding } = chat;
  const media = mediaQualitySettings(chat);
  const saved = contacts.find(person => person.saved);
  const [action, setAction] = useState<'delete' | 'logout' | 'invite'>();
  const { bottom, vertical } = useScreen();
  const demo = connection === 'demo';
  const [advanced, setAdvanced] = useState(false);
  const [adminExpanded, setAdminExpanded] = useState(false);
  const debug = useDebugMode();
  const showNodeRoute = useNodeIndicator();

  const mode = notificationMode(notifications);
  const issue = notifications?.issue;
  const unavailable = issue === 'node' || issue === 'build' || (Platform.OS === 'android' && connection !== 'online');
  const canChange = !unavailable || !!notifications?.enabled;
  const notice = issue ? notificationIssues[issue] : unavailable ? 'Reconnect to your node to change notifications.'
    : notifications && !notifications.supported ? 'Previews are currently unavailable.' : undefined;
  const summary = notifications?.busy ? 'Updating…' : notificationLabels[mode];
  function recovery() {
    if (!nodeId) {
      showAlert('Account recovery', 'Scan your node’s QR code on a new device. Sign in with your passkey to restore your chats.');
      return;
    }
    showAlert('Sign in on another device',
      'Open this link on your other device and use your passkey. The link only contains your public node ID.\n\n' + nodeId, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Send sign-in link', onPress: () => {
          void Share.share({ message: connectLink(nodeId) }).catch(() => showAlert('Couldn’t share the link', 'Try again.'));
        } },
      ]);
  }

  const icon = (name: SFSymbol, tint = color.primary) => <SymbolView name={name} size={20} tintColor={tint} />;
  const chevron = <SymbolView name="chevron.right" size={15} tintColor={color.muted} />;
  const divider = <View style={[settingRows.divider, { backgroundColor: color.line }]} />;
  const row = ({ pressed }: { pressed: boolean }) => [settingRows.mobile, pressed && base.pressed];
  return (
    <Screen title="Settings" extendBottom navigation={!vertical && <BackButton />}>
      <ScrollView {...noScrollIndicators} testID="settings-scroll" contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
        <View style={s.panel}>
          <Pressable accessibilityRole="button" accessibilityLabel="My Profile" accessibilityValue={{ text: account.name }}
            onPress={() => router.navigate('/profile')} testID="open-profile"
            style={({ pressed }) => [settingRows.mobile, s.profile, pressed && base.pressed]}>
            <Avatar person={account} size={52} />
            <View style={settingRows.label}>
              <Text style={s.name} numberOfLines={2}>{account.name}</Text>
              <Text style={base.copy}>My Profile</Text>
            </View>
            {chevron}
          </Pressable>
          {saved && <>
            {divider}
            <Pressable accessibilityRole="button" testID="open-saved-messages"
              onPress={() => router.replace({ pathname: '/conversation', params: { peer: saved.id } })} style={row}>
              <SettingContent icon={icon('bookmark.fill')} title={saved.name} color={color} />
              {chevron}
            </Pressable>
          </>}
          {!demo && chat.requests && <>
            {divider}
            <Pressable accessibilityRole="button" testID="open-invitations"
              onPress={() => router.navigate('/invitations')} style={row}>
              <SettingContent icon={icon('person.badge.plus')} title="Invitations" color={color} />
              {chevron}
            </Pressable>
          </>}
          {!demo && linkDesktop && <>
            {divider}
            <Pressable accessibilityRole="button" testID="link-desktop" onPress={linkDesktop} style={row}>
              <SettingContent icon={icon('qrcode.viewfinder')} title="Link desktop" color={color} />
              {chevron}
            </Pressable>
          </>}
        </View>
        <View style={s.section}>
          <Text accessibilityRole="header" style={s.heading}>Chats</Text>
          <View style={s.panel}>
            <AppearancePicker open={() => router.navigate('/themes')} themeIcon={icon('paintpalette')} timestampIcon={icon('clock')} />
            {chat.setPinsAsRows && <>
              {divider}
              <SettingSwitchRow testID="pins-as-rows" title="Show pins as chat rows" icon={icon('pin.fill')}
                detail={chat.canSyncPinLayout === false ? 'Saved on this device until your node is updated.' : undefined}
                value={!!chat.pinsAsRows} onValueChange={chat.setPinsAsRows} />
            </>}
            {media && <>
              {divider}
              <Pressable accessibilityRole="button" testID="open-media-quality" accessibilityLabel="Media quality"
                accessibilityValue={{ text: media.summary }} onPress={() => router.navigate('/media-quality')} style={row}>
                <SettingContent icon={icon('photo.on.rectangle')} title="Media quality" value={media.summary} color={color} />
                {chevron}
              </Pressable>
            </>}
            {chat.setConserveMobileData && <>
              {divider}
              <SettingSwitchRow testID="conserve-mobile-data" title="Conserve mobile data"
                detail="Skip preloading nearby photos and videos on cellular and metered networks."
                icon={icon('antenna.radiowaves.left.and.right')} value={!!chat.conserveMobileData}
                onValueChange={chat.setConserveMobileData} />
            </>}
            {setHideSenderByDefault && <>
              {divider}
              <SettingSwitchRow testID="hide-sender-by-default" title={hideSenderLabel} detail={hideSenderHint(canSyncForwarding)}
                icon={icon('arrowshape.turn.up.right.fill')} value={!!hideSenderByDefault} onValueChange={setHideSenderByDefault} />
            </>}
            {news.supported && <>
              {divider}
              <SettingSwitchRow testID="pepper-news-switch" title="Pepper News" detail="Show new features and release notes in Chats."
                icon={icon('megaphone.fill')} value={news.subscribed} onValueChange={news.setSubscribed} />
            </>}
          </View>
        </View>
        {demo ? <View style={s.demo}>
          <Text style={base.title}>Chat with Echo</Text>
          <Text style={base.copy}>Echo repeats your messages on this device. Exit the demo to clear the chat and return to pairing.</Text>
        </View> : <>
          {notifications && <View style={s.section}>
            <Pressable accessibilityRole="button" accessibilityLabel="Notifications"
              accessibilityValue={{ text: notice ? summary + '. ' + notice : summary }}
              accessibilityState={{ busy: notifications.busy, disabled: !canChange || notifications.busy }}
              disabled={!canChange || notifications.busy} onPress={() => chooseNotifications(notifications, unavailable, notice)}
              style={({ pressed }) => [s.panel, settingRows.mobile, (pressed || notifications.busy) && base.pressed]}>
              <SettingContent icon={icon('bell')} title="Notifications" value={summary} color={color} />
              {canChange && chevron}
            </Pressable>
            {!!notice && <Text style={s.footer}>{notice}</Text>}
          </View>}
          <View style={s.section}>
            <View style={s.header}>
              <Text accessibilityRole="header" style={s.heading}>Account &amp; node</Text>
              <Connection state={connection} path={chat.nodePath} />
            </View>
            {relayed && <Text style={s.footer}>{relayDetail}</Text>}
            <View style={s.panel}>
              <Pressable accessibilityRole="button" onPress={recovery} style={row}>
                <SettingContent icon={icon('person.badge.key.fill')} title="Account recovery" color={color} />
                {chevron}
              </Pressable>
              {chat.webAdmin && <>
                {divider}
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: adminExpanded }}
                  onPress={() => setAdminExpanded(open => !open)} style={row}>
                  <SettingContent icon={icon('server.rack')} title={chat.webAdmin.title}
                    value={chat.webAdmin.value} color={color} />
                  <View style={{ transform: [{ rotate: adminExpanded ? '90deg' : '0deg' }] }}>{chevron}</View>
                </Pressable>
                {adminExpanded && <Text style={s.footer}>{chat.webAdmin.detail}</Text>}
              </>}
              {nodeUpdates ? <>
                {divider}
                <Pressable accessibilityRole="button" testID="node-updates" onPress={nodeUpdates.show} style={row}>
                  <SettingContent icon={icon('arrow.down.circle.fill')} title="Node updates" value={chat.nodeVersion || nodeUpdates.current}
                    detail={nodeUpdates.summary} color={color} />
                  {chevron}
                </Pressable>
              </> : !!chat.nodeVersion && <>
                {divider}
                <View style={settingRows.mobile} testID="node-version">
                  <SettingContent icon={icon('server.rack')} title="Node version" value={chat.nodeVersion} color={color} />
                </View>
              </>}
              {people && <>
                {divider}
                <Pressable accessibilityRole="button" testID="invite-someone" onPress={() => setAction('invite')} style={row}>
                  <SettingContent icon={icon('server.rack')} title={accountInviteTitle} detail={accountInviteHint} color={color} />
                  {chevron}
                </Pressable>
              </>}
            </View>
            <Text style={s.footer}>Each account has its own ID and chat history. Node operators can read messages stored on their node.</Text>
          </View>
          <View style={s.panel}>
            <Pressable accessibilityRole="button" testID="settings-advanced" accessibilityState={{ expanded: advanced }}
              onPress={() => setAdvanced(value => !value)} style={row}>
              <SettingContent icon={icon('gearshape')} title="Advanced" color={color} />
              <SymbolView name={advanced ? 'chevron.up' : 'chevron.down'} size={15} tintColor={color.muted} />
            </Pressable>
            {advanced && <>
              {divider}
              <SettingSwitchRow title="Show node route" detail="Green for direct, amber for relay, gray when unknown or offline."
                icon={icon('antenna.radiowaves.left.and.right')} value={showNodeRoute} onValueChange={setNodeIndicator} />
              {divider}
              <SettingSwitchRow title="Debug mode" detail="Show route and latency during uploads and downloads."
                icon={icon('waveform.path.ecg')} value={debug} onValueChange={setDebugMode} />
              {divider}
              <Pressable accessibilityRole="button" testID="delete-account" onPress={() => setAction('delete')} style={row}>
                <SettingContent icon={icon('trash', color.error)} title="Delete account" color={{ ...color, text: color.error }} />
              </Pressable>
            </>}
          </View>
        </>}
        <Pressable accessibilityRole="button" testID="logout"
          onPress={() => demo ? void endSession('forget') : setAction('logout')}
          style={({ pressed }) => [s.panel, settingRows.mobile, pressed && base.pressed]}>
          <SettingContent icon={icon('rectangle.portrait.and.arrow.right', color.text)} title={demo ? 'Exit demo' : 'Log out'} color={color} />
        </Pressable>
        {nativeApplicationVersion && nativeBuildVersion && (
          <Text style={s.version}>Pepper {nativeApplicationVersion} (build {nativeBuildVersion})</Text>
        )}
      </ScrollView>
      {action === 'invite'
        ? people && <NodeInvitationSheet people={people} close={() => setAction(undefined)} />
        : action && <SessionSheet action={action} close={() => setAction(undefined)} />}
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 8, gap: 18 },
  section: { gap: 7 },
  panel: { borderRadius: 16, backgroundColor: color.surface },
  profile: { paddingVertical: 12, gap: 12 },
  name: { ...base.title, fontSize: 19 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 5, paddingRight: 10 },
  heading: { ...base.title, fontSize: 15, paddingLeft: 10 },
  footer: { ...base.note, paddingHorizontal: 10 },
  version: { ...base.note, color: color.muted, textAlign: 'center' },
  demo: { borderRadius: 16, backgroundColor: color.surface, padding: 14, gap: 4 },
}));
