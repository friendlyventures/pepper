import { router } from 'expo-router';
import { type ReactNode, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { AppState, FlatList, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../showAlert';

import { prepareAttachments } from '../draftMedia';
import type { Device, Person } from '../model';
import { clearShareTargets, finishShare, routeShare, type SharedItem, shares, shareScope, shareTargets, syncShareTargets } from '../shares';
import { deferAutomaticUpdate } from '../updateLifecycle';
import type { useMailbox } from '../useMailbox';
import { DraftAttachment } from './AttachmentRow';
import { sendHaptic } from './haptics';
import { Sheet } from './Screen';
import { mediaControl, themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';

type Mailbox = ReturnType<typeof useMailbox>;

export function useUnpairedSharing(unpaired: boolean) {
  useEffect(() => {
    if (!shares || !unpaired) return;
    let live = true;
    const discard = async () => {
      const item = await shares?.pendingShare().catch(() => null);
      if (!live) return;
      if (item) {
        showAlert('Sign in to Pepper', 'Once signed in, share the item again.');
        void finishShare(item).catch(() => {});
      }
      void clearShareTargets();
    };
    const subscription = shares.addListener('onShare', discard);
    void discard();
    return () => { live = false; subscription.remove(); };
  }, [unpaired]);
}

// Android presents a separate review so that sharing into an open chat
// cannot replace the current draft. Only the iOS extension can confirm.
export function ShareSheet({ book, device, children }: {
  book: Mailbox; device: Device; children?: (reviewing: boolean) => ReactNode;
}) {
  const [review, setReview] = useState<SharedItem>();
  const { setBusy, contacts, messages, botUI } = book;
  const publish = useEffectEvent(() => syncShareTargets(device, book));
  useEffect(() => { publish(); }, [device, contacts, messages, botUI]);
  useEffect(() => {
    if (!review) return;
    setBusy(true);
    return () => setBusy(false);
  }, [review, setBusy]);

  const receive = useEffectEvent((item: SharedItem) => {
    deferAutomaticUpdate();
    const route = routeShare(item, device, book.contacts, Platform.OS, book.botUI);
    if (route.action === 'open') {
      router.navigate({ pathname: '/conversation', params: { peer: route.peer, shareVisit: item.id } });
      return false;
    }
    if (route.action === 'send') {
      try {
        book.sendShare(item.id, route.peer, item.text ?? '', item.media ?? [], route.file);
        return false;
      } catch {
        // Leave the confirmed item in native storage until retried or cancelled.
        showAlert('Couldn’t queue this share', 'Review the message and try sending again.');
      }
    }
    // A general Android share need not have a shortcut's account binding.
    setReview({ ...item, peer: route.peer, accountId: shareScope(device), file: route.file });
    return true;
  });

  // Listen before draining. A share can arrive on cold launch, while the
  // extension finishes in another scene, or during a foreground transition.
  useEffect(() => {
    if (!shares || review) return;
    let live = true;
    let running = false;
    let again = false;
    async function drain() {
      if (!shares || !live) return;
      if (running) { again = true; return; }
      running = true;
      try {
        while (live) {
          again = false;
          const item = await shares.pendingShare();
          if (!live) return;
          if (!item) {
            if (again) continue;
            break;
          }
          try {
            if (receive(item)) { live = false; return; }
          } catch (error) {
            showAlert('Couldn’t share', error instanceof Error ? error.message : 'Please try again.');
          }
          await finishShare(item);
        }
      } catch {
        // Native storage can be locked. Retry on the next foreground.
      } finally {
        running = false;
      }
    }
    const subscription = shares.addListener('onShare', () => {
      deferAutomaticUpdate();
      void drain();
    });
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') { publish(); void drain(); }
    });
    void drain();
    return () => { live = false; subscription.remove(); foreground.remove(); };
  }, [review, device]);

  const scope = shareScope(device);
  useEffect(() => {
    if (review && review.accountId !== scope) {
      void finishShare(review).catch(() => {}).then(() => setReview(undefined));
    }
  }, [review, scope]);

  if (book.account.id !== device.account.id) return null;
  const current = review?.accountId === scope ? review : undefined;
  return <>
    {children?.(!!current)}
    {current && <Review key={current.id} item={current} book={book} onClose={() => setReview(undefined)} />}
  </>;
}

function Review({ item, book, onClose }: { item: SharedItem; book: Mailbox; onClose: () => void }) {
  const { base, color, s } = useStyles();
  const [peer, select] = useState(item.peer);
  const [query, filter] = useState('');
  const [text, edit] = useState(item.text ?? '');
  const [done, finish] = useState(false);
  const [closing, setClosing] = useState(false);
  const { contacts, messages, account, canSendVideos, botUI } = book;
  const [openedAt] = useState(Date.now);
  const peers = useMemo(() => {
    const byId = new Map(contacts.map(person => [person.id, person]));
    return shareTargets({ contacts, messages, account, botUI }, openedAt).map(target => byId.get(target.id)!);
  }, [contacts, messages, account, botUI, openedAt]);
  const selected = peers.find(p => p.id === peer);
  const { added, warning } = useMemo(() => prepareAttachments(item.media ?? [], !!canSendVideos, 0), [item, canSendVideos]);
  const error = warning || (item.file && !book.sendAttachment ? 'Update your node to send files.'
    : item.file?.localFileId && !book.canSendLargeFiles ? 'Update the app and your node to send files over 4 MiB.'
    : added.length && !book.canSendImages ? 'Update your node to share photos.' : '');
  const disabled = closing || done || !!error || !selected || (!item.file && !added.length && !text.trim());

  function close() {
    if (closing) return;
    setClosing(true);
    void finishShare(item).then(onClose).catch(() => {
      setClosing(false);
      showAlert('Couldn’t close this share', 'Please try closing it again.');
    });
  }

  function send() {
    if (disabled || !selected) return;
    try {
      book.sendShare(item.id, selected.id, text, added.map(file => file.image), item.file);
      if (Platform.OS === 'android') sendHaptic();
      finish(true);
      close();
    } catch (failure) {
      showAlert('Couldn’t share', failure instanceof Error ? failure.message : 'Try again.');
    }
  }

  function row(person: Person, action: () => void) {
    return <Pressable accessibilityRole="button" style={s.row} onPress={action} android_ripple={{ color: color.selection }}>
      <Avatar person={person} size={44} />
      <Text style={[base.title, { flex: 1 }]} numberOfLines={2}>{person.name}</Text>
      {selected && <Text style={s.change}>Change</Text>}
    </Pressable>;
  }

  return <Sheet title={selected ? 'Share' : 'Share with'} close={close} pending={closing}>
    {selected ? <>
      {row(selected, () => select(undefined))}
      <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        {item.file && <DraftAttachment attachment={item.file} />}
        {!!added.length && <ScrollView horizontal {...noScrollIndicators} contentContainerStyle={s.images}>
          {added.map(({ image, uri }, index) => <View key={index}>
            <Image accessibilityLabel={image.kind === 'gif' ? 'GIF' : image.kind ? 'Video' : 'Photo'}
              style={s.image} source={{ uri }} />
            {image.kind && <Text style={s.badge}>{image.kind === 'gif' ? 'GIF' : 'Video'}</Text>}
          </View>)}
        </ScrollView>}
        {!!error && <Text style={{ color: color.error }}>{error}</Text>}
        <View style={s.compose}>
          <TextInput {...noScrollIndicators} accessibilityLabel="Message" placeholder="Message" placeholderTextColor={color.muted}
            style={s.input} multiline value={text} onChangeText={edit} />
          <IconButton label="Send" name="arrow.up" filled onPress={send} disabled={disabled} testID="share-send" />
        </View>
      </ScrollView>
    </> : <>
      <TextInput accessibilityLabel="Search chats" style={s.search} value={query} onChangeText={filter}
        placeholder="Search" placeholderTextColor={color.muted} />
      <FlatList {...noScrollIndicators} keyboardShouldPersistTaps="handled" keyExtractor={person => person.id}
        data={peers.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase()))}
        renderItem={({ item }) => row(item, () => select(item.id))}
        ListEmptyComponent={<Text style={[base.copy, s.content]}>{peers.length ? 'No matching chats' : 'Add a contact or start a group to share.'}</Text>} />
    </>}
  </Sheet>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  change: { color: color.primary, fontWeight: '600' },
  search: { margin: 12, paddingHorizontal: 18, minHeight: 48, borderRadius: 24, backgroundColor: color.surface, color: color.text, fontSize: 16 },
  content: { padding: 16, gap: 14 },
  compose: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, flex: 1, backgroundColor: color.surface, color: color.text, borderRadius: 22, fontSize: 16 },
  images: { gap: 8 },
  image: { width: 160, height: 160, borderRadius: 16 },
  badge: { position: 'absolute', left: 8, bottom: 8, padding: 4, borderRadius: 6, color: mediaControl.ink, backgroundColor: mediaControl.fill },
}));
