import React from 'react';
import { inputModes, type ShareText } from '../botLayout';
import { AppShare, Panel, Drawing, Range, Intent } from './BotLayout';
import { isMovingTile } from '../tileMoves';
import { tileMaskUri } from '../tileMask';
import { ActivityIndicator, DeviceEventEmitter, findNodeHandle, Image, NativeModules, Platform, Pressable, StyleSheet, Switch, Text, TextInput, type TextProps, type TextStyle, UIManager, useWindowDimensions, View } from 'react-native';

import { colorsById, useAppearance } from '../appearance';
import { botImageSize, linkHost, type BotBlock } from '../botBlock';
import { blockRows, isTileGrid, useTileGrid, useBotChart, useBotBlocks, useBotFormKey, useBotSegments, type BotBlocksProps, type BotForm } from '../useBotBlocks';

const desktop = String(Platform.OS) === 'macos';
type Context = { form: BotForm; c: (typeof colorsById)[keyof typeof colorsById] };
type Item = { block: BotBlock; path: string };

// RN macOS extends mobile's cursor values with AppKit's I-beam.
const textCursor = desktop ? { cursor: 'text' as TextStyle['cursor'] } : undefined;
function Readable({ style, ...props }: TextProps) {
  return <Text {...props} selectable style={[style, textCursor]} />;
}

const EditGlyph = React.createContext<React.ReactNode>(null);
export function BotBlocks({ editIcon, onShare, ...props }: BotBlocksProps & { onShare?: ShareText; editIcon?: React.ReactNode }) {
  const key = useBotFormKey(props.blocks);
  const controls = <EditGlyph.Provider value={editIcon}><Controls key={key} {...props} /></EditGlyph.Provider>;
  return onShare ? <AppShare.Provider value={onShare}>{controls}</AppShare.Provider> : controls;
}

function Controls(props: BotBlocksProps) {
  const c = colorsById[useAppearance().active];
  const form = useBotBlocks(props);
  return <View style={s.stack} onTouchStart={desktop ? cancelHeadlineClick : undefined}>
    {blockRows(props.blocks).map(row => {
      if ('shelves' in row) return <View key={row.key} style={[s.shelves, { backgroundColor: c.surface }]}>
        {row.shelves.map(({ block, index, key }, i) => <View key={key} style={i > 0 && {
          borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line }}>
          <Section block={block} path={String(index)} form={form} c={c} shelf />
        </View>)}
      </View>;
      const { block, index, gridCaption } = row;
      return <React.Fragment key={itemKey(block, index)}>
        {block.type === 'article' && props.blocks[index - 1]?.type === 'article' &&
          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />}
        <Block block={block} path={String(index)} form={form} c={c} gridCaption={gridCaption} />
      </React.Fragment>;
    })}
  </View>;
}

function itemKey(block: BotBlock, index: number) {
  if (block.type === 'grid' && block.browse) return 'grid:' + block.browse;
  return block.type === 'segments' ? 'segments:' + block.id : index;
}

function focusMacButton(button: React.ElementRef<typeof Pressable> | null) {
  const tag = findNodeHandle(button);
  const mac = UIManager as { dispatchViewManagerCommand(tag: number, command: string | number, args: []): void };
  if (tag != null) mac.dispatchViewManagerCommand(tag, 'focus', []);
}

// AppKit draws a second, square ring inside the field. Use the rounded
// field border as the focus indicator, including during keyboard navigation.
function useFieldFocus() {
  const [focused, setFocused] = React.useState(false);
  const props = desktop ? {
    enableFocusRing: false, onFocus: () => setFocused(true), onBlur: () => setFocused(false),
  } : {};
  return { focused, props };
}

function InputField({ block, form, c }: Context & { block: Extract<BotBlock, { type: 'input' }> }) {
  const { focused, props } = useFieldFocus();
  const multiline = (block.lines ?? 1) > 1;
  return <TextInput {...props} inputMode={inputModes[block.keyboard ?? 'text']} multiline={multiline}
    numberOfLines={block.lines} textAlignVertical={multiline ? 'top' : undefined}
    editable={!form.blocked} accessibilityLabel={block.label + (block.required ? ', required' : '')}
    value={form.values.get(block.id) ?? ''} onChangeText={v => form.set(block.id, v)}
    onSubmitEditing={multiline ? undefined : () => form.submitInput(block)}
    placeholder={block.placeholder} placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false}
    style={[s.input, textCursor, multiline && { height: (block.lines ?? 1) * 22 + 18 },
      { backgroundColor: c.background, borderColor: focused ? c.primary : c.line, color: c.text }]} />;
}

