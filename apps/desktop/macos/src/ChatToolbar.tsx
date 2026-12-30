import React, { useRef } from 'react';
import { ActionSheetIOS, Alert, findNodeHandle, Text, View } from 'react-native';
import type { Person } from '../../../mobile/model';
import type { CallRecord } from '../../../mobile/calling';
import { callEventTime, recordLabel } from '../../shared/callDisplay';
import { useCalls } from '../../shared/useCalls';
import { CallVideo } from './CallVideo';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { Glass } from './Glass';
import { Button, Glyph, s, useColors } from './ui';

const { size } = chatToolbar;
export const toolbarCircle = { width: size, height: size, borderRadius: size / 2, paddingHorizontal: 0, cursor: 'default' as const };

export function CallButton({ peer, source = 'history', record, selecting }: {
  peer: Person; source?: 'chat' | 'profile' | 'history'; record?: CallRecord; selecting?: boolean;
}) {
  const c = useColors();
  const anchor = useRef<View>(null);
  const { start, callChoices, roster, unavailable } = useCalls(peer, source, !!CallVideo);
  const title = record && recordLabel(record);
  const clock = record && callEventTime(record.startedAt);
  const content = record && <>
    <Text numberOfLines={1} style={{ color: record.outcome === 'missed' ? c.error : c.text, fontSize: 12, fontWeight: '600' }}>{title}</Text>
    <Text style={{ color: c.muted, fontSize: 11 }}>{clock}</Text>
  </>;
  if (!start || selecting) return content;
  const profile = source === 'profile';
  const button = <Button label={(record ? title + ', ' + clock + '. ' : '') + 'Call ' + peer.name}
    style={record ? { minHeight: 40, borderRadius: 12, backgroundColor: c.surface } : profile ? undefined : toolbarCircle} onPress={() => {
    const reason = unavailable();
    if (reason) return Alert.alert('Call unavailable', reason);
    const info = roster.map(member => member.name);
    ActionSheetIOS.showActionSheetWithOptions({
      options: [...info, ...callChoices.map(choice => choice.label)],
      disabledButtonIndices: info.map((_, index) => index),
      anchor: findNodeHandle(anchor.current) ?? undefined,
    }, index => {
      const choice = callChoices[index - info.length];
      if (!anchor.current || !choice) return;
      const stale = start(choice.kind);
      if (stale) Alert.alert('Call unavailable', stale);
    });
  }}>
    {content ?? <View style={s.row}>
      <Glyph name="phone" size={16} color={c.primary}/>
      {profile && <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>Call</Text>}
    </View>}
  </Button>;
  return <View ref={anchor} collapsable={false} style={profile && { marginBottom: 8 }}>
    {profile || record ? button : <Glass toolbarButton>{button}</Glass>}
  </View>;
}

export function ToolbarActions({ search, sidebar }: { search?: () => void; sidebar?: SidebarAction }) {
  const c = useColors();
  return <>
    {search && <Glass toolbarButton>
      <Button label="Search this chat" onPress={search} style={toolbarCircle}>
        <Glyph name="magnifyingglass" size={16} color={c.primary} />
      </Button>
    </Glass>}
    {sidebar && <Glass toolbarButton>
      <Button label={sidebar.hidden ? 'Show sidebar' : 'Hide sidebar'} onPress={sidebar.toggle} style={toolbarCircle}>
        <Glyph name="sidebar.left" size={18} color={c.primary} />
      </Button>
    </Glass>}
  </>;
}
