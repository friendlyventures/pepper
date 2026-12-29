import { requireNativeModule } from 'expo';
import { type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActionSheetIOS, BackHandler, Keyboard, Platform, TextInput, findNodeHandle, useWindowDimensions } from 'react-native';
import { showAlert } from '../showAlert';
import { KeyboardController, KeyboardEvents } from 'react-native-keyboard-controller';
import Animated, { Easing, FadeIn, type DerivedValue, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useChat } from '../chatContext';
import { PhotoPresentation } from '../MessagePhoto';
import { attachmentHeights } from '../conversationLayout';
import { attachmentLimit, type DraftMedia, fullDraft, prepareAttachments } from '../draftMedia';
import { mediaQualityFor, normalizeMediaQuality } from '../mediaQuality';
import { releaseDraftSource } from '../mobileMediaExport';
import { changePickQuality, type PickSlot, type PreparedPick, type QualityChoice, readyToSend, togglePickMotion, updatePick } from '../pickerSelection';
import { type TrayAction, type PickEvent, PhotoTray } from './PhotoTray';
import { useScreen } from './Screen';
import { CallCover } from './CallMenu';
import { useImagePaste } from './useImagePaste';

const slide = { duration: 300, easing: Easing.bezier(0.34, 0.72, 0.45, 1) };
const keyboardSizes = new Map<string, number>();
const actions = requireNativeModule<{
  resumeComposer: (tag: number) => Promise<boolean>;
  preparePhotoKeyboard: (videos: boolean) => Promise<void>;
}>('PepperActions');
type Input = RefObject<React.ComponentRef<typeof TextInput> | null>;

// A first tap on + can precede the first keyboard measurement for this layout.
function initialHeight(width: number, height: number, bottom: number, rail: boolean, fold: boolean) {
  if (Platform.OS === 'android') return 0; // Inline tray follows the current window below.
  if (rail) return 304;
  if (fold) return width > height ? 264 : 350;
  // On iPad the keyboard spans the window, even with a narrow chat pane.
  // Allow for the native strip, actions and safe area before the first swap.
  if (Platform.OS === 'ios' && Platform.isPad) return Math.min(320, Math.round(height * 0.48));
  if (width > height) return 208;
  if (!bottom) return 260;
  return width >= 420 ? 345 : 335;
}

