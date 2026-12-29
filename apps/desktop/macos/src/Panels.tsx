import { useRequestReplies } from '../../shared/useRequestReplies';
import { pendingRequests, requestNotice } from '../../shared/incoming';
import { newChatContacts } from '../../shared/botContacts';
import { useProfileBio } from '../../shared/useProfileBio';
import { joinAudience, profileAudience } from '../../../mobile/profileBio';
import { contactInput, contactShareHint } from '../../shared/invitations';
import React, { useState } from 'react';
import { Clipboard, ScrollView, StyleSheet, Text, View } from 'react-native';

import { settingsTitles, type SettingsSection } from '../../../mobile/settingsSections';
import { notificationLabels, notificationOptions, useDesktopSettings, type SettingsProps } from '../../shared/settings';
import { useChat } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import { setDebugMode } from '../../../mobile/debugMode';
import { newsDetail, newsTitle } from '../../shared/news';
import { hideSenderHint, hideSenderLabel } from '../../../mobile/forwarding';
import { GroupAttachmentError, type NotificationControl, type Person } from '../../../mobile/model';
import { AccountInvitation, ContactLinkActions, ContactReview } from '../../shared/InvitationActions';
import { ContactInvitations } from '../../shared/ContactInvitations';
import { shareText } from './shareSelection';
import { validDisplayName } from '../../../mobile/pairing';
import { SettingContent, settingRows } from '../../../mobile/screens/SettingRow';
import { AppearancePicker, SettingSwitchRow } from '../../../mobile/screens/AppearancePicker';
import { MediaQualityPicker } from '../../../mobile/screens/MediaQualityPicker';
import { usePhotoDraft } from '../../shared/native/ProfilePhoto';
import { ProfileAvatar, pickProfilePhoto } from './ProfileAvatar';
import { Avatar, Button, Field, focusMacControl, Glyph, MacPressable, Note, OverlayScroller, s, useColors } from './ui';

function Identity({ person }: { person: Person }) {
  const c = useColors();
  return <View style={{ gap: 6 }}>
    <View style={s.row}>
      <Avatar person={person} />
      <Text numberOfLines={1} style={[s.name, s.fill, { color: c.text }]}>{person.name}</Text>
    </View>
    <Text selectable style={[s.tiny, { fontFamily: 'Menlo', color: c.muted }]}>{person.id}</Text>
  </View>;
}

export function useAction() {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  async function perform(fn: () => Promise<string>, failure = 'Couldn’t complete the request. Check your connection and try again.') {
    if (working) return;
    setWorking(true);
    setError('');
    setStatus('');
    try { setStatus(await fn()); }
    catch (cause) {
      setError(cause instanceof GroupAttachmentError ? cause.message : failure);
    }
    finally { setWorking(false); }
  }
  return { working, perform, feedback: error ? <Note error>{error}</Note> : status ? <Note>{status}</Note> : null };
}

function Section({ children }: { children: React.ReactNode }) {
  const c = useColors();
  return <View style={{ gap: 9, borderRadius: 14, backgroundColor: c.panel, padding: 14,
    borderColor: c.line, borderWidth: StyleSheet.hairlineWidth }}>{children}</View>;
}

