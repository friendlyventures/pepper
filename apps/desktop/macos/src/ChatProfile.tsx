import { ComposeSheet, PanelHeader } from './PanelHeader';
import { groupBotPhotos } from '../../../mobile/bots';
import { AppSettings } from './BotApp';
import { GroupUpdates } from './GroupUpdates';
import { BotProfile, useBotBack } from '../../shared/native/Bots';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Animated, Easing, FlatList, Image, NativeModules, ScrollView, StyleSheet, Text, View, type ViewToken } from 'react-native';

import { avatarUri } from '../../../mobile/avatarUri';
import { chatMuteHint } from '../../shared/chatMute';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { useChat } from '../../../mobile/chatContext';
import { fileAuthor, posted, profileCategories, profilePage, profilePreviewActions, profilePreviewLayout } from '../../shared/chatProfile';
import { chatToolbar, compactChat, wideChat, type SidebarAction } from '../../shared/transcript';
import { isCallContact } from '../../../mobile/calling';
import { CallButton, showMuteOptions, ToolbarActions, toolbarCircle } from './ChatToolbar';
import { railWidth, sidebarWidth, type windowMode } from '../../shared/inboxLayout';
import { useGroupConnection } from '../../shared/useGroupConnection';
import { openLink } from '../../../mobile/links/MessageText';
import { canShowInChat, galleryKey, hasChatMessage } from '../../../mobile/mediaGallery';
import { usePhotoSource } from '../../../mobile/MessagePhoto';
import { DownloadProgress } from '../../../mobile/TransferProgress';
import type { Message, Person } from '../../../mobile/model';
import { OnlineDot } from '../../../mobile/OnlineDot';
import { sharedLinkDetails, type SharedItem, type SharedKind } from '../../../mobile/sharedMedia';
import { useProfilePresence } from '../../../mobile/useProfilePresence';
import { botDescriptionLimit, botNameLimit, useBotProfileEditor } from '../../../mobile/useBotProfileEditor';
import { useSharedMedia } from '../../../mobile/useSharedMedia';
import { useGallery } from '../../../mobile/useConversationHistory';
import { AttachmentRow } from './AttachmentRow';
import { MessageClip } from './Clips';
import { ProfileTransition } from './ProfileTransition';
import { Glass, GlassButton } from './Glass';
import { useAction, usePhotoEditor } from './Panels';
import { renderPhoto, usePhotoGallery } from './PhotoGallery';
import { pickProfilePhoto, ProfileAvatar } from './ProfileAvatar';
import { Avatar, Button, Field, Glyph, MacPressable, MenuAnchor, Note, s, TitleBarHeight, useColors } from './ui';

const icons: Record<SharedKind, string> = {
  photos: 'photo', videos: 'video', files: 'doc', audio: 'headphones',
  links: 'link', voice: 'mic', gifs: 'play.rectangle.on.rectangle',
};

function ContactPhoto({ peer, photo, size }: { peer: Person; photo: string; size: number }) {
  const gallery = React.useId();
  const [failed, setFailed] = useState<string>();
  // A single mounted photo can open the native panel independently of
  // transcript history. Dismiss it if the profile or its photo goes away.
  React.useLayoutEffect(() => () => {
    NativeModules.MacWindow.dismissPhoto(gallery);
  }, [gallery, photo]);
  if (failed === photo) return <Avatar person={{ ...peer, photo: undefined }} size={size} />;
  return <MacPressable accessibilityRole="button" accessibilityLabel="View profile photo" focusable
    onPress={() => NativeModules.MacWindow.showPhoto(gallery, peer.id)}
    style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, overflow: 'hidden',
      cursor: 'pointer', opacity: pressed ? 0.7 : 1 })}>
    {renderPhoto(gallery, peer.id, avatarUri(photo), () => setFailed(photo))}
  </MacPressable>;
}

