import React, { useRef } from 'react';
import { ActionSheetIOS, findNodeHandle, View } from 'react-native';
import type { Person } from '../../../mobile/model';
import { useCalls } from '../../shared/useCalls';
import { CallVideo } from './CallVideo';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { Glass } from './Glass';
import { Button, Glyph, useColors } from './ui';

const { size } = chatToolbar;
export const toolbarCircle = { width: size, height: size, borderRadius: size / 2, paddingHorizontal: 0, cursor: 'default' as const };

export function CallButton({ peer, inChat = false }: { peer: Person; inChat?: boolean }) {
  const c = useColors();
  const anchor = useRef<View>(null);
  const { start, callChoices, roster } = useCalls(peer, inChat ? 'chat' : 'history', !!CallVideo);
  if (!start) return null;
  return <View ref={anchor} collapsable={false}>
    <Glass toolbarButton>
      <Button label={`Call ${peer.name}`} style={toolbarCircle} onPress={() => {
        ActionSheetIOS.showActionSheetWithOptions({
          options: [...roster.map(member => member.name), ...callChoices.map(choice => choice.label)],
          disabledButtonIndices: roster.map((_, index) => index),
          anchor: findNodeHandle(anchor.current) ?? undefined,
        }, index => {
          const choice = callChoices[index - roster.length];
          if (anchor.current && choice) start(choice.kind);
        });
      }}>
        <Glyph name="phone" size={16} color={c.primary} />
      </Button>
    </Glass>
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