export function usePhotoDraft(input: Input, enabled: boolean, bottom: number, keyboard: DerivedValue<number>,
  attach?: (kind: TrayAction) => void, botPhotoRevision?: string, gifEnabled = false) {
  const { canSendVideos, canSendLargeFiles, photoQuality, videoQuality } = useChat();
  const defaults = { photoQuality: normalizeMediaQuality(photoQuality), videoQuality: normalizeMediaQuality(videoQuality) };
  const singlePhoto = !!botPhotoRevision;
  const videos = !!canSendVideos && !singlePhoto;
  const limit = singlePhoto ? 1 : attachmentLimit;
  function showLimit() {
    if (singlePhoto) showAlert('Choose one photo', 'You can send one still photo at a time to this bot.');
    else showAlert('Up to six attachments', fullDraft);
  }
  const [slots, renderSlots] = useState<PickSlot[]>([]);
  // Keep consecutive native events coherent even when React batches renders.
  const staged = useRef<PickSlot[]>(slots);
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      for (const slot of staged.current) if (slot.image) releaseDraftSource(slot.source);
    };
  }, []);
  function setSlots(next: PickSlot[]) {
    for (const old of staged.current) {
      if (old.image && old.source && !next.some(slot => slot.image && slot.source?.id === old.source?.id)) {
        releaseDraftSource(old.source);
      }
    }
    staged.current = next;
    renderSlots(next);
  }
  const sequence = useRef(0);
  const [panel, setPanel] = useState<{ size: number; layout: string; swap: boolean; editor?: number; session: number; camera: boolean }>();
  const [removed, setRemoved] = useState<string[]>([]);
  const [previewing, showPreview] = useState(false);
  const [returning, setReturning] = useState(false);
  const [reset, setReset] = useState(0);
  const photos = slots.filter((slot): slot is PreparedPick => !!slot.image);
  const pending = photos.length !== slots.length;
  const closing = returning && !pending && !previewing;
  const { height: windowHeight, width } = useWindowDimensions();
  const { vertical, fold } = useScreen();
  const layout = `${width}x${windowHeight}`;
  // Animate the position (closed, keyboard, expanded), not a pixel height
  // from the original orientation. Resize without reopening the picker.
  const tray = useSharedValue(0);
  const { regular, expanded } = attachmentHeights(windowHeight, layout, panel);
  const trayHeight = useDerivedValue(() => tray.value <= 1
    ? bottom + (regular - bottom) * tray.value
    : regular + (expanded - regular) * (tray.value - 1));
  // Keep the grid at least keyboard-sized during the editor handoff. Once
  // expanded, the system picker adds its own Photos and Albums header.
  const gridStyle = useAnimatedStyle(() => ({ height: Math.max(regular, trayHeight.value) }));
  const resizeGrid = useCallback((open: boolean) => {
    if (!closing) tray.set(withTiming(open ? 2 : 1, slide));
  }, [closing, tray]);
  const rise = useSharedValue(-1);
  const held = useSharedValue(0);
  const restoreInput = useRef(false);
  const lifting = panel?.editor !== undefined && !panel.swap;
  const height = useDerivedValue(() => {
    if (held.value > 0) return held.value;
    if (lifting && rise.value >= 0) return Math.max(bottom, rise.value);
    return Math.max(bottom, -keyboard.value, trayHeight.value);
  });

  // The UIKit picker and the editor are both first responders. Keep the
  // strip at the measured return position while either is out of the way.
  function setPreviewing(visible: boolean) {
    if (visible) {
      restoreInput.current = !panel && !!input.current?.isFocused() && (Keyboard.isVisible() || -keyboard.get() >= 180);
      if ((panel && Platform.OS === 'ios') || restoreInput.current) held.set(height.get());
      if (restoreInput.current) input.current?.blur();
    }
    showPreview(visible);
  }
  useLayoutEffect(() => {
    if (previewing || !held.get()) return;
    const release = () => held.set(0);
    // A hardware keyboard or lost focus can suppress the show event.
    const fallback = setTimeout(release, 600);
    const listener = KeyboardEvents.addListener('keyboardDidShow', release);
    const restore = restoreInput.current && enabled && !panel;
    restoreInput.current = false;
    const frame = restore ? requestAnimationFrame(() => {
      input.current?.focus();
      const tag = findNodeHandle(input.current);
      if (Platform.OS === 'android' && tag != null) void actions.resumeComposer(tag);
    }) : undefined;
    return () => {
      clearTimeout(fallback);
      listener.remove();
      if (frame != null) cancelAnimationFrame(frame);
    };
  }, [previewing, held, input, enabled, panel]);
  const inset = useAnimatedStyle(() => {
    // Keep the tray flush with the keyboard. Open the gap above both with
    // the same travel, including interactive drags and the first tray lift.
    const gap = Platform.OS === 'ios' ? 10 * Math.min(1, (height.value - bottom) / 180) : 0;
    return { height: height.value, marginTop: gap - bottom };
  });

  useEffect(() => {
    if (!enabled || Platform.OS !== 'ios') return;
    const timer = setTimeout(() => { void actions.preparePhotoKeyboard(videos); }, 500);
    return () => clearTimeout(timer);
  }, [enabled, videos]);

  useEffect(() => {
    // The custom input view reports its own height too. Only remember a
    // measurement from the system keyboard (including its suggestions).
    if (panel && Platform.OS === 'ios') return;
    const subscription = KeyboardEvents.addListener('keyboardDidShow', event => {
      if (event.height >= 180) keyboardSizes.set(layout, event.height);
    });
    return () => subscription.remove();
  }, [layout, panel]);

  function append(images: DraftMedia[], error?: string) {
    if (!enabled || !live.current || staged.current.some(slot => slot.image && slot.asFile)) {
      images.forEach(image => releaseDraftSource(image.source));
      return;
    }
    if (singlePhoto && (error || staged.current.length + images.length > limit || images.some(image => image.kind))) {
      images.forEach(image => releaseDraftSource(image.source));
      showLimit();
      return;
    }
    const { added, rejected, warning } = prepareAttachments(images, videos, staged.current.length, error);
    rejected.forEach(releaseDraftSource);
    if (added.length) setSlots(staged.current.concat(added.map(item => ({
      ...item, quality: item.source && mediaQualityFor(item.source, defaults), botPhotoRevision, id: 'paste-' + ++sequence.current,
    }))));
    if (warning) showAlert(added.length ? 'Some attachments couldn’t be added' : 'Couldn’t add attachment', warning);
  }
  const original = !!photos[0]?.asFile;
  const viewingPhoto = useContext(PhotoPresentation)?.viewing;
  const dismissCall = useContext(CallCover);
  useImagePaste(input, enabled && !original && !viewingPhoto && !dismissCall, append);

  const onAttach = attach ? (kind: TrayAction) => {
    if (staged.current.length || (kind === 'gif' && !gifEnabled)) return;
    setPanel(undefined);
    attach(kind);
    // The Android picker can leave the editor focused with the IME hidden.
    if (kind === 'gif' && Platform.OS === 'android') {
      const tag = findNodeHandle(input.current);
      if (tag != null) void actions.resumeComposer(tag);
    }
  } : undefined;
  function open() {
    if (staged.current.length >= limit) {
      showLimit();
      return;
    }
    // Before iOS 17 the full-screen system library has no inline camera tile.
    // Keep Camera available when adding to an existing photo or video draft.
    if (Platform.OS === 'ios' && parseInt(Platform.Version, 10) < 17) {
      const options = ['Camera', videos ? 'Photos & videos' : 'Photos'];
      const choices: [string, TrayAction][] = [];
      if (!staged.current.length && onAttach) {
        if (gifEnabled) choices.push(['GIF', 'gif']);
        choices.push(['Attach file', 'file'], ['Record voice message', 'voice'], ['Share location', 'location']);
      }
      options.push(...choices.map(([label]) => label));
      ActionSheetIOS.showActionSheetWithOptions({ options: [...options, 'Cancel'], cancelButtonIndex: options.length }, choice => {
        if (choice === options.length) return;
        if (choice === 0 || choice === 1) openPhotos(choice === 0);
        else onAttach?.(choices[choice - 2][1]);
      });
      return;
    }
    openPhotos();
  }
  function openPhotos(camera = false) {
    const current = -keyboard.value;
    const swap = current >= 180;
    const size = swap ? current : keyboardSizes.get(layout) ?? initialHeight(width, windowHeight, bottom, vertical, !!fold);
    const editor = Platform.OS === 'ios' ? findNodeHandle(input.current) : undefined;
    if (editor === null) return;
    if (editor !== undefined && !swap) rise.set(bottom);
    setRemoved([]);
    setPanel({ size, layout, swap, editor, session: ++sequence.current, camera });
    setReturning(false);
  }

  // Android commits the tray before dismissing the keyboard. Keep the inset constant
  // during the swap, or animate just once from the bottom safe area.
  useLayoutEffect(() => {
    if (Platform.OS === 'ios') return;
    if (!panel) {
      tray.set(0);
      return;
    }
    if (closing) {
      if (tray.get() > 1) tray.set(withTiming(1, slide));
      return;
    }
    if (panel.swap) tray.set(1);
    else {
      tray.set(0);
      tray.set(withTiming(1, slide));
    }
    if (panel.swap || input.current?.isFocused()) void KeyboardController.dismiss({ animated: false });
  }, [panel, closing, input, tray]);

  const close = useCallback(() => {
    setReturning(true);
  }, []);

  // Close always returns to typing. Install the listener before the native
  // keyboard can appear synchronously, even if the editor was initially idle.
  useEffect(() => {
    if (!closing) return;
    const tag = findNodeHandle(input.current);
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      setPanel(undefined);
      setReturning(false);
    };
    if (Platform.OS === 'ios') {
      // Transfer focus before removing the picker's input controller.
      if (tag == null) finish();
      else void actions.resumeComposer(tag).then(finish, finish);
      return () => { cancelled = true; };
    }
    // Hardware keyboards may suppress the software keyboard altogether.
    const fallback = setTimeout(() => {
      tray.set(withTiming(0, slide, done => { if (done) scheduleOnRN(finish); }));
    }, 500);
    const shown = () => {
      clearTimeout(fallback);
      tray.set(0);
      finish();
    };
    const listener = KeyboardEvents.addListener('keyboardDidShow', shown);
    let frame: number | undefined;
    if (input.current?.isFocused() && Keyboard.isVisible()) shown();
    else {
      // The native closing prop yields embedded picker focus before we request the IME.
      frame = requestAnimationFrame(() => {
        input.current?.focus();
        if (tag != null) void actions.resumeComposer(tag);
      });
    }
    return () => {
      cancelled = true;
      if (frame != null) cancelAnimationFrame(frame);
      listener.remove();
      clearTimeout(fallback);
    };
  }, [closing, input, tray]);

  const active = !!panel && !closing;
  if (!enabled && panel) {
    if (pending) renderSlots(photos);
    showPreview(false);
    setPanel(undefined);
    setReturning(false);
  }
  useEffect(() => {
    if (!active) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => back.remove();
  }, [active, close]);

  useLayoutEffect(() => {
    if (!enabled) staged.current = slots;
  }, [enabled, slots]);

  function resigned() {
    // Native normally waits for outstanding items. Discard only unresolved
    // slots if the OS tears down its keyboard early (e.g. forced dismissal).
    if (staged.current.some(slot => !slot.image)) {
      setSlots(staged.current.filter(slot => slot.image));
      showAlert('Couldn’t finish preparing attachments', 'Select the missing items again.');
    }
    setPanel(undefined);
    setReturning(false);
  }
  function remove(id: string) {
    const slot = staged.current.find(item => item.id === id);
    if (!slot) return;
    if (panel && slot.session === panel.session) setRemoved(ids => [...ids, id]);
    setSlots(staged.current.filter(item => item.id !== id));
  }

  function failedPick(reason?: string) {
    if (!onAttach || singlePhoto || staged.current.length) {
      showAlert('Couldn’t add attachment', reason);
      return;
    }
    // A failed conversion doesn't grant consent to send unprocessed bytes.
    // Ask for a fresh selection and leave it in the composer for review.
    const limit = canSendLargeFiles ? '4 GB' : '4 MiB';
    showAlert('Couldn’t prepare this media',
      `You can choose a file up to ${limit}. Originals can include location, sound and camera details.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Choose file', onPress: () => { if (live.current) onAttach('file'); } },
      ]);
  }

  function pick(event: PickEvent) {
    if (!panel || closing || !live.current || staged.current.some(slot => slot.image && slot.asFile)) {
      if (event.state === 'selected') releaseDraftSource(event.photo.source);
      return;
    }
    const { session } = panel;
    const { id } = event;
    const current = staged.current;
    if (event.state === 'picking') {
      if (current.some(item => item.id === id)) return;
      if (current.length >= limit) {
        setRemoved(ids => [...ids, event.id]);
        showLimit();
      } else setSlots([...current, { id: event.id, session, botPhotoRevision, defaults }]);
      return;
    }
    const slot = current.find(item => item.id === id && item.session === session);
    if ((id && !slot) || (slot?.image && event.state === 'selected')) {
      if (event.state === 'selected' && (!slot?.image || slot.source?.id !== event.photo.source?.id)) releaseDraftSource(event.photo.source);
      return;
    }
    if (event.state === 'removed') {
      setSlots(current.filter(item => item.id !== id));
    } else if (event.state === 'thumbnail') {
      setSlots(updatePick(current, event.id, { uri: event.uri }));
    } else if (event.state === 'selected') {
      if (singlePhoto && event.photo.kind) {
        releaseDraftSource(event.photo.source);
        remove(event.id);
        showLimit();
        return;
      }
      const { added, rejected, warning } = prepareAttachments([event.photo], videos, current.length - 1);
      rejected.forEach(releaseDraftSource);
      if (added.length) setSlots(updatePick(current, event.id, added[0]));
      else {
        remove(event.id);
        failedPick(warning);
      }
    } else {
      if (id) remove(id);
      failedPick(singlePhoto ? 'Try another photo.' : event.state === 'videoError' ?
        'Choose an H.264 MP4 up to 4 MB.' : 'Try another photo or video.');
    }
  }

  function changeQuality(ids: string[], choice: QualityChoice) {
    if (!live.current || staged.current !== slots) return;
    if (choice === 'original' && (singlePhoto || !canSendLargeFiles || staged.current.length !== 1)) return;
    const next = changePickQuality(staged.current, ids, choice);
    setSlots(next);
    if (panel && next.some(slot => slot.image && slot.asFile)) close();
  }

  function toggleMotion(pick: PreparedPick) {
    if (!live.current || staged.current !== slots || singlePhoto) return;
    setSlots(togglePickMotion(slots, pick));
  }

  function clear() {
    if (panel) {
      setRemoved(ids => [...ids, ...staged.current.filter(s => s.session === panel.session).map(s => s.id)]);
      close();
    }
    if (staged.current.length) {
      // The send flight takes over from the thumbnail at its measured size.
      setReset(value => value + 1);
      setSlots([]);
    }
  }

  function focus() {
    if (panel && Platform.OS === 'android' && !previewing) close();
  }
  function renderTray() {
    if (!panel || !enabled) return null;
    const props = {
      capacity: limit - slots.filter(slot => slot.session !== panel.session).length,
      count: slots.length, limit, videos, gifEnabled, removed, previewing, closing, onDone: close,
    };
    if (panel.editor !== undefined) {
      const keyboard = { editor: panel.editor, height: panel.size, camera: panel.camera };
      return <PhotoTray {...props} onPick={pick} onAttach={onAttach} onClose={resigned} keyboard={keyboard} rise={rise} />;
    }
    return (
      <Animated.View entering={panel.swap ? undefined : FadeIn.duration(200)} style={gridStyle}
        pointerEvents={returning ? 'none' : 'auto'}>
        <PhotoTray {...props} onPick={pick} onAttach={onAttach} onClose={close} bottomInset={bottom} onGridExpanded={resizeGrid} />
      </Animated.View>
    );
  }
  return {
    slots, photos, remove, clear, reset, pending, previewing, setPreviewing, changeQuality, toggleMotion, original,
    canSubmit: () => live.current && !previewing && readyToSend(staged.current, slots),
    // Keep the same session until the keyboard handoff has unmounted its grid.
    inset, active, focus, toggle: panel ? close : open,
    tray: renderTray(),
  };
}