function Block({ block, path, form, c, list, gridCaption }: Item & Context & { list?: boolean; gridCaption?: boolean }) {
  const label = [s.label, { color: c.muted }];
  const body = [s.body, { color: c.text }];
  switch (block.type) {
    // The tab host pins quick entry outside the scrolling block list.
    case 'quickAdd': return null;
    case 'panel':
      return <Panel block={block} c={c}>
        {block.blocks.map((child, i) => <View key={itemKey(child, i)}
          style={block.direction === 'row' ? { flexGrow: 1, flexBasis: 100, maxWidth: '100%' } :
            block.direction === 'wrap' ? { maxWidth: '100%' } : undefined}>
          <Block block={child} path={path + '.' + i} c={c} form={form} />
        </View>)}
      </Panel>;
    case 'when':
      return form.values.get(block.field) === block.equals
        ? <View style={s.stack}>{block.blocks.map((child, i) =>
          <Block key={itemKey(child, i)} block={child} path={path + '.' + i} c={c} form={form} />)}</View> : null;
    case 'range':
      return <Range block={block} form={form} c={c} />;
    case 'drawing':
      return <Drawing block={block} c={c} />;
    case 'intent':
      return <Intent key={JSON.stringify([block, form.blocked])} block={block} disabled={form.blocked} c={c} />;
    case 'article':
      return <Article block={block} path={path} form={form} c={c} />;
    case 'image':
      return <Picture raw={block.image} alt={block.alt} c={c} />;
    case 'segments':
      return <Segments block={block} path={path} form={form} c={c} />;
    case 'section':
      return <Section block={block} path={path} form={form} c={c} />;
    case 'stack': case 'row': case 'grid': {
      if (isTileGrid(block)) return <TileGrid block={block} path={path} form={form} c={c} />;
      // A confirmation needs the entire row. Yoga can resolve percentage
      // bases against the narrower sheet contents and stretch its siblings.
      const wrap = block.type !== 'stack' && !block.blocks.some((child, i) =>
        child.type === 'button' && form.confirming(path + '.' + i, child));
      // Recreate the row when the axis changes. Fabric otherwise reuses a
      // stale column measurement on Cancel. Form state lives above the row.
      return <View key={wrap ? 'wrap' : 'stack'} style={wrap ? s.wrap : s.stack}>
        {block.blocks.map((child, i) => {
          const childPath = path + '.' + i;
          const cell = block.type === 'grid' ? s.cell : child.type === 'link' ? s.link : s.item;
          return <View key={itemKey(child, i)} style={wrap && cell}>
            <Block block={child} path={childPath} form={form} c={c} />
          </View>;
        })}
      </View>;
    }
    case 'text': {
      const copy = <Readable accessibilityRole={gridCaption || block.style === 'title' ? 'header' : undefined} style={[
        body, block.style === 'title' && s.title, block.style === 'caption' && label, gridCaption && s.gridCaption,
        block.style === 'error' && { color: c.error }, block.style === 'success' && { color: c.online },
      ]}>{block.text}</Readable>;
      return form.isNew(block.newSince) ? <View style={s.field}><NewMark c={c} />{copy}</View> : copy;
    }
    case 'divider':
      return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />;
    case 'metric':
      return <View style={[s.panel, { backgroundColor: c.panel, borderColor: c.line }]}>
        <Readable style={label}>{block.label}</Readable>
        <Readable style={[s.number, { color: c.text }]}>{block.value}</Readable>
        {block.detail && <Readable style={label}>{block.detail}</Readable>}
      </View>;
    case 'chart':
      return <Chart block={block} c={c} />;
    case 'progress': {
      const percent = Math.round(block.value * 100);
      return <View accessible accessibilityRole="progressbar" accessibilityLabel={block.label}
        accessibilityValue={{ min: 0, max: 100, now: percent }} style={s.field}>
        <View style={s.axis}>
          <Readable style={[body, s.shrink]}>{block.label}</Readable>
          <Readable style={[s.label, { color: c.primary }]}>{percent}%</Readable>
        </View>
        <View style={[s.track, { backgroundColor: c.line }]}>
          <View style={[s.track, { backgroundColor: c.primary, width: `${percent}%` }]} />
        </View>
      </View>;
    }
    case 'input':
      return <View style={s.field}>
        <Readable style={label}>{block.label}{block.required ? ' *' : ''}</Readable>
        <InputField block={block} form={form} c={c} />
      </View>;
    case 'toggle':
      return <View style={s.axis}>
        <Pressable accessible={false} focusable={false} disabled={form.blocked}
          style={[{ flex: 1, minHeight: desktop ? 30 : 44, justifyContent: 'center' }, !form.blocked && s.hand]}
          onPress={() => form.set(block.id, String(form.values.get(block.id) !== 'true'))}>
          <Text accessible={false} style={body}>{block.label}</Text>
        </Pressable>
        <Switch style={!form.blocked && s.hand} accessibilityLabel={block.label} disabled={form.blocked} value={form.values.get(block.id) === 'true'}
          onValueChange={v => form.set(block.id, String(v))} trackColor={{ true: c.primary }} />
      </View>;
    case 'choice':
      return <View style={s.field}>
        <Readable style={label}>{block.label}</Readable>
        <View style={s.wrap}>
          {block.options.map(option => {
            const selected = option.id === form.values.get(block.id);
            return <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: form.blocked }}
              accessibilityLabel={block.label + ', ' + option.label} focusable={!form.blocked} disabled={form.blocked}
              onPress={() => form.set(block.id, option.id)}
              style={({ pressed }) => [s.control, !form.blocked && s.hand, desktop ? s.item : s.choice,
                { backgroundColor: selected ? c.primary : c.panel,
                borderColor: selected ? c.primary : c.line, opacity: pressed ? 0.7 : 1 }]}>
              <Text style={[s.action, { color: selected ? c.onPrimary : c.text }]}>{option.label}</Text>
            </Pressable>;
          })}
        </View>
      </View>;
    case 'button': case 'link': {
      const confirming = block.type === 'button' && form.confirming(path, block);
      const disabled = form.blocked || (block.type === 'button' && !!block.disabled);
      const primary = block.type === 'button' && block.style === 'primary';
      const danger = block.type === 'button' && block.style === 'destructive';
      const ink = primary ? c.onPrimary : danger ? c.error : c.primary;
      const busy = form.busy === path;
      if (block.type === 'button' && block.tile && !confirming) {
        return <Tile key={block.actionId} block={block} path={path} form={form} c={c} list={list}/>;
      }
      return <View style={[s.field, s.grow]}>
        {confirming && <Readable accessibilityRole="alert" style={body}>{block.confirm ?? block.label + '?'}</Readable>}
        <Pressable accessibilityRole={block.type === 'button' ? 'button' : 'link'} accessibilityState={{ disabled, busy }}
          disabled={disabled} focusable={!disabled} onPress={() => void form.press(path, block)}
          style={({ pressed }) => [s.control, !disabled && s.hand, s.grow, { backgroundColor: primary ? c.primary : c.panel,
            borderColor: primary ? c.primary : c.line, opacity: busy ? 1 : disabled ? 0.5 : pressed ? 0.7 : 1 }]}>
          <Text style={[s.action, { color: ink, opacity: busy ? 0 : 1 }]}>{block.label}{block.type === 'link' && '\u00a0↗'}</Text>
          {busy && <ActivityIndicator style={StyleSheet.absoluteFill} color={ink} />}
          {block.type === 'link' && <Text style={[label, { textAlign: 'center' }]}>{linkHost(block.url)}</Text>}
        </Pressable>
        {confirming && <Pressable disabled={disabled} focusable={!disabled} accessibilityRole="button" onPress={form.cancel}
          style={({ pressed }) => [s.control, !disabled && s.hand, { borderWidth: 0 }, pressed && { backgroundColor: c.surface }]}><Text style={[s.action, { color: c.text }]}>Cancel</Text></Pressable>}
        {form.issue?.path === path && <Readable accessibilityRole="alert" style={{ color: c.error }}>{form.issue.message}</Readable>}
      </View>;
    }
  }
}

