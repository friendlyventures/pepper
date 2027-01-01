import { useEffect, useRef, useState } from 'react';
import { VoiceMemo } from './VoiceMemo';
export { stopVoiceMemo as stopVoicePreview } from '../../../mobile/voiceMemo';
import { CircleArrowDown, File, FileArchive, Music2 } from 'lucide-react';
import { canPreviewFile, fileKind } from '../../../mobile/filePreview';
import { DocumentCard } from './DocumentCard';
import { sizeLabel } from '../../shared/fileSize';
import { documentCard } from '../../shared/documentCard';
import { useVoicePeek } from '../../../mobile/voiceMemo';
import { useChat } from '../../../mobile/chatContext';
import { attachmentLabel, isAudioFile, MAX_ATTACHMENT_BYTES } from '../../../mobile/attachments';
import type { AttachmentInfo, ChatsProps, Message } from '../../../mobile/model';
import { saveAttachment } from './attachmentIO';
import { transferDescription, useUpload, useDownload, type UploadState, type DownloadState } from '../../../mobile/useUpload';
import { TransferProgress } from './TransferProgress';

type AttachmentProps = {
  voiceTranscript?: string; searchTerm?: string;
  identity?: string; peek?: import('../../../mobile/voiceMemo').VoicePeek;
  info: AttachmentInfo; load?: () => Promise<string>; save?: () => Promise<void>; preview?: boolean;
  upload?: UploadState; download?: DownloadState;
};

export function AttachmentControl(props: AttachmentProps) {
  return props.info.kind === 'voice'
    ? <VoiceMemo {...props} durationMs={props.info.durationMs}/>
    : <FileControl {...props} info={props.info}/>;
}

function FileControl({ info, load, save, preview, upload, download }:
  AttachmentProps & { info: Extract<AttachmentInfo, { kind: 'file' }> }) {
  const [state, setState] = useState<'ready' | 'loading' | 'failed'>('ready');
  const request = useRef<AbortController | undefined>(undefined);
  const name = attachmentLabel(info);
  const label = 'Save ' + name + ' as…';
  const archive = fileKind(info.name) === 'archive';
  const details = (preview && info.size > MAX_ATTACHMENT_BYTES ? 'Original file · ' :
    archive ? info.name.slice(info.name.lastIndexOf('.') + 1).toUpperCase() + ' · ' : '') + sizeLabel(info.size);
  const progress = upload ?? download;
  const Icon = isAudioFile(info.name) ? Music2 : archive ? FileArchive : File;

  useEffect(() => () => request.current?.abort(), []);

  async function activate() {
    if (!save && !load) return;
    const controller = new AbortController();
    request.current = controller;
    setState('loading');
    try {
      if (save) await save();
      else {
        const jpeg = await load!();
        if (controller.signal.aborted) return;
        await saveAttachment(info, jpeg);
      }
      setState('ready');
    } catch {
      if (!controller.signal.aborted) setState('failed');
    }
  }

  const content = <>
    <span className="chat-attachment-icon" data-archive={Icon === FileArchive || undefined}><Icon size={15} fill={Icon === File ? 'currentColor' : 'none'}/></span>
    <span className="chat-attachment-name">
      <bdi>{name}</bdi>
      {upload?.cancel ? <small>{upload.label}{upload.route && <span className="chat-route">{upload.route}</span>}</small> :
        progress ? <small><TransferProgress state={progress} download={!upload}/></small> :
        <small role="status">{state === 'failed' ? 'Try again' : state === 'loading' ? 'Loading…' : details}</small>}
    </span>
  </>;
  if (preview) return <div className="chat-attachment" title={name}>{content}</div>;
  const primary = <button type="button" className="chat-attachment" onClick={activate}
    style={archive ? { width: documentCard.width } : undefined}
    aria-label={label + ' · ' + (progress ? transferDescription(progress) : details)} title={label}
    disabled={(!load && !save) || state === 'loading'}>
    {content}<CircleArrowDown size={17}/>
  </button>;
  return upload?.cancel ? <div className="chat-attachment-actions">
    {primary}<TransferProgress state={upload}/>
  </div> : primary;
}

export function AttachmentRow({ message, loadAttachment, searchTerm }: {
  searchTerm?: string;
  message: Message; loadAttachment: ChatsProps['loadAttachment'];
}) {
  const { saveLargeFile } = useChat();
  const peek = useVoicePeek(message, true);
  const upload = useUpload(message);
  const download = useDownload(message);
  if (!message.attachment) return null;
  const original = message.attachment.kind === 'file' && message.attachment.size > MAX_ATTACHMENT_BYTES;
  if (message.attachment.kind === 'file' && canPreviewFile(message.attachment) &&
      message.status !== 'queued' && message.status !== 'failed' &&
      (original ? saveLargeFile : loadAttachment)) {
    return <DocumentCard key={JSON.stringify([message.sender, message.recipient, message.id])}
      message={message} info={message.attachment} download={download}/>;
  }
  return <AttachmentControl identity={JSON.stringify([message.sender, message.recipient, message.id])}
    voiceTranscript={message.voiceTranscript} searchTerm={searchTerm}
    peek={peek}
    info={message.attachment} upload={upload} download={download}
    save={original && saveLargeFile && message.status !== 'queued' && message.status !== 'failed'
      ? () => saveLargeFile(message) : undefined}
    load={!original && loadAttachment ? () => loadAttachment(message) : undefined}/>;
}
