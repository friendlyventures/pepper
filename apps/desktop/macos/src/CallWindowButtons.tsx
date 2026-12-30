import React from 'react';
import { GlassButton } from './Glass';
import { Glyph } from './ui';

export function CallWindowButtons({ open }: { open(fullScreen: boolean): void }) {
  function button(fullScreen: boolean, label: string, icon: string) {
    return <GlassButton dark label={label} {...{ tooltip: label }} onPress={() => open(fullScreen)}
      style={{ width: 36, height: 36, cursor: 'pointer' }}>
      <Glyph name={icon} color="white" size={16}/>
    </GlassButton>;
  }
  return <>
    {button(false, 'Open in new window', 'arrow.up.forward.square')}
    {button(true, 'Full screen', 'arrow.up.left.and.arrow.down.right')}
  </>;
}
