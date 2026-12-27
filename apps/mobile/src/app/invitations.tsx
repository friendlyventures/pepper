import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Clipboard, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';

import { useChat } from '../../chatContext';
import { contactMessage } from '../../invitationLink';
import type { ContactInvitation } from '../../model';
import { SettingSwitchRow } from '../../screens/AppearancePicker';
import { contactFailure, useContactShare } from '../../screens/contacts';
import { Screen, useScreen } from '../../screens/Screen';
import { settingRows } from '../../screens/SettingRow';
import { SymbolView } from '../../screens/symbols';
import { themedStyles } from '../../screens/theme';
import { BackButton, noScrollIndicators } from '../../screens/ui';
import { showAlert } from '../../showAlert';
import { useContactInvitations } from '../../useContactInvitations';

function InvitationCode({ pin, visible }: { pin: string; visible: boolean }) {
  const { base, s } = useStyles();
  const [copied, setCopied] = useState(false);
  return <View style={s.codePanel}>
    <Text style={base.title}>Invitation code</Text>
    <Text style={s.code} testID="issued-invitation-code">{visible ? pin : '••••••'}</Text>
    <Text style={s.center}>Tell your friend the code separately. You won’t see it again after you tap Done.</Text>
    <Pressable accessibilityRole="button" disabled={!visible} style={s.action}
      onPress={() => { Clipboard.setString(pin); setCopied(true); }}>
      <Text style={s.link}>{copied ? 'Copied' : 'Copy code'}</Text>
    </Pressable>
  </View>;
}

