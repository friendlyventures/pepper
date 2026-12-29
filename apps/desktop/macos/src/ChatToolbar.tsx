import React, { useRef } from 'react';
import { ActionSheetIOS, Alert, findNodeHandle, Text, View } from 'react-native';
import type { Person } from '../../../mobile/model';
import { useCalls } from '../../shared/useCalls';
import { CallVideo } from './CallVideo';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { Glass } from './Glass';
import { Button, Glyph, s, useColors } from './ui';

const { size } = chatToolbar;
export const toolbarCircle = { width: size, height: size, borderRadius: size / 2, paddingHorizontal: 0, cursor: 'default' as const };

export function CallButton({ peer, source = 'history' }: { peer: Person; source?: 'chat' | 'profile' | 'history' }) {
  const c = useColors();
  const anchor = useRef<View>(null);
  const { start, callChoices, roster, unavailable, notice } = useCalls(peer, source, !!CallVideo);
  if (!start) return null;
  const profile = source === 'profile';
  const button = <Button label={`Call ${peer.name}`} style={profile ? undefined : toolbarCircle} onPress={() => {
    const reason = unavailable();
    if (reason) return Alert.alert('Call unavailable', reason);
    // AppKit ignores the action sheet message. Keep the notice in the
    // anchored menu itself, wrapped into short, non-selectable rows.
    const info = notice?.match(/\S.{0,33}(?=\s|$)|\S+/g) ?? roster.map(member => member.name);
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
    <View style={s.row}>
      <Glyph name="phone" size={16} color={c.primary}/>
      {profile && <Text style={{ color: c.primary, fontSize: 13, fontWeight: '600' }}>Call</Text>}
    </View>
  </Button>;
  return <View ref={anchor} collapsable={false} style={profile && { marginBottom: 8 }}>
    {profile ? button : <Glass toolbarButton>{button}</Glass>}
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
