import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { colorsById, useAppearance } from '../appearance';
import { linkHost, type BotBlock } from '../botBlock';
import { chartBars, useBotBlocks, type BotBlocksProps, type BotForm } from '../useBotBlocks';

const desktop = String(Platform.OS) === 'macos';
type Context = { form: BotForm; c: (typeof colorsById)[keyof typeof colorsById] };
type Item = { block: BotBlock; path: string };

export function BotBlocks(props: BotBlocksProps) {
  const c = colorsById[useAppearance().active];
  const form = useBotBlocks(props);
  return <View style={s.stack}>
    {props.blocks.map((block, i) => <Block key={i} block={block} path={String(i)} form={form} c={c} />)}
  </View>;
}

function Block({ block, path, form, c }: Item & Context) {
  const label = [s.label, { color: c.muted }];
  const body = [s.body, { color: c.text }];
  switch (block.type) {
    case 'stack': case 'row': case 'grid': {
      const wrap = block.type !== 'stack';
      return <View style={wrap ? s.wrap : s.stack}>
        {block.blocks.map((child, i) => <View key={i} style={wrap && (block.type === 'grid' ? s.cell : s.item)}>
          <Block block={child} path={path + '.' + i} form={form} c={c} />
        </View>)}
      </View>;
    }
    case 'text':
      return <Text accessibilityRole={block.style === 'title' ? 'header' : undefined} style={[
        body, block.style === 'title' && s.title, block.style === 'caption' && label,
        block.style === 'error' && { color: c.error }, block.style === 'success' && { color: c.online },
      ]}>{block.text}</Text>;
    case 'divider':
      return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.line }} />;
    case 'metric':
      return <View style={[s.panel, { backgroundColor: c.panel, borderColor: c.line }]}>
        <Text style={label}>{block.label}</Text>
        <Text style={[s.number, { color: c.text }]}>{block.value}</Text>
        {block.detail && <Text style={label}>{block.detail}</Text>}
      </View>;
    case 'chart': {
      const { bars, baseline, description } = chartBars(block);
      return <View accessible accessibilityRole="image" accessibilityLabel={description}
        style={[s.panel, { backgroundColor: c.panel, borderColor: c.line }]}>
        <Text style={label}>{block.label}</Text>
        <View style={[s.plot, { gap: bars.length <= 20 ? 3 : 0 }]}>
          <View style={{ position: 'absolute', bottom: `${baseline}%`, width: '100%', height: 1, backgroundColor: c.line }} />
          {bars.map(({ height, bottom }, i) => <View key={i} style={s.column}>
            <View style={{ height: `${height}%`, bottom: `${bottom}%`, width: '100%', position: 'absolute', borderRadius: 4,
              backgroundColor: block.values[i] < 0 ? c.muted : c.primary, opacity: i === bars.length - 1 ? 1 : 0.7 }} />
          </View>)}
        </View>
        <View style={s.axis}>
          <Text style={[s.shrink, label]}>{bars[0].title}</Text>
          {bars.length > 1 && <Text style={[s.shrink, label, { textAlign: 'right' }]}>{bars[bars.length - 1].title}</Text>}
        </View>
      </View>;
    }
    case 'progress': {
      const percent = Math.round(block.value * 100);
      return <View accessible accessibilityRole="progressbar" accessibilityLabel={block.label}
        accessibilityValue={{ min: 0, max: 100, now: percent }} style={s.field}>
        <View style={s.axis}>
          <Text style={[body, s.shrink]}>{block.label}</Text>
          <Text style={[s.label, { color: c.primary }]}>{percent}%</Text>
        </View>
        <View style={[s.track, { backgroundColor: c.line }]}>
          <View style={[s.track, { backgroundColor: c.primary, width: `${percent}%` }]} />
        </View>
      </View>;
    }
    case 'input':
      return <View style={s.field}>
        <Text style={label}>{block.label}{block.required ? ' *' : ''}</Text>
        <TextInput editable={!form.blocked} accessibilityLabel={block.label + (block.required ? ', required' : '')}
          value={form.values.get(block.id) ?? ''} onChangeText={v => form.set(block.id, v)}
          placeholder={block.placeholder} placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false}
          style={[s.input, { backgroundColor: c.background, borderColor: c.line, color: c.text }]} />
      </View>;
    case 'toggle':
      return <View style={s.axis}>
        <Text style={[body, s.shrink]}>{block.label}</Text>
        <Switch accessibilityLabel={block.label} disabled={form.blocked} value={form.values.get(block.id) === 'true'}
          onValueChange={v => form.set(block.id, String(v))} trackColor={{ true: c.primary }} />
      </View>;
    case 'choice':
      return <View style={s.field}>
        <Text style={label}>{block.label}</Text>
        <View style={s.wrap}>
          {block.options.map(option => {
            const selected = option.id === form.values.get(block.id);
            return <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: form.blocked }}
              accessibilityLabel={block.label + ', ' + option.label} focusable={!form.blocked} disabled={form.blocked}
              onPress={() => form.set(block.id, option.id)}
              style={({ pressed }) => [s.control, s.item, { backgroundColor: selected ? c.primary : c.surface, opacity: pressed ? 0.7 : 1 }]}>
              <Text style={[s.action, { color: selected ? c.onPrimary : c.text }]}>{option.label}</Text>
            </Pressable>;
          })}
        </View>
      </View>;
    case 'button': case 'link': {
      const confirming = form.confirming === path && block.type === 'button';
      const disabled = form.blocked || (block.type === 'button' && !!block.disabled);
      const primary = block.type === 'button' && block.style === 'primary';
      const danger = block.type === 'button' && block.style === 'destructive';
      const ink = primary ? c.onPrimary : danger ? c.error : c.primary;
      const busy = form.busy === path;
      return <View style={s.field}>
        {confirming && <Text accessibilityRole="alert" style={body}>{block.confirm ?? block.label + '?'}</Text>}
        <Pressable accessibilityRole={block.type === 'button' ? 'button' : 'link'} accessibilityState={{ disabled, busy }}
          disabled={disabled} focusable={!disabled} onPress={() => void form.press(path, block)}
          style={({ pressed }) => [s.control, { backgroundColor: primary ? c.primary : c.surface, opacity: busy ? 1 : disabled ? 0.5 : pressed ? 0.7 : 1 }]}>
          <Text style={[s.action, { color: ink, opacity: busy ? 0 : 1 }]}>{block.label}{block.type === 'link' && ' ↗'}</Text>
          {busy && <ActivityIndicator style={StyleSheet.absoluteFill} color={ink} />}
          {block.type === 'link' && <Text style={[label, { textAlign: 'center' }]}>{linkHost(block.url)}</Text>}
        </Pressable>
        {confirming && <Pressable disabled={disabled} focusable={!disabled} accessibilityRole="button" onPress={form.cancel}
          style={({ pressed }) => [s.control, pressed && { backgroundColor: c.surface }]}><Text style={[s.action, { color: c.text }]}>Cancel</Text></Pressable>}
        {form.issue?.path === path && <Text accessibilityRole="alert" style={{ color: c.error }}>{form.issue.message}</Text>}
      </View>;
    }
  }
}

