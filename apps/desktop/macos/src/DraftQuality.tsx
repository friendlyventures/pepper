import React, { useContext, useImperativeHandle, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';

import { mediaUri, type ChatImage } from '../../../mobile/model';
import type { MediaQuality } from '../../../mobile/mediaQuality';
import { desktopQualityEditor, desktopQualityLayout as g, type DesktopMediaItem } from '../../shared/desktopMedia';
import { ClipSurface } from './Clips';
import { macDraftVideoUri, macMediaPoster } from './mediaExports';
import { focusMacControl, Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

export type QualityRequest = {
  peer: string;
  images: ChatImage[];
  items: readonly DesktopMediaItem[];
  item: DesktopMediaItem;
};

export type QualityChoice = { quality: MediaQuality; all: boolean } | 'original';

// The sheet lives above the entire window, including the sidebar. Only apply
// an edit after confirmation, against the attachment that opened this sheet.
export function DraftQuality({ request, close, dismiss }: {
  request: QualityRequest;
  close: (choice?: QualityChoice) => void;
  dismiss: React.Ref<() => void>;
}) {
  const c = useColors();
  const titleBar = useContext(TitleBarHeight);
  const { items, item, images } = request;
  const photo = images[item.index];
  const [selected, select] = useState(item.quality);
  const [applyAll, setApplyAll] = useState(false);
  const { rows, canApplyAll, all, count, canConfirm } = desktopQualityEditor(items, images, item.id, applyAll, selected);
  const [warning, warn] = useState(false);
  const [playing, play] = useState<boolean>();
  const cancel = () => warning ? warn(false) : close();
  useImperativeHandle(dismiss, () => cancel);
  const [failed, fail] = useState(false);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const video = photo?.kind === 'video' && macDraftVideoUri(photo);
  const original = images.length === 1 && item.originalAvailable;
  const split = bounds.width >= g.splitWidth;
  const width = Math.min(g.width, Math.max(0, bounds.width - 24));
  const height = Math.max(0, bounds.height - titleBar - 24);
  // Keep the preview visible even at the minimum window height. Scroll just
  // the choices, leaving the confirmation and scope controls in reach.
  const chrome = g.padding * 2 + g.button + 12 + (original ? 44 : canApplyAll ? g.scopeHeight : 0);
  const listHeight = Math.max(g.row, height - chrome - (split ? 0 : g.gap + 80));
  const panel = chrome + Math.min(listHeight, Math.max(1, rows.length) * g.row);
  const previewHeight = split ? height : height - panel - g.gap;
  const previewWidth = split ? bounds.width - width - g.gap - 32 : bounds.width - 24;
  const ratio = item.width / item.height;
  const fitWidth = Math.min(previewWidth, previewHeight * ratio);
  const canPlay = !!video && !failed && fitWidth >= 42 && !warning;
  const title = all ? 'Media quality' : photo.kind === 'video' ? 'Video quality' : 'Photo quality';
  const choice = canConfirm ? { quality: selected, all } : undefined;
  const options = useRef<ScrollView>(null);
  const buttons = useRef<(View | null)[]>([]);
  const done = rows.length + 1;
  const secondary = done + 1;
  const toggle = secondary + 1;
  const focus = (index: number) => {
    if (!warning && index > 0 && index <= rows.length && rows.length * g.row > listHeight) {
      options.current?.scrollTo({ y: Math.max(0, (index - 0.5) * g.row - listHeight / 2), animated: false });
    }
    focusMacControl(buttons.current[index]);
  };
  const initial = rows.length ? Math.max(1, rows.findIndex(row => row.quality === selected) + 1) : 0;
  // Match the desktop radio group. Tab moves between controls, arrows
  // change the checked row and Return confirms the current selection.
  const stops = warning ? [0, 1] : [0, ...(initial ? [initial] : []), ...(canApplyAll ? [secondary] : []),
    ...(choice ? [done] : []), ...(original ? [secondary] : []), ...(canPlay ? [toggle] : [])];
  function keyboard(index: number): Pick<ViewProps, 'keyDownEvents' | 'onKeyDown'> & { ref: React.Ref<View> } {
    return {
      ref: node => { buttons.current[index] = node; },
      keyDownEvents: [{ key: 'Tab' }, { key: 'Tab', shiftKey: true }, { key: 'ArrowUp' }, { key: 'ArrowDown' },
        { key: 'ArrowLeft' }, { key: 'ArrowRight' }, { key: ' ' }, { key: 'Enter' }],
      onKeyDown: e => {
        const event = e.nativeEvent;
        const inRows = !warning && index >= 1 && index <= rows.length;
        if (event.key === 'Enter' && (inRows || (canApplyAll && index === secondary))) {
          e.preventDefault();
          if (choice) close(choice);
          return;
        }
        if (event.key === 'Tab') {
          const at = stops.indexOf(inRows ? initial : index);
          focus(stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]);
        }
        if (inRows && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
          const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
          const next = (initial - 1 + step + rows.length) % rows.length;
          select(rows[next].quality);
          focus(next + 1);
        }
      },
    };
  }

  return <View accessibilityViewIsModal testID="draft-quality-dialog" style={[StyleSheet.absoluteFill, s.center,
    { flexDirection: split ? 'row' : 'column', gap: g.gap, paddingTop: titleBar, backgroundColor: photo ? '#000b' : '#0005' }]}
    onLayout={({ nativeEvent }) => setBounds(nativeEvent.layout)}>
    <MacPressable focusable={false} accessibilityLabel="Dismiss media quality" onPress={cancel} style={StyleSheet.absoluteFill} />
    {fitWidth > 0 && !warning && <View style={{
      width: fitWidth, height: fitWidth / ratio, borderRadius: 14, overflow: 'hidden',
    }}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {playing !== undefined && video && !failed ?
          <ClipSurface style={StyleSheet.absoluteFill} uri={video} playing={playing} loop
            onDecodeError={() => { play(false); fail(true); }} /> :
          <Image style={StyleSheet.absoluteFill} resizeMode="contain"
            source={{ uri: macMediaPoster(photo) ?? mediaUri(photo, photo.jpeg) }} />}
      </View>
      {canPlay && <MacPressable {...keyboard(toggle)} focusable accessibilityRole="button"
        accessibilityLabel={playing ? 'Pause preview' : 'Play muted preview'} onPress={() => play(!playing)}
        style={[StyleSheet.absoluteFill, s.center, { cursor: 'pointer' }]} idleOpacity={playing ? 0.35 : 1}>
        <View style={[s.center, { width: 42, height: 42, borderRadius: 21, backgroundColor: '#0009' }]}>
          <Glyph name={playing ? 'pause.fill' : 'play.fill'} color="#ffffff" size={18} />
        </View>
      </MacPressable>}
    </View>}
    {width > 0 && height > 0 && <View style={{ width, maxHeight: height, borderRadius: g.radius, backgroundColor: c.panel }}>
      {warning ? <View style={{ padding: 18, gap: 12 }} onLayout={() => focus(0)}>
        <Text accessibilityRole="header" style={[styles.title, { color: c.text }]}>Attach original file?</Text>
        <Text style={{ color: c.text, fontSize: 13, lineHeight: 18 }}>
          The file may include your location, camera details, embedded motion and sound. It will replace the preview in your draft.
        </Text>
        <View style={[s.row, { justifyContent: 'flex-end' }]}>
          <MacPressable {...keyboard(0)} focusable accessibilityRole="button" onPress={() => warn(false)}
            highlight={c.surface} style={styles.action}><Text style={{ color: c.primary }}>Cancel</Text></MacPressable>
          <MacPressable {...keyboard(1)} focusable accessibilityRole="button" onPress={() => close('original')}
            highlight={c.primaryHover} style={[styles.action, { backgroundColor: c.primary }]}>
            <Text style={{ color: c.onPrimary, fontWeight: '600' }}>Attach original</Text>
          </MacPressable>
        </View>
      </View> :
      <View style={{ padding: g.padding }}>
        <View onLayout={() => focus(initial)} style={[s.row, { marginBottom: 12 }]}>
          <MacPressable {...keyboard(0)} focusable accessibilityRole="button" accessibilityLabel="Cancel quality changes"
            onPress={() => close()} highlight={c.selection} style={[styles.circle, { backgroundColor: c.surface }]}>
            <Glyph name="xmark" size={13} color={c.text} />
          </MacPressable>
          <Text accessibilityRole="header" numberOfLines={1} style={[s.fill, styles.title, { color: c.text }]}>{title}</Text>
          <MacPressable {...keyboard(done)} focusable={!!choice} disabled={!choice} accessibilityRole="button"
            accessibilityLabel="Apply quality" accessibilityState={{ disabled: !choice }} onPress={() => close(choice)}
            highlight={c.primaryHover} style={[styles.circle, { backgroundColor: c.primary, opacity: choice ? 1 : 0.4 }]}>
            <Glyph name="checkmark" size={15} color={c.onPrimary} />
          </MacPressable>
        </View>
        <ScrollView ref={options} style={{ maxHeight: listHeight, flexGrow: 0, backgroundColor: c.surface, borderRadius: 16 }}>
          {!rows.length && <Text style={{ color: c.text, padding: 12 }}>
            No quality options are available for this item.
          </Text>}
          {rows.map(({ quality, label, detail, size }, index) => {
            const checked = quality === selected;
            const ink = checked ? c.primary : c.text;
            return <MacPressable {...keyboard(index + 1)} key={quality} testID={'media-quality-' + quality}
              focusable accessibilityRole="radio" accessibilityState={{ checked }}
              accessibilityLabel={[label, detail, size].filter(Boolean).join(', ')}
              onPress={() => { select(quality); focus(index + 1); }} highlight={c.selection} style={[s.row, {
                paddingHorizontal: 12, minHeight: g.row, gap: 10, cursor: 'pointer',
                backgroundColor: checked ? c.primary + '10' : undefined,
              }]}>
              <View style={[s.center, { width: g.selector, height: g.selector, borderRadius: g.selector / 2,
                borderColor: c.muted, borderWidth: checked ? 0 : 1, backgroundColor: checked ? c.primary : undefined }]}>
                {checked && <Glyph name="checkmark" size={12} color={c.onPrimary} />}
              </View>
              <View style={[s.fill, { gap: 2 }]}>
                <Text style={{ fontWeight: '600', fontSize: 13, color: ink }}>{label}</Text>
                {!!detail && <Text style={{ fontSize: 12, color: c.muted }}>{detail}</Text>}
              </View>
              {!!size && <Text style={{ fontSize: 12, color: checked ? c.primary : c.muted }}>{size}</Text>}
            </MacPressable>;
          })}
        </ScrollView>
        {canApplyAll && <MacPressable {...keyboard(secondary)} testID="draft-quality-apply-all"
          focusable accessibilityRole="checkbox" accessibilityState={{ checked: all }} accessibilityLabel={'Apply to all ' + count}
          onPress={() => { focus(secondary); setApplyAll(!all); }} highlight={c.surface}
          style={[s.row, { height: g.scopeHeight, paddingHorizontal: 12, gap: 10, borderRadius: 12, cursor: 'pointer' }]}>
          <View style={[s.center, { width: g.selector, height: g.selector, borderRadius: 5,
            borderColor: c.muted, borderWidth: all ? 0 : 1, backgroundColor: all ? c.primary : undefined }]}>
            {all && <Glyph name="checkmark" size={12} color={c.onPrimary} />}
          </View>
          <Text style={{ color: c.text, fontSize: 13, fontWeight: '500' }}>Apply to all {count}</Text>
        </MacPressable>}
        {original && <MacPressable {...keyboard(secondary)} focusable accessibilityRole="button" accessibilityLabel="Send original as file"
          onPress={() => { play(undefined); warn(true); }} highlight={c.surface}
          style={[s.row, { marginTop: 6, paddingHorizontal: 11, height: 38, borderRadius: 12, cursor: 'pointer' }]}>
          <Glyph name="doc" color={c.primary} size={16} />
          <Text style={[s.fill, { color: c.primary, fontSize: 13 }]}>Send original as file</Text>
          <Glyph name="chevron.right" color={c.primary} size={11} />
        </MacPressable>}
      </View>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  circle: { alignItems: 'center', justifyContent: 'center', width: g.button, height: g.button,
    borderRadius: g.button / 2, cursor: 'pointer' },
  action: { paddingHorizontal: 12, height: 32, justifyContent: 'center', borderRadius: 12, cursor: 'pointer' },
});