function ProfileName({ editing, disabled, setEditing, ref }: {
  editing: boolean; disabled: boolean; setEditing: (editing: boolean) => void;
  ref?: React.Ref<ProfileHandle>;
}) {
  const c = useColors();
  const { account, updateName } = useChat();
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = React.useRef(false);
  const [headingHeight, setHeadingHeight] = useState(32);
  const [error, setError] = useState('');
  const original = account.name.trim();
  const name = draft.trim();
  const valid = validDisplayName(name);
  const canSave = !saving && valid && name !== original && !!updateName;

  function cancel() {
    if (!pending.current) setEditing(false);
  }
  React.useImperativeHandle(ref, () => ({
    cancelEdit() {
      if (editing) cancel();
      return editing;
    },
  }));

  async function save(input: string) {
    const value = input.trim();
    if (pending.current || !updateName || !validDisplayName(value) || value === original) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await updateName(value);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Couldn’t save your name. Please try again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  // Keep at least the original heading height through the whole edit, even
  // when replacing a wrapped name. Let longer drafts grow the field.
  const heading = <Text accessibilityRole="header" style={[s.title,
    { textAlign: 'center', color: c.text, flexShrink: 1 }]}>{editing && valid ? draft : account.name}</Text>;
  if (!updateName && !editing) return heading;
  return <View style={{ alignSelf: 'stretch', gap: 6 }}>
    <View style={s.center}>
      <MacPressable accessible={!editing} accessibilityRole="button" accessibilityLabel={'Edit display name, ' + account.name}
        accessibilityHint={profileAudience} focusable={!disabled && !editing}
        aria-hidden={editing} disabled={disabled || editing} highlight={c.surface}
        onPress={() => { setDraft(account.name); setError(''); setEditing(true); }}
        style={{ maxWidth: '100%', opacity: editing ? 0 : 1, borderRadius: 8, cursor: disabled ? 'auto' : 'pointer' }}>
        <View pointerEvents="none" onLayout={editing ? undefined : e => setHeadingHeight(e.nativeEvent.layout.height)}
          style={[s.row, { paddingHorizontal: 40, paddingVertical: 4, minHeight: editing ? headingHeight : 32 }]}>
          {heading}
          {!editing && <View style={{ position: 'absolute', right: 10 }}><Glyph name="pencil" color={c.primary} size={16} /></View>}
        </View>
      </MacPressable>
      {editing && <View style={[StyleSheet.absoluteFill, s.row, { gap: 6 }]}>
        <Button label="Cancel name change" disabled={saving} onPress={cancel} style={{ width: 30, paddingHorizontal: 0 }}>
          <Glyph name="xmark" size={14} color={c.muted} />
        </Button>
        {/* Return can arrive before React has rendered the final keystrokes. */}
        <Field autoFocus accessibilityLabel="Display name" editable={!saving}
          accessibilityHint="Enter a display name. Press Return to save or Escape to cancel."
          style={[s.fill, s.title, { textAlign: 'center', height: '100%', paddingHorizontal: 0, paddingTop: 2, paddingBottom: 2 }]}
          value={draft} onChangeText={value => { setDraft(value); setError(''); }}
          submitBehavior="submit" onSubmitEditing={({ nativeEvent }) => save(nativeEvent.text)} />
        <Button label={saving ? 'Saving…' : 'Save display name'} disabled={!canSave} onPress={() => save(draft)}
          style={{ width: 30, paddingHorizontal: 0 }}>
          <Glyph name="checkmark" color={c.primary} size={16} />
        </Button>
      </View>}
    </View>
    {editing && (error || (name !== '' && !valid)) &&
      <Note error>{error || 'Choose a shorter name without special formatting.'}</Note>}
  </View>;
}

export type ProfileHandle = { cancelEdit: () => boolean };

// Stage the actual crop (or the fallback after removal) before publishing.
export function usePhotoEditor(person: Person, update: ((photo: string | null) => Promise<void>) | undefined,
  { working, perform }: Pick<ReturnType<typeof useAction>, 'working' | 'perform'>) {
  const photo = usePhotoDraft(person, update, pickProfilePhoto, working, perform);
  const controls = update && pickProfilePhoto ? <View style={[s.row, { flexWrap: 'wrap', justifyContent: 'center' }]}>
    {!photo.editing ? <>
      <Button label={photo.hasPhoto ? 'Change photo…' : 'Add photo…'} disabled={working} onPress={() => photo.choose?.()} />
      {photo.hasPhoto && <Button danger label="Remove…" disabled={working} onPress={photo.remove} />}
    </> : <>
      <Button label="Cancel" disabled={working} onPress={photo.cancel} />
      <Button primary={!photo.removing} danger={photo.removing} label={photo.removing ? 'Remove photo' : 'Save photo'}
        disabled={working} onPress={photo.save} />
    </>}
  </View> : null;
  return { ...photo, controls };
}

export function Profile({ ref }: { ref?: React.Ref<ProfileHandle> }) {
  const c = useColors();
  const { account, updatePhoto, connection } = useChat();
  const { working, perform, feedback } = useAction();
  const [editingName, setEditingName] = useState(false);
  const bio = useProfileBio();
  const photo = usePhotoEditor(account, updatePhoto, { working: working || editingName || bio.editing, perform });
  const disabled = working || editingName || photo.editing || bio.editing;
  const nameRef = React.useRef<ProfileHandle>(null);
  React.useImperativeHandle(ref, () => ({
    cancelEdit() {
      if (working) return true;
      if (bio.editing) {
        bio.cancel();
        return true;
      }
      if (!photo.editing) return nameRef.current?.cancelEdit() ?? false;
      photo.cancel();
      return true;
    },
  }));
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
    <OverlayScroller />
    <View style={[s.form, { gap: 18 }]}>
      <View style={{ gap: 10, alignItems: 'center' }}>
        <ProfileAvatar person={photo.preview} size={96} choose={photo.choose} />
        <ProfileName editing={editingName} setEditing={setEditingName} disabled={working || photo.editing || bio.editing} ref={nameRef} />
        {photo.controls}
      </View>
      {bio.supported && <Section>
        <View style={[s.row, { minHeight: 30 }]}>
          <Text style={[s.name, s.fill, { color: c.text }]}>Bio</Text>
          {bio.editing ? <Note>{bio.counter}</Note> :
            <Button label={bio.label} disabled={disabled} onPress={bio.start} />}
        </View>
        {bio.editing ? <>
          <Field autoFocus multiline submitBehavior="newline" accessibilityLabel="Bio" accessibilityHint={profileAudience}
            placeholder="A little about you" editable={!bio.saving} value={bio.draft} onChangeText={bio.change}
            style={{ height: 78 }} />
          {!!bio.error && <Note error>{bio.error}</Note>}
          <View style={s.row}>
            <Button label="Cancel" disabled={bio.saving} onPress={bio.cancel} style={s.fill} />
            <Button label={bio.saving ? 'Saving…' : 'Save bio'} primary disabled={!bio.canSave} onPress={bio.save} style={s.fill} />
          </View>
        </> : !!account.bio && <Text selectable style={{ color: c.text, fontSize: 14, lineHeight: 19 }}>{account.bio}</Text>}
        <Note>{profileAudience}</Note>
      </Section>}
      <ContactLinkActions working={disabled} perform={perform} share={shareText} Button={Button}
        copy={url => Clipboard.setString(url)} />
      {!editingName && !bio.editing && feedback}
      {connection !== 'demo' && <Section>
        <View style={s.row}>
          <Text style={[s.name, s.fill, { color: c.text }]}>Public account ID</Text>
          <Button label="Copy account ID" onPress={() => perform(async () => {
            Clipboard.setString(account.id);
            return 'Account ID copied.';
          })} disabled={disabled}>
            <Glyph name="doc.on.doc" color={c.primary} />
          </Button>
        </View>
        <Text selectable style={[s.note, { fontFamily: 'Menlo', color: c.muted }]}>{account.id}</Text>
      </Section>}
    </View>
  </ScrollView>;
}

function SettingIcon({ name }: { name: string }) {
  const c = useColors();
  return <View style={[s.center, { width: 20 }]}>
    <Glyph name={name} size={17} color={c.primary} />
  </View>;
}

function SettingDivider() {
  const c = useColors();
  return <View style={[settingRows.desktopDivider, { backgroundColor: c.line }]} />;
}

function SettingRow({ icon, title, value, hint, expanded, onPress, disabled, testID, visible = true }: {
  icon: string; title: string; value?: string; hint?: string; expanded?: boolean; onPress: () => void;
  disabled?: boolean; testID?: string; visible?: boolean;
}) {
  const c = useColors();
  const button = React.useRef<View>(null);
  const focused = React.useRef(false);
  const restore = React.useRef(false);
  // Only restore a row activated from keyboard focus. Pointer navigation must not scroll the index.
  React.useLayoutEffect(() => {
    if (!visible || !restore.current) return;
    restore.current = false;
    focusMacControl(button.current);
  }, [visible]);
  return <MacPressable ref={button} testID={testID} accessibilityRole="button" accessibilityLabel={title}
    onFocus={() => { focused.current = true; }} onBlur={() => { focused.current = false; }}
    accessibilityHint={hint} accessibilityValue={value ? { text: value } : undefined}
    accessibilityState={{ expanded, disabled }} focusable={visible && !disabled}
    disabled={!visible || disabled} highlight={c.surface} style={settings.link}
    onPress={() => { restore.current = focused.current; onPress(); }}>
    <SettingContent desktop icon={<SettingIcon name={icon} />} title={title} value={value} detail={hint} color={c} />
    <Glyph name={expanded ? 'chevron.down' : 'chevron.right'} color={c.muted} size={12} />
  </MacPressable>;
}

function SettingGroup({ title, children }: { title?: string; children: React.ReactNode }) {
  const c = useColors();
  return <View style={{ gap: 6 }}>
    {title && <Text accessibilityRole="header" style={[s.name, { color: c.text, paddingHorizontal: 4 }]}>{title}</Text>}
    <View style={[settings.group, { backgroundColor: c.panel, borderColor: c.line }]}>{children}</View>
  </View>;
}

function Notifications({ control }: { control: NotificationControl }) {
  const c = useColors();
  const { mode, options, note } = notificationOptions(control);
  return <SettingGroup>
    <View style={{ paddingVertical: 8, gap: 7 }}>
      <View style={[s.row, { gap: 10 }]}>
        <SettingIcon name="bell" />
        <View accessibilityRole="radiogroup" accessibilityLabel="Notifications"
          style={[s.row, s.fill, { borderRadius: 16, backgroundColor: c.surface, padding: 3, gap: 0 }]}>
          {options.map(choice =>
            <MacPressable key={choice} accessibilityRole="radio" focusable={!control.busy}
              accessibilityState={{ checked: mode === choice, disabled: control.busy }}
              disabled={control.busy} onPress={() => { if (choice !== mode) control.change(choice); }}
              style={[s.center, s.fill, { minHeight: 27, borderRadius: 14, cursor: 'pointer',
                backgroundColor: mode === choice ? c.background : undefined, opacity: control.busy ? 0.6 : 1 }]}>
              <Text style={{ textAlign: 'center', fontSize: 13, fontWeight: mode === choice ? '600' : '400',
                color: mode === choice ? c.text : c.muted }}>{notificationLabels[choice]}</Text>
            </MacPressable>)}
        </View>
      </View>
      <View style={{ marginLeft: 30 }}><Note>{note}</Note></View>
    </View>
  </SettingGroup>;
}

export function InvitationSettings({ visible }: { visible: boolean }) {
  const c = useColors();
  return <ScrollView keyboardShouldPersistTaps="handled"
    contentContainerStyle={[s.page, { justifyContent: 'flex-start', paddingTop: 0 }]}>
    <OverlayScroller />
    <View style={[s.form, { maxWidth: 420, gap: 16 }]}>
      <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>Invitations</Text>
      <ContactInvitations active={visible} Button={Button} Section={Section} share={shareText}
        copy={pin => Clipboard.setString(pin)}
        title={text => <Text accessibilityRole="header" style={[s.name, { color: c.text }]}>{text}</Text>}
        note={(text, error) => <Note error={error}>{text}</Note>}
        code={pin => <Text selectable style={{ fontFamily: 'Menlo', fontSize: 24, color: c.text, textAlign: 'center', letterSpacing: 4 }}>{pin}</Text>} />
    </View>
  </ScrollView>;
}

export function Settings({ visible, section, onSection, onProfile, onSaved, onInvitations, ref }:
  SettingsProps & { ref?: React.Ref<() => boolean> }) {
  const c = useColors();
  const { account, saved, requests, notifications, endSession, people, hideSenderByDefault, setHideSenderByDefault,
    pinLayout, media, appearanceSummary, notificationSummary, channel,
    webAdmin, adminExpanded, toggleAdmin,
    nodeUpdates, displayedNodeVersion, canSyncForwarding, routeSwitch, debug, demo, confirm, setConfirm, logoutLabel, nodeStatus, relayNote } = useDesktopSettings(visible);
  const scroll = React.useRef<ScrollView>(null);
  const { working, perform, feedback } = useAction();
  function destination(key: SettingsSection, icon: string, value?: string) {
    return <SettingRow visible={visible} testID={key === 'media' ? 'open-media-quality' : 'settings-' + key} icon={icon}
      title={settingsTitles[key]} value={value} onPress={() => onSection(key)} />;
  }
  React.useImperativeHandle(ref, () => () => {
    if (working) return true;
    if (!confirm) return false;
    setConfirm(false);
    return true;
  }, [working, confirm, setConfirm]);
  const logout = () => perform(async () => { await endSession('logout'); return ''; });
  return <ScrollView ref={scroll} contentContainerStyle={[s.page, { justifyContent: 'flex-start', paddingTop: 0 }]}>
    <OverlayScroller />
    <View style={[s.form, { maxWidth: 420, gap: 16 }]}>
      <Text accessibilityRole="header" style={[s.title, { color: c.text }]}>{section ? settingsTitles[section] : 'Settings'}</Text>
      {!section && <>
        <SettingGroup>
          <MacPressable accessibilityRole="button" accessibilityLabel="My Profile" accessibilityValue={{ text: account.name }}
            testID="settings-profile" focusable={visible} disabled={!visible} onPress={onProfile} highlight={c.surface} style={settings.link}>
            <Avatar person={account} size={44} />
            <View style={[s.fill, { gap: 2 }]}>
              <Text numberOfLines={1} style={{ color: c.text, fontWeight: '600', fontSize: 16 }}>{account.name}</Text>
              <Note>My Profile</Note>
            </View>
            <Glyph name="chevron.right" color={c.muted} size={12} />
          </MacPressable>
          {saved && <>
            <SettingDivider />
            <SettingRow visible={visible} icon="bookmark.fill" title={saved.name} testID="settings-saved" onPress={() => onSaved(saved.id)} />
          </>}
          {requests && <>
            <SettingDivider />
            <SettingRow visible={visible} icon="link" title="Invitations" testID="settings-invitations" onPress={onInvitations} />
          </>}
        </SettingGroup>
        <SettingGroup>
          {(pinLayout || channel.supported) && <>
            {destination('chats', 'bubble.left.and.bubble.right.fill')}
            <SettingDivider />
          </>}
          {destination('appearance', 'paintpalette', appearanceSummary)}
          {!demo && notificationSummary && <>
            <SettingDivider />
            {destination('notifications', 'bell', notificationSummary)}
          </>}
          {media && <>
            <SettingDivider />
            {destination('media', 'photo.on.rectangle', media.summary)}
          </>}
        </SettingGroup>
        {!demo && <SettingGroup>
          {destination('account', 'lock.fill')}
          <SettingDivider />
          {destination('node', 'server.rack', nodeStatus)}
        </SettingGroup>}
      </>}
      {section === 'chats' && <SettingGroup>
        {pinLayout && <View style={{ paddingVertical: 8 }}>
          <SettingSwitchRow desktop testID="pins-as-rows" icon={<SettingIcon name="pin.fill" />} {...pinLayout} />
        </View>}
        {pinLayout && channel.supported && <SettingDivider />}
        {channel.supported && <View style={{ paddingVertical: 8 }}>
          <SettingSwitchRow desktop testID="pepper-news" title={newsTitle} detail={newsDetail}
            icon={<SettingIcon name="megaphone" />} value={channel.subscribed} onValueChange={channel.setSubscribed} />
        </View>}
      </SettingGroup>}
      {section === 'appearance' && <SettingGroup>
        <AppearancePicker desktop pressable={MacPressable} themeIcon={<SettingIcon name="paintpalette" />}
          timestampIcon={<SettingIcon name="clock" />} />
      </SettingGroup>}
      {section === 'notifications' && !demo && notifications && <Notifications control={notifications} />}
      {section === 'media' && media && <SettingGroup title="Media quality">
        <View style={{ paddingVertical: 8 }}>
          <MediaQualityPicker desktop settings={media} pressable={MacPressable}
            icon={kind => <SettingIcon name={kind === 'photo' ? 'photo' : 'video'} />} />
        </View>
      </SettingGroup>}
      {(demo ? !section : section === 'account') && <SettingGroup title={demo ? 'Local demo' : undefined}>
        {setHideSenderByDefault && <>
          <View style={{ paddingVertical: 8 }}>
            <SettingSwitchRow desktop testID="hide-sender-by-default" title={hideSenderLabel} detail={hideSenderHint(canSyncForwarding)}
              icon={<SettingIcon name="arrowshape.turn.up.right" />} value={!!hideSenderByDefault} onValueChange={setHideSenderByDefault} />
          </View>
          <SettingDivider />
        </>}
        {demo && <View style={{ paddingVertical: 8, marginLeft: 30 }}>
          <Note>Demo messages stay on this Mac and clear when you exit.</Note>
        </View>}
        {!confirm && <MacPressable testID="settings-logout" accessibilityRole="button" accessibilityLabel={logoutLabel}
          focusable={!working} disabled={working} highlight={c.surface} onPress={demo ? logout : () => setConfirm(true)}
          style={settings.link}>
          <View style={[s.center, { width: 20 }]}><Glyph name="rectangle.portrait.and.arrow.right" color={c.error} /></View>
          <Text style={{ color: c.error, fontSize: 13, fontWeight: '600' }}>{logoutLabel}</Text>
        </MacPressable>}
        {confirm && <View style={{ gap: 8, paddingVertical: 8 }}>
          <Text style={[s.name, { color: c.text }]}>Log out and clear local messages, including unsent drafts, from this Mac?</Text>
          <Note>Sign back in with your public node ID and Pepper passkey. Your other devices will stay signed in.</Note>
          <View style={[s.row, { justifyContent: 'flex-end' }]}
            onLayout={() => scroll.current?.scrollToEnd({ animated: false })}>
            <Button label="Cancel" disabled={working} onPress={() => setConfirm(false)} />
            <Button danger label="Log out" disabled={working} onPress={logout} />
          </View>
        </View>}
        {feedback}
      </SettingGroup>}
      {!demo && section === 'node' && <>
        <SettingGroup>
          <View style={[settingRows.desktop, { paddingVertical: 8 }]}>
            <SettingContent desktop icon={<SettingIcon name="network" />} title="Connection" value={nodeStatus} detail={relayNote} color={c} />
          </View>
          {webAdmin && <>
            <SettingDivider />
            <SettingRow icon="server.rack" title={webAdmin.title} value={webAdmin.value}
              expanded={adminExpanded} onPress={toggleAdmin} />
            {adminExpanded && <View style={{ marginLeft: 30, marginBottom: 8 }}><Note>{webAdmin.detail}</Note></View>}
          </>}
          {nodeUpdates ? <>
            <SettingDivider />
            <SettingRow testID="node-updates" icon="arrow.down.circle.fill" title="Node updates"
              value={displayedNodeVersion} hint={nodeUpdates.summary} onPress={nodeUpdates.show} />
          </> : !!displayedNodeVersion && <>
            <SettingDivider />
            <View style={settingRows.desktop} testID="node-version">
              <SettingContent desktop icon={<SettingIcon name="server.rack" />} title="Node version" value={displayedNodeVersion} color={c} />
            </View>
          </>}
          {visible && people && <>
            <SettingDivider />
            <AccountInvitation people={people} share={shareText} working={working} perform={perform} Button={Button}
              disclosure={(title, hint, expanded, toggle) =>
                <SettingRow testID="settings-invite" icon="person.badge.plus" title={title} hint={expanded ? undefined : hint}
                  disabled={working} expanded={expanded} onPress={toggle} />}
              note={message => <View style={{ marginLeft: 30, marginBottom: 8 }}><Note>{message}</Note></View>} />
          </>}
          {feedback}
        </SettingGroup>
        <Note>Each account has its own ID and chat history. Node operators can read messages stored on their node.</Note>
        <SettingGroup title="Diagnostics">
          <View testID="settings-advanced" style={{ paddingVertical: 8 }}>
            <SettingSwitchRow desktop icon={<SettingIcon name="point.3.connected.trianglepath.dotted" />} {...routeSwitch} />
          </View>
          <SettingDivider />
          <View style={{ paddingVertical: 8 }}>
            <SettingSwitchRow desktop icon={<SettingIcon name="waveform.path.ecg" />} title="Debug mode" detail="Show route and latency during transfers."
              value={debug} onValueChange={setDebugMode} />
          </View>
        </SettingGroup>
      </>}
    </View>
  </ScrollView>;
}

const settings = StyleSheet.create({
  group: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 4, borderWidth: StyleSheet.hairlineWidth },
  link: { ...settingRows.desktop, padding: 8, marginHorizontal: -8, borderRadius: 9, cursor: 'pointer' },
});