export default function Invitations() {
  const { requests, connection, setBusy } = useChat();
  const { base, color, s } = useStyles();
  const { bottom, vertical } = useScreen();
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [requireCode, setRequireCode] = useState(false);
  const [grant, setGrant] = useState<{ url: string; pin: string; id: string; before: ContactInvitation[] }>();
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => { setFocused(false); generation.current++; };
  }, []));
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => sub.remove();
  }, []);
  const online = connection === 'online';
  const active = focused && foreground;
  const { invitations, loading, error, refresh, revoke, revoking } = useContactInvitations(requests, active && online);
  const { sharing, share, progress } = useContactShare(requests, refresh);
  const lastList = useRef(invitations);
  useLayoutEffect(() => { lastList.current = invitations; }, [invitations]);
  // The list visible when we issue a code predates that invitation. Wait
  // for a fresh snapshot before clearing a revoked, expired or used code.
  if (grant && !loading && !error && grant.before !== invitations &&
      !invitations.some(row => row.id === grant.id && !row.claimedBy)) setGrant(undefined);
  const busy = working || sharing || !!revoking;
  const protectWork = working || !!grant || !!revoking;
  // An automatic update must not discard the only copy of a new code.
  useEffect(() => {
    if (!protectWork) return;
    setBusy(true);
    return () => setBusy(false);
  }, [protectWork, setBusy]);

  async function protectedLink() {
    if (!requests?.inviteProtected || pending.current || busy) return;
    pending.current = true;
    const attempt = generation.current;
    let link = grant?.url;
    setWorking(true);
    try {
      if (!link) {
        const next = await requests.inviteProtected();
        if (generation.current !== attempt) return;
        setGrant({ ...next, before: lastList.current });
        link = next.url;
        refresh();
      }
      // Only the link goes to the system share sheet. The code remains
      // on this page until Done, including after cancelling a share.
      if (AppState.currentState === 'active') await Share.share({ message: contactMessage(link) });
    } catch (reason) {
      if (generation.current !== attempt) return;
      if (link) showAlert('Couldn’t share the link', 'Try sharing it again.');
      else showAlert('Couldn’t create invitation', contactFailure(reason, true));
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }

  function confirmRevoke(invitation: ContactInvitation) {
    const detail = 'This link will stop working and any pending request will be declined.';
    showAlert('Revoke invitation?', detail, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Revoke', style: 'destructive', onPress: async () => {
        try {
          await revoke(invitation.id);
          setGrant(current => current?.id === invitation.id ? undefined : current);
        } catch {
          showAlert('Couldn’t revoke invitation', 'Check your connection and refresh the list.');
        }
      } },
    ]);
  }

  const disabled = busy || !online || !requests || (requireCode && !requests.inviteProtected);
  return <Screen title="Invitations" extendBottom navigation={!vertical && <BackButton />}>
    {progress}
    <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
      contentContainerStyle={[s.content, { paddingBottom: bottom + 24 }]}>
      <View style={s.section}>
        <Text accessibilityRole="header" style={s.heading}>Contact link</Text>
        <View style={s.panel}>
          {grant ? <InvitationCode pin={grant.pin} visible={active && !working} /> :
            <SettingSwitchRow title="Require a code" value={requireCode} onValueChange={setRequireCode}
            disabled={busy || !requests?.inviteProtected} testID="require-contact-code"
            detail="Share a six-digit code separately from the link."
            icon={<SymbolView name="person.badge.key.fill" size={20} tintColor={color.primary} />} />}
          <View style={s.buttons}>
            <Pressable accessibilityRole="button" disabled={disabled} testID="create-contact-link"
              style={({ pressed }) => [s.primary, (pressed || disabled) && base.pressed]}
              onPress={requireCode ? protectedLink : share}>
              {sharing || working ? <ActivityIndicator color={color.onPrimary} /> :
                <Text style={s.primaryText}>{grant ? 'Share link again' : requireCode ? 'Share with a code' : 'Share contact link'}</Text>}
            </Pressable>
            {grant && <Pressable accessibilityRole="button" disabled={busy} style={s.action} onPress={() => setGrant(undefined)}>
              <Text style={s.link}>Done</Text>
            </Pressable>}
          </View>
        </View>
        <Text style={s.hint}>Each link works once within 24 hours. You still approve the request in Chats.</Text>
      </View>
      <View style={s.section}>
        <Text accessibilityRole="header" style={s.heading}>Active invitations</Text>
        {!online ? <Text style={s.hint}>Reconnect to your node to manage invitations.</Text> :
          error ? <View style={s.panel}>
            <Text accessibilityRole="alert" style={s.error}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={refresh} disabled={loading} style={s.action}>
              <Text style={s.link}>Try again</Text>
            </Pressable>
          </View> :
          !invitations.length ? loading ? <ActivityIndicator color={color.primary} /> :
            <Text style={s.hint}>No active links.</Text> :
          <View style={s.panel}>
            {invitations.map((invite, index) => <View key={invite.id}>
              {index > 0 && <View style={[settingRows.divider, { backgroundColor: color.line }]} />}
              <View style={settingRows.mobile}>
                <View style={settingRows.icon}>
                  <SymbolView name={invite.protected ? 'person.badge.key.fill' : 'link'} tintColor={color.primary} size={20} />
                </View>
                <View style={settingRows.label}>
                  <Text style={base.title} numberOfLines={2}>{invite.claimedBy ? 'Request from \u2068' + invite.claimedBy + '\u2069' :
                    invite.protected ? 'Link with code' : 'Contact link'}</Text>
                  <Text style={base.note}>Expires {new Date(invite.expiresAt).toLocaleString(undefined, {
                    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
                  })}</Text>
                </View>
                <Pressable accessibilityRole="button" disabled={busy}
                  accessibilityLabel={'Revoke invitation ' + (index + 1)} onPress={() => confirmRevoke(invite)}
                  style={({ pressed }) => [s.action, (pressed || busy) && base.pressed]}>
                  {revoking === invite.id ? <ActivityIndicator color={color.error} /> : <Text style={s.danger}>Revoke</Text>}
                </Pressable>
              </View>
            </View>)}
          </View>}
      </View>
    </ScrollView>
  </Screen>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 10, gap: 24 },
  panel: { borderRadius: 16, backgroundColor: color.surface },
  section: { gap: 7 },
  heading: { ...base.title, fontSize: 15, paddingLeft: 10 },
  hint: { ...base.note, paddingHorizontal: 10 },
  codePanel: { alignItems: 'center', gap: 8, padding: 16 },
  center: { ...base.copy, textAlign: 'center', maxWidth: 320 },
  code: { ...base.heading, fontVariant: ['tabular-nums'], letterSpacing: 4 },
  buttons: { paddingHorizontal: 14, paddingBottom: 14, paddingTop: 6 },
  primary: { ...base.center, minHeight: 48, backgroundColor: color.primary, borderRadius: 14, padding: 10 },
  primaryText: { ...base.title, color: color.onPrimary, textAlign: 'center' },
  action: { ...base.center, minHeight: 48 },
  link: { ...base.title, color: color.primary },
  danger: { color: color.error, fontSize: 15, fontWeight: '500' },
  error: { ...base.copy, color: color.error, padding: 14 },
}));
