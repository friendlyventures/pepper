import React, { useContext, useState } from 'react';
import { ActionSheetIOS, findNodeHandle, Text, View } from 'react-native';
import type { ChatMuteMenu } from '../../../mobile/chatMuteMenu';
import { PresentCall, symbols } from './CallChooser';
import type { Person } from '../../../mobile/model';
import type { CallRecord } from '../../../mobile/calling';
import { callEventTime, recordLabel } from '../../shared/callDisplay';
import { callOptions, useCalls } from '../../shared/useCalls';
import { CallVideo } from './CallVideo';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { GlassButton } from './Glass';
import { Button, Glyph, MacPressable, s, useColors } from './ui';

const { size } = chatToolbar;
export const toolbarCircle = { width: size, height: size, borderRadius: size / 2, paddingHorizontal: 0, cursor: 'default' as const };

export function showMuteOptions(anchor: React.RefObject<View | null>, menu: ChatMuteMenu,
  tab?: { label: string; run: () => void }) {
  const target = anchor.current;
  if (!target) return;
  const options = tab ? [...menu.choices, tab] : menu.choices;
  ActionSheetIOS.showActionSheetWithOptions({
    anchor: findNodeHandle(target) ?? undefined,
    options: options.map(choice => choice.label),
  }, index => { if (target === anchor.current) options[index]?.run(); });
}

export function CallButton({ peer, source = 'history', record, selecting, search }: {
  peer: Person; source?: 'profile' | 'history'; record?: CallRecord; selecting?: boolean; search?: () => void;
}) {
  const c = useColors();
  const present = useContext(PresentCall);
  const profile = source === 'profile';
  const { prompt, start } = useCalls(peer, profile, !!CallVideo);
  const [error, setError] = useState<string>();
  const title = record && recordLabel(record);
  const clock = record && callEventTime(record.startedAt);
  const content = record && <>
    <Text numberOfLines={1} style={{ color: record.outcome === 'missed' ? c.error : c.text, fontSize: 12, fontWeight: '600' }}>{title}</Text>
    <Text style={{ color: c.muted, fontSize: 11 }}>{clock}</Text>
  </>;
  if (!prompt || selecting) return content;
  if (profile && !peer.group) {
    const actions = [...callOptions, ...(search ? [{ kind: 'search', title: 'Search this chat', short: 'Search' } as const] : [])];
    return <View style={{ marginVertical: 8, width: '100%', maxWidth: 420, alignSelf: 'center', gap: 8 }}>
      <View style={[s.row, { gap: 6 }]}>
        {actions.map(({ kind, short, title }) =>
          <MacPressable key={kind} accessibilityRole="button" accessibilityLabel={title}
            focusable highlight={c.selection} onPress={() => kind === 'search' ? search?.() : setError(start(kind))}
            style={({ pressed }) => [s.center, { flex: 1, height: 56, gap: 5,
              cursor: 'pointer', borderRadius: 13, backgroundColor: c.surface, opacity: pressed ? 0.65 : 1 }]}>
            <Glyph name={symbols[kind]} color={c.primary} size={18}/>
            <Text numberOfLines={1} style={{ color: c.primary, fontWeight: '600', fontSize: 12 }}>{short}</Text>
          </MacPressable>)}
      </View>
      {error && <Text accessibilityRole="alert" style={{ color: c.error, fontSize: 13 }}>{error}</Text>}
    </View>;
  }
  const Action = profile || record ? Button : GlassButton;
  return <View style={profile && { marginBottom: 8 }}>
    <Action toolbarButton label={(record ? title + ', ' + clock + '. ' : '') + 'Call ' + peer.name}
      style={record ? { minHeight: 40, borderRadius: 12, backgroundColor: c.surface } : profile ? undefined : toolbarCircle}
      onPress={() => present(prompt)}>
      {content ?? <View style={s.row}>
        <Glyph name="phone" size={16} color={c.primary}/>
        {profile && <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>Voice call</Text>}
      </View>}
    </Action>
  </View>;
}

export function ToolbarActions({ search, sidebar }: { search?: () => void; sidebar?: SidebarAction }) {
  const c = useColors();
  return <>
    {search && <GlassButton toolbarButton label="Search this chat" onPress={search} style={toolbarCircle}>
      <Glyph name="magnifyingglass" size={16} color={c.primary} />
    </GlassButton>}
    {sidebar && <GlassButton toolbarButton label={sidebar.hidden ? 'Show sidebar' : 'Hide sidebar'} onPress={sidebar.toggle} style={toolbarCircle}>
      <Glyph name="sidebar.left" size={18} color={c.primary} />
    </GlassButton>}
  </>;
}