export function ProfilePreview({ peer, close, profile, search, reduce, pane }: {
  peer: Person; close: () => void; profile: () => void; search: () => void; reduce: boolean;
  pane: 'split' | 'rail' | 'detail' | 'list';
}) {
  const c = useColors();
  const top = React.useContext(TitleBarHeight);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const left = pane === 'rail' ? railWidth : pane === 'split' ? sidebarWidth(bounds.width, true) : 0;
  const layout = profilePreviewLayout(bounds.width - left, bounds.height);
  const actions = peer.deleted ? profilePreviewActions.slice(0, 1) : profilePreviewActions;
  const buttons = React.useRef<(View | null)[]>([]);
  const index = React.useRef(0);
  const [failed, setFailed] = useState<string>();
  const [progress] = useState(() => new Animated.Value(reduce ? 1 : 0));
  React.useLayoutEffect(() => {
    if (reduce) return progress.setValue(1);
    const motion = Animated.timing(progress, {
      toValue: 1, duration: 160, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    motion.start();
    return () => motion.stop();
  }, [progress, reduce]);
  const photo = !peer.deleted && !peer.saved && peer.photo !== failed && peer.photo;
  const imageStyle = { width: layout.size, height: layout.size, pointerEvents: 'none' as const };
  return <Animated.View accessibilityViewIsModal
    onLayout={({ nativeEvent }) => setBounds(nativeEvent.layout)}
    style={[StyleSheet.absoluteFill, { top, paddingTop: 20, paddingLeft: left, alignItems: 'center',
      backgroundColor: '#00000050', opacity: progress }]}>
    <MacPressable accessibilityLabel="Dismiss preview" focusable={false} onPress={close} style={StyleSheet.absoluteFill} />
    {layout.menuWidth > 0 && <Animated.View style={{ alignItems: 'center', gap: layout.gap,
      transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }] }}>
      {layout.size > 0 && <MacPressable accessibilityRole="button" focusable={false} accessibilityLabel={peer.name}
        style={{ width: layout.size, height: layout.size, borderRadius: layout.radius,
          overflow: 'hidden', backgroundColor: c.panel, cursor: 'pointer' }} onPress={profile}>
        {photo ? <Image source={{ uri: avatarUri(photo) }} resizeMode="cover"
          style={imageStyle} onError={() => setFailed(photo)} /> :
          <Avatar person={{ ...peer, photo: undefined }} size={layout.size} radius={layout.radius} />}
      </MacPressable>}
      <Glass radius={16} style={{ width: layout.menuWidth, padding: 4 }}
        onLayout={() => buttons.current[index.current]?.focus()}>
        {actions.map(({ id, label }, i) =>
          <MacPressable key={id} accessibilityRole="menuitem" accessibilityLabel={label} focusable
            ref={view => { buttons.current[i] = view; }} onFocus={() => { index.current = i; }}
            keyDownEvents={[{ key: 'ArrowUp' }, { key: 'ArrowDown' }, { key: 'Tab' }]}
            onKeyDown={({ nativeEvent: event }) => {
              if (!['Tab', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
              const step = event.key === 'ArrowUp' || event.shiftKey ? -1 : 1;
              buttons.current[(i + actions.length + step) % actions.length]?.focus();
            }}
            onPress={id === 'profile' ? profile : search} highlight={c.surface}
            style={[s.row, { height: layout.rowHeight, paddingHorizontal: 10, gap: 10, borderRadius: 12, cursor: 'pointer' }]}>
            <Glyph name={id === 'profile' ? 'info.circle' : 'magnifyingglass'} size={15} color={c.text} />
            <Text style={{ color: c.text, fontSize: 13 }}>{label}</Text>
          </MacPressable>)}
      </Glass>
    </Animated.View>}
  </Animated.View>;
}

type ProfileNav = { mode: ReturnType<typeof windowMode>; sidebar?: SidebarAction };

function Header({ peer, overview, page, back, presence, reduceMotion = true, photoControls, search, mode, sidebar }: ProfileNav & {
  peer: Person; overview?: boolean; page: ReturnType<typeof profilePage>; back: () => void;
  search?: () => void;
  presence?: ReturnType<typeof useProfilePresence>; reduceMotion?: boolean; photoControls?: React.ReactNode;
}) {
  const c = useColors();
  const inset = mode === 'wide' ? wideChat.inset : compactChat.inset;
  const size = overview ? chatToolbar.profilePhoto : 42;
  const hiddenIdentity = React.useContext(ProfileTransition)?.moving === peer.id && { opacity: 0 };
  const portrait = <View style={hiddenIdentity}>
    {page.portrait ?
      <ContactPhoto key={peer.id} peer={peer} photo={page.portrait} size={size} /> :
      <Avatar person={peer} size={size} />}
    {!peer.group && presence && <OnlineDot size={size} online={presence.online} reduceMotion={reduceMotion}
      colors={c} background={c.background} />}
  </View>;
  const title = <View style={[overview ? styles.profileTitle : s.fill, { gap: 2 }]}>
    <Text accessibilityRole="header" numberOfLines={page.titleLines}
      style={[s.name, { color: c.text, fontSize: 16 }, overview && { textAlign: 'center', lineHeight: 19 }, hiddenIdentity]}>
      {page.title}
    </Text>
    {page.subtitle ? <Text numberOfLines={1} style={[s.note, { color: c.muted }]}>{page.subtitle}</Text> :
      presence?.label && <Text style={[s.note, { color: presence.online ? c.online : c.muted }]}>{presence.label}</Text>}
    {photoControls}
  </View>;
  return <View style={{ paddingHorizontal: inset, paddingTop: chatToolbar.top, paddingBottom: 10 }}>
    <View style={[s.row, { alignItems: 'flex-start', gap: chatToolbar.gap }]}>
      <GlassButton toolbarButton label={page.back} onPress={back} style={toolbarCircle}>
        <Glyph name="chevron.left" size={16} color={c.primary} />
      </GlassButton>
      {overview ? <View style={[s.fill, { alignItems: 'center',
        paddingLeft: search && sidebar ? chatToolbar.size + chatToolbar.gap : 0,
        paddingRight: !search && !sidebar ? chatToolbar.size + chatToolbar.gap : 0 }]}>{portrait}</View> :
        <View style={[s.row, s.fill, { maxWidth: chatToolbar.contentWidth, marginHorizontal: 'auto' }]}>
          {portrait}{title}
        </View>}
      <ToolbarActions search={peer.deleted ? undefined : search} sidebar={sidebar} />
    </View>
    {overview && title}
  </View>;
}

function BotEditor({ peer, editor }: { peer: Person; editor: NonNullable<ReturnType<typeof useBotProfileEditor>> }) {
  const c = useColors();
  const picker = useAction();
  const busy = editor.busy || picker.working;
  const cancel = () => { if (!busy) editor.cancel(); };
  useBotBack(cancel);
  const choose = pickProfilePhoto && !busy ? () => picker.perform(async () => {
    const photo = await pickProfilePhoto?.();
    if (photo) editor.setPhoto(photo);
    return '';
  }, 'Couldn’t prepare this photo. Try another image.') : undefined;
  return <View style={[s.fill, styles.page]}>
    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View style={[s.row, { paddingHorizontal: 12, paddingVertical: 10, gap: 12 }]}>
        <GlassButton label="Cancel editing bot profile" disabled={busy} onPress={cancel} style={{ width: 36, height: 36, borderRadius: 18 }}>
          <Glyph name="chevron.left" size={16} color={c.primary} />
        </GlassButton>
        <ProfileAvatar person={{ ...peer, name: editor.name, photo: editor.photo }} size={72} choose={choose} />
        <View style={[s.fill, { gap: 4 }]}>
          <Field autoFocus placeholder="Bot name" value={editor.name} onChangeText={editor.setName}
            maxLength={botNameLimit} editable={!busy} style={s.name} />
          {editor.photo && <Button label="Remove photo" danger disabled={busy} style={{ alignSelf: 'flex-start' }}
            onPress={() => editor.setPhoto(null)} />}
        </View>
      </View>
      <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
        <View style={[s.row, { justifyContent: 'space-between' }]}>
          <Note>Description</Note>
          <Note>{Array.from(editor.description).length}/{botDescriptionLimit}</Note>
        </View>
        <Field accessibilityLabel="Bot description" placeholder="What does this bot do?" multiline
          value={editor.description} onChangeText={editor.setDescription} submitBehavior="blurAndSubmit"
          editable={!busy} style={{ height: 84 }} />
        {picker.feedback}
        {!!editor.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{editor.error}</Text>}
        <View style={s.row}>
          <Button label="Cancel" disabled={busy} onPress={cancel} style={s.fill} />
          <Button primary label={editor.busy ? 'Saving…' : 'Save'} disabled={busy || !editor.canSave}
            onPress={() => void editor.save()} style={s.fill} />
        </View>
      </View>
    </ScrollView>
  </View>;
}

function GroupConnection({ peer, groupId, message }: { peer: Person; groupId: string; message: (id: string) => void }) {
  const c = useColors();
  const action = useGroupConnection(useChat(), groupId, peer);
  useBotBack(action.reviewing || action.working ? action.cancel : undefined);
  if (action.state === 'unavailable') return null;
  return <View style={{ gap: 8, paddingVertical: 10 }}>
    {action.state === 'contact' ? <Button primary label="Message" onPress={() => message(peer.id)} />
      : action.status ? <Button disabled label={action.status} onPress={action.start} />
      : action.state === 'incoming' ? <>
        <Note>{action.incoming?.viaGroupName ? 'From ' + action.incoming.viaGroupName : 'Wants to connect with you'}</Note>
        <Note>Verify the account ID before approving a contact.</Note>
        <Text selectable style={[s.tiny, { fontFamily: 'Menlo', color: c.muted }]}>{peer.id}</Text>
        <View style={s.row}>
          <Button label="Decline" disabled={action.working} onPress={action.decline} style={s.fill} />
          <Button primary label="Approve" disabled={action.working} onPress={action.approve} style={s.fill} />
        </View>
      </> : action.reviewing ? <>
        <Text style={{ color: c.text, fontWeight: '600' }}>{action.question}</Text>
        <Note>{action.explanation}</Note>
        <View style={s.row}>
          <Button label="Cancel" disabled={action.working} onPress={action.cancel} style={s.fill} />
          <Button primary label={action.working ? 'Sending…' : 'Send request'} disabled={action.working}
            onPress={action.send} style={s.fill} />
        </View>
      </> : <Button primary label="Request to connect" onPress={action.start} />}
    {!!action.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{action.error}</Text>}
  </View>;
}

export function ChatProfile({ peer, active, back, open, reduceMotion, children, search, member, groupId, message, mode, sidebar }: ProfileNav & {
  peer: Person; active?: boolean; back: () => void; open: (kind: SharedKind) => void; children?: React.ReactNode;
  search?: () => void;
  member?: 'contact' | 'member';
  message?: (id: string) => void;
  groupId?: string;
  reduceMotion: boolean;
}) {
  const c = useColors();
  const chat = useChat();
  const appOnly = chat.botUI?.forPeer(peer.id)?.appOnly;
  const { groups } = chat;
  const action = useAction();
  const photo = usePhotoEditor(peer, groups && peer.group?.photoVersion !== undefined
    ? value => groups.setPhoto(peer.id, value) : undefined, action);
  const presence = useProfilePresence(peer, chat);
  const limited = member === 'member' || !!(member && peer.bot);
  const photos = groupBotPhotos(chat, peer);
  const linked = photos.find(option => option.selected);
  const [picking, showPicker] = React.useState(false);
  const dismiss = () => { if (!action.working) showPicker(false); };
  useBotBack(picking ? dismiss : undefined);
  const direct = !limited && isCallContact(chat, peer);
  const anchor = React.useRef<View>(null);
  const mute = limited ? undefined : chatMuteMenu(chat, peer);
  const muteHint = chatMuteHint(peer, !!appOnly);
  const showNotifications = () => { if (mute) showMuteOptions(anchor, mute); };
  const { counts, loading } = useSharedMedia(limited ? '' : peer.id, chat);
  const editor = useBotProfileEditor(chat, peer);
  if (editor?.editing) return <BotEditor peer={peer} editor={editor} />;
  const page = profilePage(photo.preview);
  if (member) page.back = 'Back to group';
  const categories = profileCategories(counts);
  return <View style={s.fill}>
    <Header overview={!member && !peer.saved && !peer.deleted} mode={mode} sidebar={sidebar} peer={photo.preview} page={page} back={back} search={appOnly || direct ? undefined : search} presence={presence} reduceMotion={reduceMotion} photoControls={photos.length && !photo.editing ?
      <View style={{ alignItems: 'center' }}>
        <Button label={photo.hasPhoto ? 'Change photo' : 'Add photo'} disabled={action.working} onPress={() => showPicker(true)} />
        {linked && <Text style={{ color: c.muted, fontSize: 13 }}>Using {linked.member.name}’s photo</Text>}
      </View> : photo.controls} />
    {action.feedback && <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>{action.feedback}</View>}
    <ScrollView style={styles.page} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
      {!member && peer.group && <AppSettings peer={peer} active={active}/>}
      {!appOnly && !limited && <CallButton key={peer.id} peer={peer} source="profile" search={search}/>}
      {mute && <MacPressable ref={anchor} focusable accessibilityRole="button"
        accessibilityLabel={'Chat notifications, ' + mute.status} accessibilityHint={muteHint}
        nativeID="pepper-chat-mute-profile" onAccessibilityTap={showNotifications}
        onPress={showNotifications} highlight={c.surface}
        style={[s.row, { gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 9, cursor: 'pointer' }]}>
        <Glyph name={mute.muted ? 'bell.slash' : 'bell'} size={18} color={c.text}/>
        <View style={[s.fill, { gap: 3 }]}>
          <View style={[s.row, { gap: 5, flexWrap: 'wrap', justifyContent: 'space-between' }]}>
            <Text style={{ fontSize: 14, color: c.text }}>Chat notifications</Text>
            <Text style={{ fontSize: 13, color: c.muted }}>{mute.status}</Text>
          </View>
          {muteHint && <Text style={{ fontSize: 12, color: c.muted }}>{muteHint}</Text>}
        </View>
        <Glyph name="chevron.up.chevron.down" size={11} color={c.muted}/>
      </MacPressable>}
      {!!page.bio && <View style={{ padding: 12, gap: 4 }}>
        <Note>Bio</Note>
        <Text selectable style={{ color: c.text, fontSize: 14, lineHeight: 19 }}>{page.bio}</Text>
      </View>}
      {peer.bot && <BotProfile chat={chat} Updates={GroupUpdates} person={peer} groupId={groupId}
        onOpen={groupId ? view => {
          chat.botUI?.forPeer(groupId)?.select(view);
          if (message) message(groupId); else back();
        } : undefined} c={c} Button={Button} edit={editor?.start} />}
      {member && groupId && message && !peer.bot &&
        <GroupConnection key={groupId + ':' + peer.id} peer={peer} groupId={groupId} message={message} />}
      {appOnly || limited ? null : loading ? <ActivityIndicator color={c.muted} /> : categories.map(({ kind, label }) => {
        return <MacPressable key={kind} accessibilityRole="button" accessibilityLabel={label}
          onPress={() => open(kind)} highlight={c.surface} style={[s.row, styles.category]}>
          <Glyph name={icons[kind]} size={19} color={c.text} />
          <Text style={[s.fill, { fontSize: 14, color: c.text }]}>{label}</Text>
          <Glyph name="chevron.right" size={11} color={c.muted} />
        </MacPressable>;
      })}
      {!appOnly && !peer.bot && !limited && !loading && !categories.length && <View style={{ padding: 12 }}>
        <Note>{page.empty}</Note>
      </View>}
      {children}
    </ScrollView>
    {picking && <TitleBarHeight.Provider value={0}><ComposeSheet close={dismiss} animate={!reduceMotion} closing={false} onClosed={dismiss}>
      <PanelHeader title="Group photo" close={dismiss} disabled={action.working} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
        <Button label="Choose a photo" disabled={action.working} onPress={() => { dismiss(); photo.choose?.(); }} />
        {!!photos.length && <Note>Link a photo to follow changes automatically. Choosing another photo ends the link.</Note>}
        {photos.map(option => option.selected ?
          <View key={option.member.id} style={s.row}>
            <Avatar person={option.member} size={30} />
            <Text style={{ color: c.muted }}>Using {option.member.name}’s photo</Text>
          </View> :
          <Button key={option.member.id} label={option.label} disabled={action.working}
            style={{ ...s.row, justifyContent: 'flex-start', minHeight: 40 }} onPress={() => action.perform(async () => {
              await option.choose();
              showPicker(false);
              return '';
            }, 'Couldn’t link the photo. Check the group and try again.')}>
            <Avatar person={option.member} size={30} />
            <Text style={{ flex: 1, color: c.primary, fontWeight: '600' }}>{option.label}</Text>
          </Button>)}
        {photo.hasPhoto && <Button danger label="Remove photo" disabled={action.working} onPress={() => { dismiss(); photo.remove(); }} />}
        {action.feedback}
      </ScrollView>
    </ComposeSheet></TitleBarHeight.Provider>}
  </View>;
}

function PhotoTile({ message, gallery }: { message: Message; gallery: string }) {
  const c = useColors();
  const { source, retry, failed } = usePhotoSource(message);
  const key = galleryKey(message);
  if (source === undefined) return <View style={[s.fill, s.center]}><DownloadProgress message={message} /></View>;
  return <MacPressable accessibilityRole="button"
    accessibilityLabel={source === null ? 'Retry loading photo' : message.image?.motionSize ? 'Open Live Photo' : 'Open photo'}
    onPress={() => source ? NativeModules.MacWindow.showPhoto(gallery, key) : retry()}
    style={[s.fill, s.center, { cursor: 'pointer' }]}>
    {source ? renderPhoto(gallery, key, source, failed, message.image?.motionSize) : <Glyph name="arrow.clockwise" color={c.text} />}
  </MacPressable>;
}

function itemKey(item: SharedItem) {
  return galleryKey(item.message) + ':' + item.ordinal;
}

function LinkDivider() {
  return <View style={[styles.divider, { backgroundColor: useColors().line }]} />;
}

function LinkRow({ message, url, date }: { message: Message; url: string; date: string }) {
  const c = useColors();
  const { title, host, subtitle, image, swatch, initial } = sharedLinkDetails(message, url);
  // Fabric's macOS View supports tooltip, though Pressable omits it in TypeScript.
  return <MacPressable accessibilityRole="link" focusable {...{ tooltip: url }}
    accessibilityLabel={[title, subtitle, url, date].filter(Boolean).join(', ')}
    onPress={() => openLink({ href: url, text: url, host })} highlight={c.surface}
    style={[s.row, styles.item, styles.link]}>
    <View pointerEvents="none" style={[s.center, styles.thumbnail, { backgroundColor: c[swatch] }]}>
      <Text style={[styles.letter, { color: c.text }]}>{initial}</Text>
      {image && <Image source={{ uri: image }} resizeMode="cover" style={StyleSheet.absoluteFillObject} />}
    </View>
    <View pointerEvents="none" style={[s.fill, { gap: 2 }]}>
      <Text numberOfLines={2} style={[s.name, { color: c.text }]}>{title}</Text>
      {subtitle && <Text numberOfLines={1} style={{ fontSize: 13, color: c.muted }}>{subtitle}</Text>}
      <View style={[s.row, { marginTop: 1, flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 }]}>
        {host !== title && <Text numberOfLines={1} ellipsizeMode="middle"
          style={[s.note, { maxWidth: '100%', color: c.primary }]}>{host}</Text>}
        <Text style={[s.note, { color: c.muted }]}>{date}</Text>
      </View>
    </View>
  </MacPressable>;
}

export function SharedMediaPage({ peer, kind, active, back, reduceMotion, mode, showInChat }: ProfileNav & {
  showInChat: (peer: string, message: Message) => void;
  peer: Person; kind: SharedKind; active: boolean; back: () => void; reduceMotion: boolean;
}) {
  const c = useColors();
  const chat = useChat();
  const { account, loadAttachment } = chat;
  const { items, loading, loadMore, more } = useSharedMedia(peer.id, chat, kind);
  const page = profilePage(peer, kind);
  const { grid } = page;
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(new Set<string>());
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken<SharedItem>[] }) => {
    setVisible(new Set(viewableItems.map(row => itemKey(row.item))));
  }, []);
  // The grid is paged by category. The lightbox navigates the entire mixed
  // timeline and only materializes its message list when a tile is opened.
  const timeline = useGallery(chat, peer.id);
  const [missing, setMissing] = useState(false);
  function jump(message: Message) {
    if (!active) return;
    if (!hasChatMessage(chat, peer.id, message)) return setMissing(true);
    showInChat(peer.id, message);
  }
  const gallery = usePhotoGallery(peer.id, active && grid, timeline, jump);
  const edge = Math.floor((width - 2 * (gridInset + gap)) / 3);
  function render({ item }: { item: SharedItem }) {
    const { message } = item;
    if (!canShowInChat(message)) return content(item);
    const menuId = 'shared-media:' + itemKey(item);
    const menuOptions = { menuId };
    return <View testID={menuId} keyDownEvents={[{ key: 'F10', shiftKey: true }]}
      onKeyDown={async ({ nativeEvent }) => {
        if (nativeEvent.shiftKey && nativeEvent.key === 'F10' &&
            await NativeModules.MessageMenu.show(menuOptions) === 'showInChat') jump(message);
      }}
      accessibilityActions={[{ name: 'Show in Chat' }]} onAccessibilityAction={() => jump(message)}>
      <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }} menuOptions={menuOptions}
        onMessageAction={({ nativeEvent }) => { if (nativeEvent.action === 'showInChat') jump(message); }} />
      {content(item)}
    </View>;
  }
  function content(item: SharedItem) {
    const { message, url } = item;
    if (grid) {
      return <View style={{ width: edge, height: edge, backgroundColor: c.surface, borderRadius: 6, overflow: 'hidden' }}>
        {message.image?.kind ? <MessageClip item={message} tile size={{ width: edge, height: edge }}
          visible={active && visible.has(itemKey(item))} reduce={reduceMotion} gallery={gallery} sidePlay={false} />
          : <PhotoTile message={message} gallery={gallery} />}
      </View>;
    }
    const date = posted.format(message.createdAt);
    if (url) return <LinkRow message={message} url={url} date={date} />;
    const author = fileAuthor(peer, account.id, message);
    return <View style={[s.row, styles.item]}>
      <View style={s.fill}><AttachmentRow message={message} loadAttachment={loadAttachment}
        visible={active && visible.has(itemKey(item))} /></View>
      <View style={{ alignItems: 'flex-end', maxWidth: '36%', gap: 2 }}>
        {author && <Text numberOfLines={1} style={[s.note, { color: c.text }]}>{author}</Text>}
        <Text style={[s.note, { color: c.muted }]}>{date}</Text>
      </View>
    </View>;
  }
  return <View style={s.fill}>
    <Header mode={mode} peer={peer} page={page} back={back} />
    {missing && <Note>Message no longer available.</Note>}
    <View style={[s.fill, styles.page, { paddingHorizontal: gridInset }]} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {loading ? <ActivityIndicator color={c.muted} /> : edge > 0 &&
        <FlatList data={items} renderItem={render} keyExtractor={itemKey}
          initialNumToRender={9} windowSize={3} numColumns={grid ? 3 : 1}
          onViewableItemsChanged={onViewableItemsChanged}
          ItemSeparatorComponent={kind === 'links' ? LinkDivider : undefined}
          columnWrapperStyle={grid ? { gap } : undefined} contentContainerStyle={{ gap: kind === 'links' ? 0 : gap, paddingBottom: 16 }}
          onEndReached={more ? loadMore : undefined} onEndReachedThreshold={0.6}
          ListEmptyComponent={<Note>{page.empty}</Note>} />}
    </View>
  </View>;
}

const gap = 3;
const gridInset = 12;
const styles = StyleSheet.create({
  profileTitle: { width: '100%', alignSelf: 'center', alignItems: 'center', maxWidth: chatToolbar.contentWidth, marginTop: 6 },
  page: { width: '100%', maxWidth: chatToolbar.contentWidth, alignSelf: 'center' },
  category: { height: 38, gap: 16, paddingHorizontal: 12, borderRadius: 9, cursor: 'pointer' },
  item: { minHeight: 54, paddingHorizontal: 8, gap: 12, borderRadius: 8 },
  link: { paddingVertical: 10, cursor: 'pointer' },
  thumbnail: { width: 54, height: 54, borderRadius: 10, overflow: 'hidden' },
  letter: { fontSize: 23, fontWeight: '600' },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 74, marginRight: 8, opacity: 0.55 },
});