function Tile({ block, path, form, c, list }: Context & {
  block: Extract<BotBlock, { type: 'button' }>; path: string; list?: boolean;
}) {
  const glyph = React.useContext(EditGlyph);
  const editButton = React.useRef<React.ElementRef<typeof Pressable>>(null);
  const [hover, setHover] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [pencilFocus, setPencilFocus] = React.useState(false);
  const showPencil = hover || focused || pencilFocus;
  const disabled = form.blocked || !!block.disabled;
  const moving = isMovingTile(block);
  const busy = moving || form.busy === path;
  const waiting = busy && form.slowTile === block.actionId;
  const primary = block.style === 'primary';
  const danger = block.style === 'destructive';
  const label = [s.label, { color: c.muted }];
  const { image, mask, icon } = form.tileArt(block);
  const { detail, checked } = block.tile!;
  const size = list ? 38 : 54;
  const filled = primary && !checked;
  const soft = block.style === 'secondary';
  const tint = filled ? c.onPrimary : danger ? c.error : c.primary;
  const activate = () => void form.press(path, block);
  const edit = block.tile!.edit;
  const canEdit = !!edit && !!form.onEdit && !block.disabled && (!disabled || form.updating);
  const editable = canEdit && !disabled;
  function change() {
    if (!editable) return;
    form.onEdit?.(block.label, edit, desktop ? () => focusMacButton(editButton.current) : undefined);
  }
  const mouse = desktop && canEdit ? {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
  } : undefined;
  return <View collapsable={false} {...mouse} style={[s.field, s.grow]}>
    <Pressable accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
      accessibilityState={{ disabled, busy, checked }} accessibilityLabel={[block.label, detail].filter(Boolean).join(', ')}
      focusable={!disabled} disabled={disabled}
      accessibilityActions={editable ? [{ name: 'edit', label: 'Edit ' + block.label }] : undefined}
      onAccessibilityAction={editable ? event => { if (event.nativeEvent.actionName === 'edit') change(); } : undefined}
      accessibilityHint={editable && !desktop ? 'Long press to edit' : undefined}
      onFocus={desktop ? () => setFocused(true) : undefined} onBlur={desktop ? () => setFocused(false) : undefined}
      onTouchStart={desktop && editable ? event => {
        const touch = event.nativeEvent as {button?: number; ctrlKey?: boolean};
        if (touch.button === 2 || touch.ctrlKey) change();
      } : undefined}
      onPress={event => {
        const touch = event.nativeEvent as {button?: number; ctrlKey?: boolean};
        if (!desktop || (!touch.button && !touch.ctrlKey)) activate();
      }} onLongPress={editable ? change : undefined}
      style={({ pressed }) => [s.tile, (image || icon || mask) ? s.withArt : undefined,
        (filled || soft) && { minHeight: 100, paddingTop: 12, gap: 4, borderRadius: 12 },
        list && s.tileRow, list && edit && desktop && { paddingRight: 36 }, !disabled && s.hand, {
        backgroundColor: filled ? c.primary : soft ? c.selection : checked ? c.selection : c.panel,
        borderColor: filled || waiting ? c.primary : soft ? c.selection : checked ? c.primary : c.line,
        opacity: moving ? 1 : block.disabled || (disabled && !form.updating) ? 0.55 : pressed ? 0.86 : 1 }]}>
      {/* Native macOS image views otherwise intercept clicks on the artwork. */}
      {(mask || image) ? <View collapsable={false} pointerEvents="none">{mask ? <TileInk mask={mask} tint={tint} size={list ? 30 : 40} /> :
        <Image accessible={false} fadeDuration={0} resizeMode="cover" source={{ uri: 'data:image/jpeg;base64,' + image }}
        style={{ width: size, height: size, borderRadius: list ? 12 : 18 }} />}</View> :
        icon && <Text accessible={false} numberOfLines={1} style={{ color: filled ? tint : c.text, fontSize: list ? 25 : 34, maxWidth: '100%' }}>{icon}</Text>}
      <View style={[s.shrink, list && s.grow, !list && s.tileCopy]}>
        <Text style={[s.tileTitle, { color: filled || soft ? tint : danger ? c.error : c.text },
          !list && s.center, checked && !soft && { textDecorationLine: 'line-through' }]}>{block.label}</Text>
        {detail && <Text style={[...label, filled && { color: tint }, !list && s.center]}>{detail}</Text>}
      </View>
      {waiting ? <ActivityIndicator size="small" color={tint} style={s.corner} /> :
        checked !== undefined && !filled && !soft && <View style={[s.ring, !list && s.corner, {
          borderColor: checked ? c.primary : c.muted, backgroundColor: checked ? c.primary : c.panel }]}>
          {checked && <View style={[s.check, { borderColor: c.onPrimary }]} />}
        </View>}
    </Pressable>
    {desktop && glyph && canEdit && <Pressable ref={editButton} focusable={editable} disabled={!editable} accessibilityRole="button"
      accessibilityLabel={'Edit ' + block.label} onAccessibilityTap={change}
      onFocus={() => setPencilFocus(true)} onBlur={() => setPencilFocus(false)}
      onPress={change} pointerEvents={showPencil && editable ? 'auto' : 'none'}
      style={({ pressed }) => [s.edit, s.hand, list ? { right: 4, top: 13 } : { left: 2, top: 2 },
        filled && { backgroundColor: c.background, borderRadius: 14 },
        { opacity: showPencil ? (pressed ? 0.55 : 1) : 0 }]}>
      <View pointerEvents="none">{glyph}</View>
    </Pressable>}
    {form.issue?.path === path && <Readable accessibilityRole="alert" style={{ color: c.error }}>{form.issue.message}</Readable>}
  </View>;
}

