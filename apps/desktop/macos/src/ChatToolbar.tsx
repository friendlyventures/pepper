import React from 'react';
import { chatToolbar, type SidebarAction } from '../../shared/transcript';
import { Glass } from './Glass';
import { Button, Glyph, useColors } from './ui';

const { size } = chatToolbar;
export const toolbarCircle = { width: size, height: size, borderRadius: size / 2, paddingHorizontal: 0, cursor: 'default' as const };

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
