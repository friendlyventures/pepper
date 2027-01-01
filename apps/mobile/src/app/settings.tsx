import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { connectLink } from '../../nodeLink';
import { showAlert } from '../../showAlert';

import { useChat } from '../../chatContext';
import { usePepperNews } from '../../usePepperNews';
import { themeShortNames, useAppearance } from '../../appearance';
import { settingsTitles } from '../../settingsSections';
import { nodeConnectionLabel, relayDetail } from '../../useConnectionTitle';
import { setDebugMode, useDebugMode } from '../../debugMode';
import { useBrowserPreference } from '../../browserPreference';
import { setNodeIndicator, useNodeIndicator } from '../../nodeIndicator';
import { hideSenderHint, hideSenderLabel } from '../../forwarding';
import { mediaQualitySettings } from '../../mediaQualitySettings';
import { voiceTranscriptSettings } from '../../voiceTranscriptSettings';
import { incomingDetails, notificationLabels, notificationMode } from '../../settingsDetails';
import { MobileSettingsGroup } from '../../screens/MobileSettingsGroup';
import { IncomingVoiceCalls } from '../../screens/IncomingVoiceCalls';
import { ConversationSample, NotificationPicker, PinLayoutPicker } from '../../screens/SettingsPreviews';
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
  const transcripts = voiceTranscriptSettings(chat);
  const saved = contacts.find(person => person.saved);
  const [action, setAction] = useState<'delete' | 'logout' | 'invite'>();
  const { bottom, vertical, paddingLeft, paddingRight } = useScreen();
  const { fontScale, width } = useWindowDimensions();
  const demo = connection === 'demo';
  const incoming = !demo && connection !== 'revoked' ? chat.incomingCalls : undefined;
  const { section, fromMenu } = useLocalSearchParams<{ section?: string; fromMenu?: string }>();
  const browser = useBrowserPreference();
  const privacy = !demo || !!setHideSenderByDefault;
  const page = section === 'appearance' || section === 'chats'
    || (section === 'notifications' && !demo && (notifications || incoming))
    || (section === 'account' && privacy) || (section === 'node' && !demo) ? section : undefined;
  const { active, mode: appearanceMode, endPreview } = useAppearance();
  useFocusEffect(useCallback(() => page === 'appearance' ? endPreview : undefined, [page, endPreview]));
  const route = nodeConnectionLabel(connection, chat.nodePath);
  const [adminExpanded, setAdminExpanded] = useState(false);
  const debug = useDebugMode();
  const showNodeRoute = useNodeIndicator();

  const mode = notificationMode(notifications);
  const issue = notifications?.issue;
  const unavailable = issue === 'node' || issue === 'build' || (Platform.OS === 'android' && connection !== 'online');
  // A stalled message registration must not hide the control for revoking calls.
  const canChange = !!incoming || !unavailable || !!notifications?.enabled;
  const messageBusy = !incoming && !!notifications?.busy;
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
  function destination(key: 'chats' | 'appearance' | 'account' | 'node', symbol: SFSymbol, value?: string) {
    return <Pressable accessibilityRole="button" testID={'settings-' + key} accessibilityLabel={settingsTitles[key]}
      accessibilityValue={value ? { text: value } : undefined} style={row}
      onPress={() => router.push({ pathname: '/settings', params: { section: key } })}>
      <SettingContent icon={icon(symbol)} title={settingsTitles[key]} value={value} color={color} />
      {chevron}
    </Pressable>;
  }

  const logout = <Pressable accessibilityRole="button" testID="logout"
    onPress={() => demo ? void endSession('forget') : setAction('logout')}
    style={({ pressed }) => [s.panel, settingRows.mobile, pressed && base.pressed]}>
    <SettingContent icon={icon('rectangle.portrait.and.arrow.right', color.text)} title={demo ? 'Exit demo' : 'Log out'} color={color} />
  </Pressable>;

  let content: ReactNode;
  if (page === 'chats') {
    content = <>
      {chat.setPinsAsRows && <MobileSettingsGroup title="Pinned chats"
        note={chat.canSyncPinLayout === false ? 'Saved on this device until your node is updated.' : undefined}>
        <PinLayoutPicker value={!!chat.pinsAsRows} onValueChange={chat.setPinsAsRows} />
      </MobileSettingsGroup>}
      <View style={s.panel}>
        <SettingSwitchRow testID="in-app-browser" icon={icon('link')} {...browser} />
      </View>
      {transcripts && <View style={s.panel}>
        <SettingSwitchRow testID="voice-transcript-sharing" icon={icon('mic')} {...transcripts} />
      </View>}
      {news.supported && <View style={s.panel}>
        <SettingSwitchRow testID="pepper-news-switch" title="Pepper News" detail="Show new features and release notes in Chats."
          icon={icon('megaphone.fill')} value={news.subscribed} onValueChange={news.setSubscribed} />
      </View>}
    </>;
  } else if (page === 'appearance') {
    content = <>
      <ConversationSample />
      <AppearancePicker timestampIcon={icon('clock')} />
    </>;
  } else if (page === 'notifications') {
    content = <>
      {notifications && <MobileSettingsGroup title="Message notifications" note={notice}>
        <View style={s.panel}>
          {incoming?.wanted && !notifications.enabled &&
            <Text style={[base.note, { padding: 14 }]}>{incomingDetails}</Text>}
          <NotificationPicker control={!incoming?.wanted || notifications.enabled ? notifications : {
            ...notifications, change: mode => notifications.change(mode, true),
          }} unavailable={unavailable} />
        </View>
      </MobileSettingsGroup>}
      {incoming && <IncomingVoiceCalls key={account.id} control={incoming} />}
    </>;
  } else if (page === 'account') {
    content = <>
      {setHideSenderByDefault && <MobileSettingsGroup title="Forwarding">
        <View style={s.panel}>
          <SettingSwitchRow testID="hide-sender-by-default" title={hideSenderLabel}
            detail={hideSenderHint(canSyncForwarding)} icon={icon('arrowshape.turn.up.right.fill')}
            value={!!hideSenderByDefault} onValueChange={setHideSenderByDefault} />
        </View>
      </MobileSettingsGroup>}
      {!demo && <>
        <View style={s.panel}>
          <Pressable accessibilityRole="button" onPress={recovery} style={row}>
            <SettingContent icon={icon('person.badge.key.fill')} title="Account recovery" color={color} />
            {chevron}
          </Pressable>
        </View>
        {logout}
        <Pressable accessibilityRole="button" testID="delete-account" onPress={() => setAction('delete')}
          style={({ pressed }) => [s.panel, settingRows.mobile, pressed && base.pressed]}>
          <SettingContent icon={icon('trash', color.error)} title="Delete account" color={{ ...color, text: color.error }} />
        </Pressable>
      </>}
    </>;
  } else if (page === 'node') {
    // The compact connection badge is single-line. Let long status text wrap
    // below the route label in narrow windows and at accessibility sizes.
    const wrapRoute = Math.min(width - paddingLeft - paddingRight, 560) < 280 * fontScale;
    const privacyNote = 'Each account has its own ID and chat history. Node operators can read messages stored on their node.';
    content = <>
      <MobileSettingsGroup title="Connection" note={relayed ? relayDetail : undefined}>
        <View style={s.panel}>
          <View style={settingRows.mobile}>
            <SettingContent icon={icon('antenna.radiowaves.left.and.right')} title="Route"
              value={wrapRoute ? route : undefined} color={color} />
            {!wrapRoute && <Connection state={connection} path={chat.nodePath} />}
          </View>
          {!!(nodeUpdates || chat.nodeVersion) && divider}
          {nodeUpdates ? <Pressable accessibilityRole="button" testID="node-updates" onPress={nodeUpdates.show} style={row}>
            <SettingContent icon={icon('arrow.down.circle.fill')} title="Node updates" value={chat.nodeVersion || nodeUpdates.current}
              detail={nodeUpdates.summary} color={color} />
            {chevron}
          </Pressable> : !!chat.nodeVersion && <View style={settingRows.mobile} testID="node-version">
            <SettingContent icon={icon('server.rack')} title="Node version" value={chat.nodeVersion} color={color} />
          </View>}
        </View>
      </MobileSettingsGroup>
      {chat.webAdmin || people ? <MobileSettingsGroup title="Access" note={privacyNote}>
        <View style={s.panel}>
          {chat.webAdmin && <>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: adminExpanded }}
              onPress={() => setAdminExpanded(open => !open)} style={row}>
              <SettingContent icon={icon('server.rack')} title={chat.webAdmin.title} value={chat.webAdmin.value} color={color} />
              <View style={{ transform: [{ rotate: adminExpanded ? '90deg' : '0deg' }] }}>{chevron}</View>
            </Pressable>
            {adminExpanded && <Text style={s.footer}>{chat.webAdmin.detail}</Text>}
          </>}
          {people && <>
            {chat.webAdmin && divider}
            <Pressable accessibilityRole="button" testID="invite-someone" onPress={() => setAction('invite')} style={row}>
              <SettingContent icon={icon('person.badge.plus')} title={accountInviteTitle} detail={accountInviteHint} color={color} />
              {chevron}
            </Pressable>
          </>}
        </View>
      </MobileSettingsGroup> : <Text style={s.footer}>{privacyNote}</Text>}
      <MobileSettingsGroup title="Diagnostics">
        <View style={s.panel}>
          <SettingSwitchRow title="Show node route" detail="Green for direct, amber for relay, gray when unknown or offline."
            icon={icon('antenna.radiowaves.left.and.right')} value={showNodeRoute} onValueChange={setNodeIndicator} />
          {divider}
          <SettingSwitchRow title="Debug mode" detail="Show route and latency during uploads and downloads."
            icon={icon('waveform.path.ecg')} value={debug} onValueChange={setDebugMode} />
        </View>
      </MobileSettingsGroup>
    </>;
  } else {
    content = <>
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
            onPress={() => router.push({ pathname: '/conversation', params: { peer: saved.id, fromMenu: 'settings' } })} style={row}>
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
      <View style={s.panel}>
        {destination('chats', 'bubble.left.and.bubble.right')}
        {divider}
        {destination('appearance', 'paintpalette', appearanceMode === 'system' ? 'System' : themeShortNames[active])}
        {!demo && (notifications || incoming) && <>
          {divider}
          <Pressable accessibilityRole="button" accessibilityLabel={settingsTitles.notifications}
            accessibilityValue={{ text: notice ? summary + '. ' + notice : summary }}
            accessibilityState={{ busy: messageBusy, disabled: !canChange || messageBusy }}
            disabled={!canChange || messageBusy}
            onPress={() => router.push({ pathname: '/settings', params: { section: 'notifications' } })}
            style={({ pressed }) => [settingRows.mobile, (pressed || messageBusy) && base.pressed]}>
            <SettingContent icon={icon('bell')} title={settingsTitles.notifications} value={summary} detail={notice} color={color} />
            {canChange && chevron}
          </Pressable>
        </>}
        {!!(media || chat.setConserveMobileData) && <>
          {divider}
          <Pressable accessibilityRole="button" testID="open-media-quality" accessibilityLabel={settingsTitles.media}
            accessibilityValue={media && { text: media.summary }} onPress={() => router.navigate('/media-quality')} style={row}>
            <SettingContent icon={icon('photo.on.rectangle')} title={settingsTitles.media} value={media?.summary} color={color} />
            {chevron}
          </Pressable>
        </>}
      </View>
      {privacy && <View style={s.panel}>
        {destination('account', 'person.badge.key.fill')}
        {!demo && <>{divider}{destination('node', 'server.rack', route)}</>}
      </View>}
      {demo && <>
        <View style={s.demo}>
          <Text style={base.title}>Chat with Echo</Text>
          <Text style={base.copy}>Echo repeats your messages on this device. Exit the demo to clear the chat and return to pairing.</Text>
        </View>
        {logout}
      </>}
      {nativeApplicationVersion && nativeBuildVersion && (
        <Text style={s.version}>Pepper {nativeApplicationVersion} (build {nativeBuildVersion})</Text>
      )}
    </>;
  }

  return (
    <Screen title={page ? settingsTitles[page] : 'Settings'} extendBottom
      navigation={!vertical && <BackButton label={page ? 'Back to settings' : fromMenu ? 'Back to main menu' : undefined} />}>
      <ScrollView {...noScrollIndicators} testID="settings-scroll" contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
        {content}
      </ScrollView>
      {action === 'invite'
        ? people && <NodeInvitationSheet people={people} close={() => setAction(undefined)} />
        : action && <SessionSheet action={action} close={() => setAction(undefined)} />}
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 8, gap: 18 },
  panel: { borderRadius: 16, backgroundColor: color.surface },
  profile: { paddingVertical: 12, gap: 12 },
  name: { ...base.title, fontSize: 19 },
  footer: { ...base.note, paddingHorizontal: 10 },
  version: { ...base.note, color: color.muted, textAlign: 'center' },
  demo: { borderRadius: 16, backgroundColor: color.surface, padding: 14, gap: 4 },
}));
