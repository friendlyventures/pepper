import { useContext, useEffect, useRef, useState } from 'react';
import { CallAudio } from '../../shared/useCalls';
import { CircleArrowDown, File, FileArchive, Music2, Play, Square } from 'lucide-react';
import { canPreviewFile, fileKind } from '../../../mobile/filePreview';
import { DocumentCard } from './DocumentCard';
import { sizeLabel } from '../../shared/fileSize';
import { documentCard } from '../../shared/documentCard';
import { useChat } from '../../../mobile/chatContext';
import { attachmentLabel, isAudioFile, MAX_ATTACHMENT_BYTES } from '../../../mobile/attachments';
import type { AttachmentInfo, ChatsProps, Message } from '../../../mobile/model';
import { playVoice, saveAttachment, stopPlayback } from './attachmentIO';
import { transferDescription, useUpload, useDownload, type UploadState, type DownloadState } from '../../../mobile/useUpload';
import { TransferProgress } from './TransferProgress';

export function elapsed(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

// A slow download must not take over after the user has selected a different memo.
let currentVoice: AbortController | undefined;

export function stopVoicePreview() {
  currentVoice?.abort();
}

export function AttachmentControl({ info, load, save, preview, upload, download }: {
  info: AttachmentInfo; load?: () => Promise<string>; save?: () => Promise<void>; preview?: boolean;
  upload?: UploadState; download?: DownloadState;
}) {
  const [state, setState] = useState<'ready' | 'loading' | 'playing' | 'failed'>('ready');
  const request = useRef<AbortController | undefined>(undefined);
  const callAudio = useContext(CallAudio);
  const voice = info.kind === 'voice';
  const stopping = voice && (state === 'playing' || state === 'loading');
  const name = attachmentLabel(info);
  const label = voice ? (stopping ? 'Stop' : 'Play') + ' voice message' : 'Save ' + name + ' as…';
  const archive = !voice && fileKind(info.name) === 'archive';
  const details = voice ? elapsed(Math.ceil(info.durationMs / 1000)) :
    (preview && info.size > MAX_ATTACHMENT_BYTES ? 'Original file · ' :
      archive ? info.name.slice(info.name.lastIndexOf('.') + 1).toUpperCase() + ' · ' : '') + sizeLabel(info.size);
  const progress = upload ?? download;
  const Icon = voice ? stopping ? Square : Play : isAudioFile(info.name) ? Music2 :
    archive ? FileArchive : File;

  useEffect(() => () => request.current?.abort(), []);

  async function activate() {
    if (!save && !load) return;
    if (stopping) return request.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setState('loading');
    if (voice) {
      stopVoicePreview();
      currentVoice = controller;
      signal.onabort = () => {
        if (currentVoice === controller) {
          currentVoice = undefined;
          void stopPlayback();
        }
        setState('ready');
      };
    }
    try {
      if (save) {
        await save();
        if (!signal.aborted) setState('ready');
        return;
      }
      const jpeg = await load!();
      if (signal.aborted) return;
      if (voice) {
        setState('playing');
        await playVoice(jpeg, () => {
          if (signal.aborted) return;
          if (currentVoice === controller) currentVoice = undefined;
          setState('ready');
        });
      } else {
        await saveAttachment(info, jpeg);
        setState('ready');
      }
    } catch {
      if (currentVoice === controller) currentVoice = undefined;
      if (!signal.aborted) setState('failed');
    }
  }

  const content = <>
    <span className="chat-attachment-icon" data-archive={Icon === FileArchive || undefined}><Icon size={15} fill={voice || Icon === File ? 'currentColor' : 'none'}/></span>
    <span className="chat-attachment-name">
      <bdi>{name}</bdi>
      {upload?.cancel ? <small>{upload.label}{upload.route && <span className="chat-route">{upload.route}</span>}</small> :
        progress ? <small><TransferProgress state={progress} download={!upload}/></small> :
        <small role="status">{state === 'failed' ? 'Try again' : state === 'loading' ? 'Loading…' : state === 'playing' ? 'Playing · ' + details : details}</small>}
    </span>
  </>;
  if (preview && !voice) return <div className="chat-attachment" title={name}>{content}</div>;
  const primary = <button type="button" className="chat-attachment" onClick={activate}
    style={archive ? { width: documentCard.width } : undefined}
    aria-label={label + ' · ' + (progress ? transferDescription(progress) : details)} title={label}
    disabled={(!load && !save) || (voice ? callAudio : state === 'loading')}>
    {content}{!voice && <CircleArrowDown size={17}/>}
  </button>;
  return upload?.cancel ? <div className="chat-attachment-actions">
    {primary}<TransferProgress state={upload}/>
  </div> : primary;
}

export function AttachmentRow({ message, loadAttachment }: {
  message: Message; loadAttachment: ChatsProps['loadAttachment'];
}) {
  const { saveLargeFile } = useChat();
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
  return <AttachmentControl info={message.attachment} upload={upload} download={download}
    save={original && saveLargeFile && message.status !== 'queued' && message.status !== 'failed'
      ? () => saveLargeFile(message) : undefined}
    load={!original && loadAttachment ? () => loadAttachment(message) : undefined}/>;
}
