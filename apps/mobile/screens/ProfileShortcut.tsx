import { Image } from 'expo-image';
import { Link, useFocusEffect, useRouter } from 'expo-router';
import { type ComponentProps, type ReactNode, useCallback, useRef, useState } from 'react';
import { I18nManager, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { avatarUri } from '../avatarUri';
import type { Person } from '../model';
import { lightHaptic } from './haptics';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, mediaControl, themedStyles } from './theme';
import { Avatar, useLiquidGlass } from './ui';

type Props = {
  contact?: Person;
  online: boolean;
  status?: string;
  beforeProfile: () => void;
  search?: () => void;
  children: ReactNode;
};

// Link.Trigger merges styles. Keep the pressed-state callback on the Pressable.
function Pill({ button, onPress, preview }: {
  preview?: boolean;
  button: ComponentProps<typeof Pressable>; onPress?: ComponentProps<typeof Pressable>['onPress'];
}) {
  const { base } = useStyles();
  const glass = useLiquidGlass();
  // Let the native preview lift the intact capsule. Fading the glass
  // first briefly reveals transcript text behind the name.
  return <Pressable {...button} onPress={onPress} style={({ pressed }) => pressed && !(preview && glass) && base.pressed} />;
}

function Portrait({ person, size }: { person: Person; size: number }) {
  const { base, color } = useStyles();
  return <View style={[base.center, { width: size, height: size, backgroundColor: color.background }]}>
    {person.photo
      ? <Image source={avatarUri(person.photo)} cachePolicy="memory" style={StyleSheet.absoluteFill} />
      : <Avatar person={person} size={Math.round(size * 0.8)} />}
  </View>;
}

export function ProfileShortcut({ contact, online, status, beforeProfile, search, children }: Props) {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { paddingLeft, paddingRight, paddingTop, bottom } = useScreen();
  const pill = useRef<React.ComponentRef<typeof View>>(null);
  const [preview, setPreview] = useState(false);
  const [dialogHeight, setDialogHeight] = useState<number>();
  const reduced = useReducedMotion();
  const { s, color } = useStyles();
  const dismiss = useCallback(() => {
    setPreview(false);
    setDialogHeight(undefined);
  }, []);
  useFocusEffect(useCallback(() => dismiss, [dismiss]));
  if (!contact) return <View accessibilityRole="header" accessibilityLabel="Unknown contact">{children}</View>;
  const href = { pathname: '/chat-info', params: { peer: contact.id } } as const;
  function open() {
    beforeProfile();
    // Measure at tap time. A tablet divider can move without a layout
    // change inside the header, and the capsule may still be settling.
    const rect = !reduced && Platform.OS === 'android' ? pill.current?.getBoundingClientRect() : undefined;
    if (rect?.width) {
      const center = I18nManager.isRTL ? rect.right - actionSize / 2 : rect.left + actionSize / 2;
      router.navigate({ ...href, params: { ...href.params, fromHeader: center, headerWidth: width } });
      return;
    }
    router.navigate(href);
  }
  const button: ComponentProps<typeof Pressable> = {
    accessibilityRole: 'button', accessibilityLabel: contact.name + (contact.bot ? ', bot' : ''),
    accessibilityValue: status ? { text: status } : online ? { text: 'Online' } : undefined,
    accessibilityLiveRegion: 'polite',
    accessibilityHint: contact.saved ? 'View saved media' : contact.group ? 'Group details' : 'View contact',
    accessibilityActions: !search || contact.deleted ? [] : [{ name: 'search', label: 'Search this chat' }],
    onAccessibilityAction: ({ nativeEvent }) => { if (nativeEvent.actionName === 'search') search?.(); },
    children,
  };
  if (contact.deleted) return <Pill button={button} onPress={open} />;
  // Android may resize only the dialog window for an open keyboard.
  const size = Math.max(64, Math.floor(Math.min(360, width - paddingLeft - paddingRight - 24,
    (dialogHeight ?? height) - paddingTop - bottom - 160)));
  if (Platform.OS === 'ios') return (
    <Link asChild href={href} onPress={beforeProfile}>
      <Link.Trigger><Pill button={button} preview /></Link.Trigger>
      <Link.Preview style={{ width: size, height: size }}>
        <Portrait person={contact} size={size} />
      </Link.Preview>
      <Link.Menu>
        <Link.MenuAction icon="info.circle" onPress={open}>Open Profile</Link.MenuAction>
        {search && <Link.MenuAction icon="magnifyingglass" onPress={search}>Search</Link.MenuAction>}
      </Link.Menu>
    </Link>
  );

  function choose(action: () => void) {
    dismiss();
    action();
  }
  return <>
    <Pressable ref={pill} {...button} onPress={open} android_ripple={{ foreground: true }}
      onLongPress={() => { lightHaptic(); setPreview(true); }} />
    {preview && <Modal transparent statusBarTranslucent navigationBarTranslucent
      animationType={reduced ? 'none' : 'fade'} onRequestClose={dismiss}>
      <Pressable accessible={false} style={s.scrim} onPress={dismiss} />
      <View pointerEvents="box-none" onLayout={e => setDialogHeight(e.nativeEvent.layout.height)}
        style={[s.frame, { paddingLeft, paddingRight, paddingTop, paddingBottom: bottom }]}>
        <View accessibilityViewIsModal onAccessibilityEscape={dismiss} style={s.panel}>
          <Pressable accessibilityRole="imagebutton" accessibilityLabel={contact.name} style={{ alignSelf: 'center' }}
            onPress={() => choose(open)}>
            <Portrait person={contact} size={size} />
          </Pressable>
          <Pressable accessibilityRole="button" style={s.row} android_ripple={{ foreground: true }}
            onPress={() => choose(open)}>
            <SymbolView name="person.crop.circle" tintColor={color.text} size={22} />
            <Text style={s.action}>Open Profile</Text>
          </Pressable>
          {search && <Pressable accessibilityRole="button" style={s.row} android_ripple={{ foreground: true }}
            onPress={() => choose(search)}>
            <SymbolView name="magnifyingglass" tintColor={color.text} size={22} />
            <Text style={s.action}>Search</Text>
          </Pressable>}
        </View>
      </View>
    </Modal>}
  </>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: mediaControl.fill },
  frame: { flex: 1, ...base.center },
  panel: { maxWidth: '96%', backgroundColor: color.surface, elevation: 8, borderRadius: 24, overflow: 'hidden', paddingBottom: 8 },
  row: { flexDirection: 'row', gap: 16, alignItems: 'center', minHeight: 52, paddingHorizontal: 20 },
  action: { color: color.text, fontSize: 16, flexShrink: 1 },
}));