function TileInk({ mask, tint, size }: { mask: string; tint: string; size: number }) {
  const source = React.useMemo(() => ({ uri: tileMaskUri(mask, tint) }), [mask, tint]);
  return <Image accessible={false} fadeDuration={0} resizeMode="contain" source={source} style={{ width: size, height: size }} />;
}

function TileGrid({ block, path, form, c }: Context & { block: Extract<BotBlock, { type: 'grid' }>; path: string }) {
  const { focused, props } = useFieldFocus();
  const { list, setList, query, setQuery, visible } = useTileGrid(block.blocks, path);
  const { fontScale } = useWindowDimensions();
  // Yoga wraps and sizes the tiles in the first layout pass, including in a
  // split pane. Five empty slots complete the last row of up to six columns.
  // Slots have no height or gap, so any trailing rows occupy no space.
  const slot = [s.slot, { flexBasis: 92 * Math.max(1, fontScale) + 8 }];
  const fill = !list && Array.from({ length: 5 }, (_, i) => <View key={i} pointerEvents="none" style={slot} />);
  return <View style={s.stack}>
    {block.browse && <View style={s.axis}>
      <View style={[s.tools, { flex: 1, backgroundColor: c.surface },
        desktop && { borderWidth: 1, borderColor: focused ? c.primary : c.surface }]}>
        <View style={[s.glass, { borderColor: c.muted }]}><View style={[s.handle, { backgroundColor: c.muted }]} /></View>
        <TextInput {...props} accessibilityLabel="Search items" placeholder="Search items" placeholderTextColor={c.muted}
          autoCapitalize="none" autoCorrect={false} maxLength={128} value={query} clearButtonMode="while-editing"
          onChangeText={text => { form.cancel(); setQuery(text); }}
          style={[s.query, textCursor, { color: c.text }]} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={list ? 'Show grid' : 'Show list'} focusable
        onPress={() => { form.cancel(); setList(!list); }}
        style={({ pressed }) => [s.tools, s.hand, { backgroundColor: pressed ? c.selection : c.surface }]}>
        <View style={s.modeIcon}>
          {Array.from({ length: list ? 4 : 3 }, (_, i) =>
            <View key={i} style={{ backgroundColor: c.primary, borderRadius: 1, width: list ? 6 : 14, height: list ? 6 : 2 }} />)}
        </View>
        <Text style={[s.segmentText, { color: c.primary }]}>{list ? 'Grid' : 'List'}</Text>
      </Pressable>
    </View>}
    {visible.length ? <View style={list ? s.tileList : s.slots}>
      {visible.map(item => {
        const full = !list && form.confirming(item.path, item.button);
        return <React.Fragment key={item.key}>
          {full && fill}
          <View style={!list && [full ? s.fullSlot : slot, s.slotInset]}>
            <Block block={item.button} path={item.path} form={form} c={c} list={list} />
          </View>
        </React.Fragment>;
      })}
      {fill}
    </View> : <Text accessibilityRole="alert" style={[s.label, { color: c.muted }]}>No matches in this section</Text>}
  </View>;
}