function RequestIdentity({ person }: { person: Person }) {
  const c = useColors();
  const [expanded, setExpanded] = useState(false);
  return <>
    <View style={s.row}>
      <Avatar person={person} size={36} />
      <View style={s.fill}>
        <Text style={[s.name, { color: c.text }]}>{person.name}</Text>
        {!!person.viaGroupName && <Text style={[s.note, { color: c.muted }]}>From {person.viaGroupName}</Text>}
      </View>
    </View>
    <MacPressable focusable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={'Verify account ID before approving ' + person.name} onPress={() => setExpanded(value => !value)}
      highlight={c.surface} style={[s.row, { alignSelf: 'flex-start', minHeight: 24, cursor: 'pointer', borderRadius: 6 }]}>
      <Glyph name={expanded ? 'chevron.down' : 'chevron.right'} color={c.primary} size={11} />
      <Text style={[s.note, { color: c.primary, flexShrink: 1 }]}>Verify account ID before approving</Text>
    </MacPressable>
    {expanded && <Text selectable style={[s.tiny, { fontFamily: 'Menlo', color: c.muted }]}>{person.id}</Text>}
  </>;
}

export function Contacts({ requestsOnly, invitation, close, newGroup, select }: {
  requestsOnly?: boolean; invitation: Invitation | null; close: () => void; newGroup: () => void; select: (id: string) => void;
}) {
  const c = useColors();
  const chat = useChat();
  const { account, requests, contacts, groups } = chat;
  const notice = requestsOnly && requestNotice(chat);
  const pending = pendingRequests(chat) > 0;
  const [input, setInput] = useState('');
  const [review, setReview] = useState(invitation);
  const [filter, setFilter] = useState('');
  const recipients = newChatContacts(contacts, filter);
  const links = useAction();
  const replies = useRequestReplies(chat, useAction());
  const working = links.working || replies.working;
  const { contact, error } = contactInput(input, account.id);
  if (!requests) return null;
  const invitations = groups?.invitations.map(invite => <View key={invite.id} style={{ gap: 6 }}>
    <View style={s.row}>
      <Avatar person={invite.inviter} size={32} />
      <View style={s.fill}>
        <Text style={[s.name, { color: c.text }]} numberOfLines={1}>{invite.name}</Text>
        <Text style={[s.note, { color: c.muted }]} numberOfLines={1}>Invited by {invite.inviter.name}</Text>
      </View>
    </View>
    <Note>{joinAudience}</Note>
    <View style={s.row}>
      {[true, false].map(accept => <Button key={String(accept)} primary={accept} disabled={working}
        label={accept ? 'Join' : 'Decline'} onPress={() => replies.perform(invite.id, async () => {
          await groups.respond(invite.id, accept);
          return accept ? 'Accepted. The group will appear in Chats when you join.' : 'Invitation declined.';
        })} />)}
    </View>
    {replies.feedback(invite.id)}
  </View>);
  return <ScrollView keyboardShouldPersistTaps="handled"
    contentContainerStyle={[s.page, (requestsOnly || (pending && !review)) && { justifyContent: 'flex-start' }]}>
    <View style={s.form}>
      <Text style={[s.title, { color: c.text }]}>{requestsOnly ? 'Requests' : review ? 'Add contact' : 'New chat'}</Text>
      {!!notice && <Note>{notice}</Note>}
      {!review && replies.feedback()}
      {!notice && !review && requests.incoming.length > 0 && <>
        <Text style={[s.name, { color: c.text }]}>Contact requests</Text>
        {requests.incoming.map(person => <View key={person.id} style={{ gap: 6 }}>
          <RequestIdentity person={person} />
          <View style={[s.row, { flexWrap: 'wrap' }]}>
            {(['approve', 'decline'] as const).map(action => <Button key={action}
              label={action === 'approve' ? 'Approve' : 'Decline'} primary={action === 'approve'} disabled={working}
              onPress={() => replies.perform(person.id, async () => {
                await requests.change({ peer: person.id, action });
                return action === 'approve' ? 'Contact added.' : 'Request declined.';
              })} />)}
          </View>
          {replies.feedback(person.id)}
        </View>)}
      </>}
      {!notice && !review && !!invitations?.length && <>
        <Text style={[s.name, { color: c.text }]}>Group invitations</Text>
        {invitations}
      </>}
      {!requestsOnly && (review ? <ContactReview invitation={review} account={account} contacts={contacts} requests={requests}
        working={working} perform={links.perform} select={select} close={() => {
          if (invitation) close();
          else { setReview(null); setInput(''); }
        }}
        identity={person => <Identity person={person} />}
        note={text => <Note>{text}</Note>}
        codeField={(value, change, submit) => <Field autoFocus secureTextEntry placeholder="Six-digit invitation code"
          editable={!working} value={value} onChangeText={change} onSubmitEditing={submit} />}
        button={(label, onPress, primary, disabled) =>
          <Button label={label} primary={primary} disabled={working || disabled} onPress={onPress} />}
      /> : <>
        <ContactLinkActions working={working} perform={links.perform} share={shareText} Button={Button} />
        <Note>{contactShareHint}</Note>
        {!!contacts.length && <>
          <Field placeholder="Find a chat" value={filter} editable={!working} onChangeText={setFilter}
            onSubmitEditing={() => { if (recipients.length === 1) select(recipients[0].id); }} />
          <ScrollView style={{ maxHeight: 180 }} keyboardShouldPersistTaps="handled">
            {recipients.map(person => <MacPressable key={person.id} focusable={!working} disabled={working}
              accessibilityRole="button" accessibilityLabel={person.bot ? person.name + ', Bot' : person.name}
              onPress={() => select(person.id)} highlight={c.surface}
              style={[s.row, { padding: 6, borderRadius: 10, cursor: 'pointer' }]}>
              <Avatar person={person} size={32} />
              <Text numberOfLines={1} style={[s.fill, s.name, { color: c.text }]}>{person.name}</Text>
            </MacPressable>)}
            {!recipients.length && <Note>No matching chats</Note>}
          </ScrollView>
        </>}
        {groups && <Button label="New group" disabled={working} onPress={newGroup}
          style={{ flexDirection: 'row', gap: 7, backgroundColor: c.selection, minHeight: 34 }}>
          <Glyph name="person.2.badge.plus" color={c.primary} />
          <Text style={[s.name, { color: c.primary }]}>New group</Text>
        </Button>}
        <Note>Got a contact link? Paste it here.</Note>
        <Field autoFocus={!pending} placeholder="Contact link" value={input} onChangeText={setInput}
          onSubmitEditing={() => { if (contact) setReview(contact); }} />
        {!!input.trim() && !contact && <Note error>{error}</Note>}
        <Button label="Review contact" primary={!!contact} disabled={working || !contact} onPress={() => setReview(contact)} />
      </>)}
      {links.feedback}
      {!requestsOnly && !review && requests.outgoing.length > 0 && <>
        <Text style={[s.name, { color: c.text }]}>Awaiting approval</Text>
        {requests.outgoing.map(person => <Identity key={person.id} person={person} />)}
      </>}
    </View>
  </ScrollView>;
}
