import { useLayoutEffect, useState } from 'react';
import { ChatContext } from '../../../../mobile/chatContext';
import type { MediaQuality } from '../../../../mobile/mediaQuality';
import { stageDesktopMedia } from '../../../shared/desktopMedia';
import { contacts, history } from '../../src/Demo';
import { Conversation } from '../../src/Conversation';
import { Settings } from '../../src/Settings';
import { makeChat } from './fixtures';
import river from './river.jpg?inline';

const caption = 'Sunset at the river';
const noop = () => {};

function draft() {
  const images = Array.from({ length: 2 }, () => stageDesktopMedia({
    jpeg: river.split(',')[1], width: 480, height: 320,
  }, {
    width: 3000, height: 2000,
    async prepare() { throw Error('Unexpected export in the quality picker'); },
  }));
  return new Map([[contacts[0].id, { images, text: caption }]]);
}

function button(selector: string) {
  const item = document.querySelector<HTMLElement>(selector);
  if (!item) throw Error('Missing quality control ' + selector);
  return item;
}

function Quality({ settings = false, draftOnly = false, batch = false }: {
  settings?: boolean; draftOnly?: boolean; batch?: boolean;
}) {
  const [photoQuality, setPhotoQuality] = useState<MediaQuality>('standard');
  const [videoQuality, setVideoQuality] = useState<MediaQuality>('standard');
  const [drafts] = useState(draft);
  const [positions] = useState(() => new Map());
  const chat = makeChat({
    contacts, messages: history(), canSyncMediaQuality: true, photoQuality, videoQuality, setPhotoQuality, setVideoQuality,
  });

  useLayoutEffect(() => {
    if (draftOnly) return;
    if (settings) {
      button('[data-testid="open-media-quality"]').click();
    } else {
      button('[aria-label="Preview photo 1"]').click();
    }
    const frame = requestAnimationFrame(() => {
      if (settings) {
        button('[data-testid="photo-quality-high"]').click();
        button('[data-testid="video-quality-dataSaver"]').click();
        button('[data-testid="open-media-quality"]').scrollIntoView({ block: 'center' });
      } else {
        const high = button('.draft-quality input[value="high"]');
        high.focus();
        high.click();
        if (batch) button('.draft-quality-scope input').click();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [settings, draftOnly, batch]);

  return <ChatContext.Provider value={chat}>
    {settings ? <Settings visible onProfile={noop} onInvitations={noop} onSaved={noop} /> :
      <Conversation peer={contacts[0]} drafts={drafts} positions={positions} focused covered={false}
        inlineSearch={false} find={noop} handled={noop} />}
  </ChatContext.Provider>;
}

export const cases = {
  'quality-settings-375': () => <Quality settings />,
  'quality-settings-930': () => <Quality settings />,
  'quality-draft-375': () => <Quality draftOnly />,
  'quality-draft-930': () => <Quality draftOnly />,
  'quality-item-375': () => <Quality />,
  'quality-item-930': () => <Quality />,
  'quality-batch-375': () => <Quality batch />,
  'quality-batch-930': () => <Quality batch />,
};