function Picture({ raw, alt, c, layout }: {
  raw: string; alt?: string; c: Context['c']; layout?: 'lead' | 'thumb';
}) {
  const size = React.useMemo(() => botImageSize(raw), [raw]);
  const [failed, setFailed] = React.useState<string>();
  if (!size || failed === raw) return alt ? <Readable style={[s.body, { color: c.muted }]}>{alt}</Readable> : null;
  const ratio = layout === 'lead' ? 16 / 9 : layout === 'thumb' ? 4 / 3 : size.width / size.height;
  return <Image accessible={!!alt} accessibilityLabel={alt} fadeDuration={0}
    source={{ uri: 'data:image/jpeg;base64,' + raw }} resizeMode={layout ? 'cover' : 'contain'}
    onError={() => setFailed(raw)} style={[s.photo, layout === 'thumb' && s.thumbArt, layout === 'lead' && s.lead,
      { aspectRatio: ratio, backgroundColor: c.panel }]} />;
}

// The Mac has a single active reader. Another click, leaving the reader
// or selecting a word must retire any pending single click.
let pendingHeadline: { id: string; cancel: () => void } | undefined;
function cancelHeadlineClick() {
  pendingHeadline?.cancel();
  pendingHeadline = undefined;
}

function ArticleTitle({ open, ...props }: TextProps & { open?: () => void }) {
  const id = React.useId();
  const enabled = !!open;
  React.useLayoutEffect(() => () => {
    if (pendingHeadline?.id === id) cancelHeadlineClick();
  }, [id, enabled]);
  if (!open) return <Readable {...props} accessibilityRole="header" />;
  // A native long press owns text selection. Registering the handler also
  // tells Pressability not to open the link on release after a long press.
  if (!desktop) return <Text {...props} selectable accessibilityRole="link"
    onLongPress={() => {}} onPress={open} />;

  // AppKit cancels a drag before releasing the mouse. Leave time for the
  // second click in a word selection to cancel the first activation too.
  return <Pressable nativeID={`pepper-bot-headline-${id}`} accessibilityRole="link" accessibilityLabel={String(props.children)}
    focusable onAccessibilityTap={open}
    onPress={event => {
      cancelHeadlineClick();
      if ('key' in event.nativeEvent) return open();
      const blur = DeviceEventEmitter.addListener('PepperWindowKey', focused => {
        if (!focused) cancelHeadlineClick();
      });
      const timer = setTimeout(open, NativeModules.MacWindow?.doubleClickIntervalMs ?? 500);
      pendingHeadline = { id, cancel: () => { clearTimeout(timer); blur.remove(); } };
    }} style={s.hand}>
    <Text {...props} testID="pepper-bot-headline" selectable accessible={false} style={[props.style, s.hand]} />
  </Pressable>;
}