const s = StyleSheet.create({
  stack: { gap: 12, minWidth: 0 },
  field: { gap: 6 },
  axis: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  shrink: { flexShrink: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { flexBasis: 86, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  cell: { flexBasis: 124, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  panel: { borderRadius: 14, gap: 4, padding: 12, flexGrow: 1, borderWidth: StyleSheet.hairlineWidth },
  label: { fontSize: desktop ? 12 : 13, lineHeight: desktop ? 16 : 18, fontWeight: '500' },
  body: { fontSize: desktop ? 14 : 16, lineHeight: desktop ? 19 : 21 },
  title: { fontSize: desktop ? 18 : 20, lineHeight: desktop ? 23 : 25, fontWeight: '700', letterSpacing: -0.35 },
  number: { fontSize: desktop ? 21 : 23, fontWeight: '700', letterSpacing: -0.45, fontVariant: ['tabular-nums'] },
  plot: { height: 90, marginVertical: 6, flexDirection: 'row', justifyContent: 'space-around' },
  column: { flex: 1, maxWidth: 36 },
  track: { height: 7, borderRadius: 4 },
  input: { borderRadius: desktop ? 8 : 12, minHeight: desktop ? 32 : 44, borderWidth: 1,
    fontSize: desktop ? 14 : 16, paddingHorizontal: 11, paddingVertical: desktop ? 5 : 9 },
  control: { borderRadius: desktop ? 9 : 13, paddingVertical: desktop ? 7 : 10, minHeight: desktop ? 32 : 44,
    justifyContent: 'center', alignItems: 'center', paddingHorizontal: 10 },
  action: { textAlign: 'center', fontWeight: '600', fontSize: desktop ? 14 : 16 },
});
