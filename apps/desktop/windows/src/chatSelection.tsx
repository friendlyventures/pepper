import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Forward, LoaderCircle, Share, Trash2 } from 'lucide-react';
import { canForward } from '../../../mobile/forwarding';
import { galleryKey } from '../../../mobile/mediaGallery';
import { mediaLabel, type Message, type Person } from '../../../mobile/model';
import type { MessageSelection } from '../../../mobile/useMessageSelection';
import { useChat } from '../../../mobile/chatContext';
import { deletionImpact } from '../../shared/selectionDelete';
import { Glass } from './Glass';
import { Dialog } from './Dialog';
import { BubblePhoto } from './chatPhotos';
import { stackAspect } from './PhotoStack';
import { shareSelection } from './shareSelection';

type Props = { selection: MessageSelection };

function Mark({ checked }: { checked: boolean }) {
  return <span className="chat-mark" aria-hidden>
    {checked && <Check size={13} strokeWidth={3}/>}
  </span>;
}

export function RowCheck({ selection, message, album }: Partial<Props> & { message: Message; album?: readonly Message[] }) {
  const available = album?.filter(canForward);
  if (available ? !available.length : !canForward(message)) return null;
  const state = !!selection && (available ? available.every(selection.has) : selection.has(message));
  const label = available ? 'Select all ' + available.length + ' items' :
    [mediaLabel(message.image, message.attachment), message.body].filter(Boolean).join(' · ');
  return <button type="button" className="chat-row-check" role="checkbox"
    aria-checked={state} aria-label={label || 'Message'}
    inert={!selection} disabled={!selection || selection.busy}
    onClick={() => available ? selection?.toggleAlbum(available) : selection?.toggle(message)}>
    <Mark checked={state}/>
  </button>;
}

export function AlbumGrid({ selection, album }: Props & { album: readonly Message[] }) {
  return <div className="chat-select-grid" data-size={album.length} style={{ aspectRatio: stackAspect(album) }}>
    {album.map((item, index) => {
      const chosen = selection.has(item);
      return <div key={galleryKey(item)}>
        <div inert><BubblePhoto message={item} open={() => {}}/></div>
        <button type="button" role="checkbox" aria-checked={chosen}
          aria-label={['Photo ' + (index + 1) + ' of ' + album.length, item.body].filter(Boolean).join(' · ')}
          disabled={selection.busy || !canForward(item)} onClick={() => selection.toggle(item)}>
          {canForward(item) && <Mark checked={chosen}/>}
        </button>
      </div>;
    })}
  </div>;
}

export function SelectionActions({ selection, peer, forward }: Props & { peer: Person; forward: (messages: readonly Message[]) => void }) {
  const chat = useChat();
  const { messages, busy, deleteChoices } = selection;
  const [confirming, confirm] = useState<Pick<MessageSelection, 'messages' | 'deleteChoices'>>();
  const [sharing, setSharing] = useState(false);
  const [failed, setFailed] = useState('');
  const request = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => {
    setSharing(false);
    setFailed('');
    return () => { request.current = undefined; };
  }, [messages]);

  function cancelShare() {
    request.current = undefined;
    setSharing(false);
  }

  async function share() {
    if (busy || request.current || !messages.length) return;
    // A second attempt may share the very same array while an earlier
    // cancelled transfer is still unwinding in the native process.
    const token = request.current = Symbol();
    const active = () => request.current === token;
    setFailed('');
    setSharing(true);
    try {
      await shareSelection(chat, messages, active);
    } catch (error) {
      if (active() && !(error instanceof DOMException && error.name === 'AbortError')) {
        setFailed(error instanceof Error ? error.message : 'Couldn’t share. Try again.');
      }
    } finally {
      if (active()) cancelShare();
    }
  }

  const disabled = busy || sharing || !messages.length;
  return <>
    <div className="chat-select-actions">
      {(failed || selection.error) && <span role="alert" className="chat-glass"><Glass/>{failed || selection.error}</span>}
      <button className="chat-round chat-glass" aria-label="Delete selected messages" title="Delete"
        disabled={disabled || !selection.canDelete} onClick={() => confirm({ messages, deleteChoices })}><Glass/><Trash2 size={17}/></button>
      <button className="chat-round chat-glass" aria-label="Share selected messages" title="Share"
        disabled={disabled} onClick={share}><Glass/><Share size={17}/></button>
      <button className="chat-round chat-glass" aria-label="Forward selected messages" title="Forward"
        disabled={disabled || !selection.canForward} onClick={() => forward(messages)}><Glass/><Forward size={17}/></button>
    </div>
    {sharing && <Dialog data-glass="panel" className="chat-confirm" aria-label="Sharing" dismiss={cancelShare}>
      <div className="win-form">
        <span role="status"><LoaderCircle className="chat-spinner" size={16} aria-hidden/> Preparing to share…</span>
        <button data-initial-focus className="win-action" onClick={cancelShare}>Cancel</button>
      </div>
    </Dialog>}
    {confirming && (busy || (selection.canDelete && confirming.messages === messages)) &&
      <Dialog data-glass="panel" className="chat-confirm" aria-labelledby="bulk-delete-title" aria-describedby="bulk-delete-impact" busy={busy} dismiss={() => confirm(undefined)}>
        <div className="win-form">
          <h2 id="bulk-delete-title">{busy ? 'Deleting…' :
            confirming.messages.length === 1 ? 'Delete message?' : 'Delete ' + confirming.messages.length + ' messages?'}</h2>
          <p id="bulk-delete-impact">{deletionImpact(peer, busy ? confirming.deleteChoices : deleteChoices)}</p>
          {deleteChoices.map(choice => <button key={choice.scope} className="win-action danger"
            disabled={busy || confirming.messages !== messages} onClick={async () => {
              await selection.remove(choice.scope);
              confirm(undefined);
            }}>{choice.label}</button>)}
          <button data-initial-focus className="win-action" disabled={busy} onClick={() => confirm(undefined)}>Cancel</button>
        </div>
      </Dialog>}
  </>;
}