function Article({ block, path, c, form }: Context & { block: Extract<BotBlock, { type: 'article' }>; path: string }) {
  const { featured, image, title, source, description, url } = block;
  const host = linkHost(url);
  const hero = !!(featured && image);
  const open = host && url ? () => {
    cancelHeadlineClick();
    void form.press(path, { type: 'link', label: title, url });
  } : undefined;
  const art = image && <Picture raw={image} layout={featured ? 'lead' : 'thumb'} c={c} />;
  const frame = featured ? s.leadFrame : s.thumbnail;
  const photo = art && (open ?
    <Pressable accessible={false} focusable={false} disabled={form.blocked} onPress={open}
      style={({ pressed }) => [frame, !form.blocked && s.hand, pressed && s.pressed]}>{art}</Pressable>
    : <View style={frame}>{art}</View>);

  return <View style={hero ? s.hero : undefined}>
    {featured && photo}
    <View style={[s.storyRow, hero && s.leadCopy]}>
      <View style={s.storyText}>
        <View style={s.source}>
          {form.isNew(block.newSince) && <NewMark c={c} />}
          <Readable numberOfLines={2} style={[s.byline, s.shrink, { color: c.primary }]}>{source}</Readable>
        </View>
        <ArticleTitle key={JSON.stringify([title, url])} open={form.blocked ? undefined : open}
          numberOfLines={url ? (featured ? 5 : 4) : undefined}
          style={[featured ? s.headline : s.storyTitle, { color: c.text }]}>{title}</ArticleTitle>
        {description && <Readable numberOfLines={url ? (featured ? 3 : 2) : undefined}
          style={[s.summary, { color: c.muted }]}>{description}</Readable>}
        {open && <Pressable accessibilityRole="link" accessibilityLabel={['Read article', title, host].join(', ')}
          accessibilityState={{ disabled: form.blocked, busy: form.busy === path }}
          disabled={form.blocked} focusable={!form.blocked} onPress={open}
          style={({ pressed }) => [s.destination, !form.blocked && s.hand, pressed && s.pressed]}>
          <Text style={[s.domain, { color: c.muted }]}>
            <Text style={{ color: c.primary, fontWeight: '600' }}>Read article ↗</Text> · {host}
          </Text>
        </Pressable>}
        {form.issue?.path === path && <Readable accessibilityRole="alert" style={{ color: c.error }}>{form.issue.message}</Readable>}
      </View>
      {!featured && photo}
    </View>
  </View>;
}

function NewMark({ c }: Pick<Context, 'c'>) {
  return <Text style={[s.mark, { backgroundColor: c.selection, color: c.primary }]}>New</Text>;
}

function Segments({ block, path, form, c }: Context & { block: Extract<BotBlock, { type: 'segments' }>; path: string }) {
  const { panel, select, move } = useBotSegments(block);
  const group = React.useId();
  const { fontScale } = useWindowDimensions();
  const buttons = React.useRef<(React.ElementRef<typeof Pressable> | null)[]>([]);
  function focus(index: number) {
    focusMacButton(buttons.current[index]);
  }
  return <View style={s.stack}>
    <View accessibilityRole="tablist" style={[s.segments, { backgroundColor: c.surface }]}>
      {block.options.map((option, index) => {
        const active = option.id === panel.id;
        const pick = () => {
          select(option.id);
          if (desktop) focus(index);
        };
        // The macOS port exposes hardware key events and AppKit's focus
        // command. Native mobile focus and activation stay with Pressable.
        const keys = desktop ? {
          // RN macOS exposes AXPress only when given an accessibility handler.
          nativeID: `pepper-bot-segment-${group}-${index}`,
          onAccessibilityTap: pick,
          // Keep Pressable's own activation keys when adding arrow navigation.
          keyDownEvents: ['Enter', ' ', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].map(key => ({ key })),
          onKeyDown: ({ nativeEvent }: { nativeEvent: { key: string } }) => {
            const next = move(index, nativeEvent.key);
            if (next !== undefined) focus(next);
          },
        } : undefined;
        return <Pressable key={option.id} {...keys} ref={node => { buttons.current[index] = node; }}
          accessibilityRole="tab" accessibilityLabel={option.label} accessibilityState={{ selected: active }}
          focusable onPress={pick}
          style={({ pressed }) => [s.segment, s.hand, { flexBasis: Math.max(72, fontScale * 82) },
            active && { backgroundColor: c.background, borderColor: c.line }, pressed && s.pressed]}>
          <Text style={[s.segmentText, { color: active ? c.primary : c.text }]}>{option.label}</Text>
        </Pressable>;
      })}
    </View>
    <View key={panel.id} style={s.stack}>
      {panel.blocks.map((child, i) =>
        <Block key={i} block={child} path={path + '.' + panel.id + '.' + i} form={form} c={c} />)}
    </View>
  </View>;
}

function Section({ block, path, form, c, shelf }: Context & { shelf?: boolean; block: Extract<BotBlock, { type: 'section' }>; path: string }) {
  const [open, setOpen] = React.useState(!block.collapsed);
  return <View style={s.field}>
    <Pressable focusable accessibilityRole="button" accessibilityLabel={block.label} accessibilityState={{ expanded: open }}
      onPress={() => { form.cancel(); setOpen(!open); }}
      style={({ pressed }) => [s.axis, s.section, shelf && s.shelf, s.hand, { opacity: pressed ? 0.7 : 1 }]}>
      <Text style={[s.body, s.shrink, { fontWeight: '600', color: c.text }, shelf && s.shelfLabel]}>{block.label}</Text>
      <View style={[s.chevron, { borderColor: c.muted, transform: [{ rotate: open ? '135deg' : '45deg' }] }]} />
    </Pressable>
    {open && <View style={[s.stack, shelf && { paddingBottom: 12 }]}>{block.blocks.map((child, i) =>
      <Block key={itemKey(child, i)} block={child} path={path + '.' + i} form={form} c={c} />)}</View>}
  </View>;
}

