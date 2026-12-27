import { useRouter } from 'expo-router';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { useChat } from '../chatContext';
import { MemberPresence } from '../MemberPresence';
import type { MentionChoice } from '../mentions';
import type { Person } from '../model';
import { conversationHeaderInset } from './ConversationHeader';
import { useScreen } from './Screen';
import { actionSize, mediaControl, themedStyles } from './theme';
import { Avatar, ControlSurface, IconButton, noScrollIndicators } from './ui';

const enter = FadeInDown.duration(155).withInitialValues({ opacity: 0, transform: [{ translateY: 10 }] });
const exit = FadeOut.duration(100);

export function MentionPicker({ choices, choose, dismiss, bottom, left, right }: {
  choices: MentionChoice[]; choose: (choice: MentionChoice) => void; dismiss: () => void;
  bottom: number; left: number; right: number;
}) {
  const { s, base, color } = useStyles();
  const reduced = useReducedMotion();
  return <View pointerEvents="box-none" style={[s.bounds, { left, right, bottom }]}>
    <Animated.View testID="mention-picker" style={s.panel} entering={reduced ? undefined : enter}
      exiting={reduced ? undefined : exit} onAccessibilityEscape={dismiss}>
      <ControlSurface radius={20} fallback={color.panel} />
      <ScrollView {...noScrollIndicators} scrollsToTop={false} keyboardShouldPersistTaps="always"
        keyboardDismissMode="none" style={s.clip}>
        {choices.map(choice => {
          const person = choice.kind === 'person' ? choice.person : undefined;
          return <Pressable key={person?.id ?? '@gif'} testID={person ? 'mention-person' : 'mention-gif'}
            accessibilityRole="button" accessibilityLabel={person ? person.name + (person.bot ? ', bot' : '') : 'GIF Search, @gif'}
            onPress={() => choose(choice)} style={({ pressed }) => [s.row, pressed && s.pressed]}>
            {person ? <Avatar person={person} size={32} /> :
              <View style={s.gif}><Text style={s.gifText} maxFontSizeMultiplier={1.2}>GIF</Text></View>}
            <Text numberOfLines={1} style={s.name}>{person?.name ?? 'GIF Search'}</Text>
            {!person && <Text style={base.note}>@gif</Text>}
          </Pressable>;
        })}
      </ScrollView>
    </Animated.View>
  </View>;
}

export function MentionProfile({ person, close, beforeProfile, groupId }: {
  person: Person; close: () => void; beforeProfile: () => void; groupId?: string;
}) {
  const { s, base, color } = useStyles();
  const { account, contacts } = useChat();
  const router = useRouter();
  const { paddingLeft, paddingRight, paddingTop, bottom } = useScreen();
  const reduced = useReducedMotion();
  // Keep the group context so the profile rechecks the current roster.
  const direct = contacts.find(p => p.id === person.id && !p.group && !p.saved && !p.deleted);
  const me = person.id === account.id;
  function open() {
    close();
    beforeProfile();
    router.push({ pathname: '/chat-info', params: { peer: person.id, groupId } });
  }
  return <Modal transparent statusBarTranslucent navigationBarTranslucent
    animationType={reduced ? 'none' : 'fade'} onRequestClose={close}>
    <Pressable accessible={false} style={s.scrim} onPress={close} />
    <View pointerEvents="box-none" style={[s.frame, { paddingLeft, paddingRight, paddingTop, paddingBottom: bottom }]}>
      <View style={s.profile} testID="mention-profile" accessibilityViewIsModal onAccessibilityEscape={close}>
        <ControlSurface radius={26} fallback={color.panel} />
        <ScrollView {...noScrollIndicators} contentContainerStyle={s.details} keyboardShouldPersistTaps="always">
          <Avatar person={me ? account : person} size={88} />
          <Text style={[base.title, s.title]}>{person.name}</Text>
          {me ? <Text style={base.note}>You</Text> : <MemberPresence person={person} colors={color} />}
          {person.bot && <Text style={base.note}>Run by {person.bot.operator} · Sees mentions, replies and reactions to its posts</Text>}
          {!me && (groupId || direct) && <Pressable accessibilityRole="button" onPress={open}
            style={({ pressed }) => [s.open, pressed && base.pressed]}>
            <Text style={s.action}>Open Profile</Text>
          </Pressable>}
        </ScrollView>
        <View style={s.close}><IconButton testID="mention-close" compact name="xmark" label="Close" onPress={close} /></View>
      </View>
    </View>
  </Modal>;
}

const useStyles = themedStyles(({ color, base }) => StyleSheet.create({
  bounds: { position: 'absolute', top: conversationHeaderInset, justifyContent: 'flex-end', alignItems: 'center', zIndex: 1 },
  panel: { width: '100%', maxWidth: 480, maxHeight: actionSize * 3.5 + 8, flexShrink: 1,
    boxShadow: `0 3px 14px ${color.onlineRing}24`, borderRadius: 20, padding: 4 },
  clip: { borderRadius: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: actionSize, paddingHorizontal: 8, borderRadius: 16 },
  pressed: { backgroundColor: color.primary + '20' },
  name: { fontSize: 15, color: color.text, fontWeight: '500', flexShrink: 1 },
  gif: { ...base.center, width: 32, height: 32, borderRadius: 16, backgroundColor: color.primary },
  gifText: { color: color.onPrimary, fontWeight: '800', fontSize: 12 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: mediaControl.fill },
  frame: { flex: 1, ...base.center },
  profile: { maxHeight: '95%', maxWidth: 300, width: '90%' },
  details: { alignItems: 'center', paddingTop: 26, paddingBottom: 22, paddingHorizontal: 16, gap: 5 },
  close: { position: 'absolute', right: 6, top: 6 },
  title: { textAlign: 'center', marginTop: 7 },
  open: { marginTop: 10, minHeight: actionSize, ...base.center, paddingHorizontal: 16 },
  action: { color: color.primary, fontSize: 16, fontWeight: '600' },
}));
