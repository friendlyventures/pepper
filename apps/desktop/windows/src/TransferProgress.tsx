import type { AlbumRow } from '../../../mobile/albums';
import type { Message } from '../../../mobile/model';
import { transferDescription, useDownload, useUpload, type DownloadState, type UploadState } from '../../../mobile/useUpload';

export function TransferProgress({ state, download = false }: {
  state: UploadState | DownloadState; download?: boolean;
}) {
  const { phase, label, fraction } = state;
  const description = transferDescription(state);
  const route = state.route && <span className="chat-route">{state.route}</span>;
  const measured = (phase === 'uploading' || phase === 'downloading') && fraction !== undefined;
  const percent = measured ? Math.round(fraction * 100) : undefined;
  const position = 'position' in state && state.position;
  const upload = 'cancel' in state ? state : undefined;
  const content = <>
    <svg viewBox="0 0 22 22" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="10" opacity=".35"/>
      {phase !== 'queued' && <circle key={phase} className={measured ? 'chat-arc' : 'chat-spinner'}
        cx="11" cy="11" r="10" pathLength="100" strokeDasharray="100"
        strokeDashoffset={measured ? 100 * (1 - fraction) : 74}/>}
      <path d={upload?.cancel ? 'M7 7l8 8M7 15l8-8' : download ? 'M11 7v8m-4-4 4 4 4-4' : 'M11 15V7m-4 4 4-4 4 4'}/>
    </svg>
    <span>{label}{route}</span>
    {position && <span className="chat-transfer-compact">
      {percent === undefined ? label.split(' · ', 1)[0] : percent + '% · ' + position}
      {route}
    </span>}
  </>;
  // Remount the button when the queue advances, even with the same slide visible.
  if (upload?.cancel) return <button key={upload.submissionId} className="chat-transfer"
    type="button" onClick={upload.cancel} aria-label={'Cancel upload, ' + description}
    title={state.route ? 'Cancel upload · ' + description : 'Cancel upload'}>
    {content}
  </button>;
  return <span className="chat-transfer" data-download={download || undefined} role="progressbar"
    aria-label={description} title={state.route && description} aria-valuenow={percent}>{content}</span>;
}

// Subscribe independently so byte updates don't redraw the album or player.
export function PhotoUpload({ row }: { row: AlbumRow }) {
  const upload = useUpload(row);
  return upload && <TransferProgress state={upload}/>;
}

export function PhotoDownload({ message }: { message: Message }) {
  const download = useDownload(message);
  return <TransferProgress download state={download ?? { phase: 'connecting', label: 'Loading…' }}/>;
}