function Chart({ block, c }: { block: Extract<BotBlock, { type: 'chart' }>; c: Context['c'] }) {
  const { bars, baseline, captions, selected, select, setWidth, gap } = useBotChart(block);
  const { fontScale } = useWindowDimensions();
  return <View style={[s.panel, { backgroundColor: c.panel, borderColor: c.line }]}>
    <View style={[s.axis, { flexWrap: 'wrap' }]}>
      <Readable style={[s.label, { color: c.muted }]}>{block.label}</Readable>
      <Readable style={[s.label, { color: c.primary, fontWeight: '600' }]}>{bars[selected].title}</Readable>
    </View>
    <View style={[s.plot, { gap }]} onLayout={e => setWidth(e.nativeEvent.layout.width / (fontScale || 1))}>
      <View style={{ position: 'absolute', top: 90 * (1 - baseline / 100), width: '100%', height: 1, backgroundColor: c.line }} />
      {bars.map(({ height, bottom, title, caption }, i) => <Pressable key={i} style={s.column}
        accessibilityRole="button" accessibilityState={{ selected: i === selected }} accessibilityLabel={title}
        onPress={() => select(i)} focusable>
        <View style={s.bar}>
          <View style={{ height: `${height}%`, bottom: `${bottom}%`, width: '100%', position: 'absolute', borderRadius: 4,
            backgroundColor: block.values[i] < 0 ? c.muted : c.primary, opacity: i === selected ? 1 : 0.6 }} />
        </View>
        {captions && <Text style={[s.tick, { color: i === selected ? c.primary : c.muted }]}>{caption}</Text>}
      </Pressable>)}
    </View>
    {!captions && !!block.labels && bars.length > 1 && <View style={s.axis}>
      <Readable style={[s.shrink, s.label, { color: c.muted }]}>{bars[0].caption}</Readable>
      <Readable style={[s.shrink, s.label, { textAlign: 'right', color: c.muted }]}>{bars[bars.length - 1].caption}</Readable>
    </View>}
  </View>;
}

const s = StyleSheet.create({
  // Wrap the photo above the text below 500pt without a second layout pass.
  hero: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 11 },
  // Yoga keeps the image ratio when it reaches minHeight. Crop both sides
  // inside the allocated column instead of letting pixels reach the title.
  leadFrame: { flexBasis: 220, flexGrow: 1, flexShrink: 1, alignItems: 'center', overflow: 'hidden', borderRadius: 13 },
  leadCopy: { flexBasis: 264, flexGrow: 1.25, flexShrink: 1 },
  lead: { minHeight: 170, maxHeight: 280 },
  storyRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  storyText: { flex: 1, minWidth: 0, gap: 4 },
  photo: { width: '100%', borderRadius: 13, maxHeight: 440 },
  thumbnail: { width: '29%', maxWidth: 128, borderRadius: 10, marginTop: 2 },
  source: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  mark: { alignSelf: 'flex-start', borderRadius: 6, overflow: 'hidden', paddingHorizontal: 6,
    fontSize: desktop ? 11 : 12, lineHeight: desktop ? 16 : 18, fontWeight: '700' },
  segments: { flexDirection: 'row', flexWrap: 'wrap', gap: 2, padding: 3, borderRadius: 12 },
  segment: { flexGrow: 1, flexShrink: 1, minWidth: 0, minHeight: desktop ? 30 : 44, borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth, borderColor: 'transparent', justifyContent: 'center', padding: 4 },
  segmentText: { textAlign: 'center', fontSize: desktop ? 13 : 14, fontWeight: '600' },
  byline: { fontSize: desktop ? 12 : 13, lineHeight: desktop ? 16 : 18, fontWeight: '600' },
  headline: { fontSize: desktop ? 22 : 24, lineHeight: desktop ? 26 : 29, fontWeight: '700', letterSpacing: desktop ? 0 : -0.35 },
  storyTitle: { fontSize: desktop ? 16 : 17, lineHeight: desktop ? 20 : 22, fontWeight: '600', letterSpacing: desktop ? 0 : -0.2 },
  summary: { fontSize: desktop ? 14 : 15, lineHeight: desktop ? 19 : 20 },
  thumbArt: { borderRadius: 10 },
  hand: { cursor: 'pointer' },
  pressed: { opacity: 0.65 },
  destination: { alignSelf: 'flex-start', justifyContent: 'center', minHeight: desktop ? 24 : 40 },
  domain: { fontSize: desktop ? 12 : 13, lineHeight: desktop ? 16 : 18 },
  grow: { flexGrow: 1 },
  shelves: { borderRadius: 14, paddingHorizontal: 12 },
  shelf: { minHeight: desktop ? 42 : 50, paddingRight: 4 },
  shelfLabel: { fontSize: desktop ? 14 : 15, fontWeight: '500' },
  gridCaption: { fontSize: desktop ? 14 : 15, lineHeight: desktop ? 18 : 20, fontWeight: '600' },
  section: { minHeight: desktop ? 32 : 44, paddingRight: 6 },
  chevron: { width: 8, height: 8, borderRightWidth: 2, borderTopWidth: 2 },
  stack: { gap: 12, minWidth: 0 },
  field: { gap: 6 },
  axis: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  shrink: { flexShrink: 1 },
  tileList: { gap: 8 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4, marginBottom: -8 },
  slot: { flexGrow: 1, flexShrink: 1, minWidth: '16.66%', maxWidth: '100%' },
  fullSlot: { width: '100%' },
  slotInset: { paddingHorizontal: 4, paddingBottom: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // Let larger labels move to the next line before wrapping inside a choice.
  choice: { minWidth: 86, maxWidth: '100%', flexGrow: 1, flexShrink: 1 },
  item: { flexBasis: 86, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  link: { flexBasis: desktop ? 116 : 130, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  cell: { flexBasis: 124, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  tools: { minWidth: 0, minHeight: desktop ? 36 : 44, paddingHorizontal: 10, borderRadius: 11,
    flexDirection: 'row', alignItems: 'center', gap: 8 },
  query: { flex: 1, minWidth: 0, padding: 0, fontSize: desktop ? 13 : 15, minHeight: desktop ? 18 : 44 },
  glass: { width: 12, height: 12, marginBottom: 3, marginRight: 3, borderWidth: 1.5, borderRadius: 6 },
  handle: { width: 6, height: 1.5, position: 'absolute', bottom: -2, right: -5, transform: [{ rotate: '45deg' }] },
  modeIcon: { width: 14, height: 14, flexWrap: 'wrap', flexDirection: 'row', gap: 2, alignContent: 'space-between' },
  edit: { position: 'absolute', width: 28, height: 28,
    justifyContent: 'center', alignItems: 'center' },
  tile: { minWidth: 0, flexGrow: 1, minHeight: 116, alignItems: 'center', justifyContent: 'center',
    borderRadius: 15, borderWidth: 1, gap: 7, paddingTop: 14, paddingBottom: 10, paddingHorizontal: desktop ? 3 : 6 },
  withArt: { justifyContent: 'flex-start', paddingTop: 17 },
  tileRow: { flexDirection: 'row', justifyContent: 'flex-start', minHeight: 54, paddingTop: 8, paddingBottom: 8, paddingHorizontal: 12, gap: 12 },
  tileCopy: { maxWidth: '100%' },
  tileTitle: { fontSize: desktop ? 14 : 15, fontWeight: '600' },
  center: { textAlign: 'center' },
  corner: { position: 'absolute', top: 6, right: 6 },
  ring: { alignItems: 'center', justifyContent: 'center', width: 18, height: 18, borderRadius: 9, borderWidth: 1.5 },
  check: { width: 6, height: 10, marginBottom: 2, borderBottomWidth: 2, borderRightWidth: 2, transform: [{ rotate: '45deg' }] },
  panel: { borderRadius: 14, gap: 4, padding: 12, flexGrow: 1, borderWidth: StyleSheet.hairlineWidth },
  label: { fontSize: desktop ? 12 : 13, lineHeight: desktop ? 16 : 18, fontWeight: '500' },
  body: { fontSize: desktop ? 14 : 16, lineHeight: desktop ? 19 : 21 },
  title: { fontSize: desktop ? 18 : 20, lineHeight: desktop ? 23 : 25, fontWeight: '700', letterSpacing: -0.35 },
  number: { fontSize: desktop ? 21 : 23, fontWeight: '700', letterSpacing: -0.45, fontVariant: ['tabular-nums'] },
  plot: { marginTop: 6, flexDirection: 'row' },
  column: { cursor: 'pointer', flex: 1, gap: 6, alignItems: 'center' },
  bar: { width: '100%', maxWidth: 36, height: 90 },
  tick: { fontSize: 11, fontWeight: '500' },
  track: { height: 7, borderRadius: 4 },
  input: { borderRadius: desktop ? 8 : 12, minHeight: desktop ? 32 : 44, borderWidth: 1,
    fontSize: desktop ? 14 : 16, paddingHorizontal: 11, paddingVertical: desktop ? 6 : 9 },
  control: { borderWidth: StyleSheet.hairlineWidth, borderRadius: desktop ? 9 : 13, paddingVertical: desktop ? 7 : 10, minHeight: desktop ? 32 : 44,
    justifyContent: 'center', alignItems: 'center', paddingHorizontal: 10 },
  action: { textAlign: 'center', fontWeight: '600', fontSize: desktop ? 14 : 16 },
});
