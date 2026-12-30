/// <reference lib="esnext.typedarrays" />
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, CircleArrowDown, FileText, FileType, X } from 'lucide-react';
import { documentCard as card } from '../../shared/documentCard';
import { sizeLabel } from '../../shared/fileSize';
import { MAX_ATTACHMENT_BYTES } from '../../../mobile/attachments';
import { useChat } from '../../../mobile/chatContext';
import { fileKind, readPreviewFile, type FilePreview } from '../../../mobile/filePreview';
import { useFilePreview } from '../../../mobile/useFilePreview';
import type { AttachmentInfo, Message } from '../../../mobile/model';
import type { DownloadState } from '../../../mobile/useUpload';
import { isLinux } from './platform';
import { Dialog } from './Dialog';
import { TransferProgress } from './TransferProgress';
import { saveAttachment } from './attachmentIO';
import { largeFiles, openDocumentWith } from './shell';
import { PdfPages } from './PdfPages';
import './document.css';

type Document = Extract<AttachmentInfo, { kind: 'file' }>;

// Saving from an open preview must work offline, including a chunked PDF.
// Keep the native Save As and quarantine checks on both paths.
async function saveCopy(info: Document, data: string) {
  if (info.size <= MAX_ATTACHMENT_BYTES) return saveAttachment(info, data);
  const id = await largeFiles.begin(info.name, info.size);
  if (!id) return;
  try {
    const bytes = Uint8Array.fromBase64(data);
    const chunk = 1024 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      await largeFiles.write(id, offset, bytes.subarray(offset, offset + chunk).toBase64());
    }
    await largeFiles.finish(id);
  } catch (error) {
    await largeFiles.abort(id).catch(() => {});
    throw error;
  }
}

type Content = { data: string; text?: string };

// Only a visible card should ask the node for artwork. Keep its measured
// height once loaded, even if it scrolls out of the viewport.
function VisiblePreview({ message, show }: { message: Message; show: (value: FilePreview) => void }) {
  const preview = useFilePreview(message);
  useEffect(() => { if (preview) show(preview); }, [preview, show]);
  return null;
}

export function DocumentCard({ message, info, download }: {
  message: Message; info: Document; download?: DownloadState;
}) {
  const chat = useChat();
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState<FilePreview>();
  useEffect(() => {
    if (preview || !chat.loadFilePreview) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, [preview, chat.loadFilePreview]);
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<Content>();
  const [busy, setBusy] = useState<'loading' | 'saving' | 'choosing'>();
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const kind = fileKind(info.name);
  const needsReader = kind === 'epub' || kind === 'office';
  const type = info.name.slice(info.name.lastIndexOf('.') + 1).toUpperCase();
  const details = [type, preview?.pages && preview.pages + (preview.pages === 1 ? ' page' : ' pages'), sizeLabel(info.size)]
    .filter(Boolean).join(' · ');
  const thumbnail = preview?.thumbnail && 'data:image/jpeg;base64,' + preview.thumbnail;
  const Icon = kind === 'epub' ? BookOpen : kind === 'text' ? FileText : FileType;
  const guarded = busy === 'saving' || busy === 'choosing';
  function dismiss() {
    request.current?.abort();
    request.current = null;
    setBusy(undefined);
    setContent(undefined);
    setOpen(false);
    setError('');
  }

  async function perform(action: 'view' | 'save' | 'reader') {
    if (request.current) return;
    setError('');
    if (action === 'view') {
      setOpen(true);
      // Show the cover first. Do not download a novel just to display its art.
      if (needsReader) return;
    }
    const controller = new AbortController();
    request.current = controller;
    const active = () => !controller.signal.aborted;
    setBusy(action === 'save' ? 'saving' : 'loading');
    try {
      if (action === 'save' && !content && info.size > MAX_ATTACHMENT_BYTES) {
        await chat.saveLargeFile!(message);
        return;
      }
      const data = content?.data ?? await readPreviewFile(chat, message, active);
      if (!active()) return;
      if (action === 'save') await saveCopy(info, data);
      else if (action === 'reader') {
        setContent({ data });
        setBusy('choosing');
        await openDocumentWith(info.name, data);
      } else {
        setContent({ data });
        if (kind === 'text') {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.fromBase64(data));
          if (text.includes('\0')) throw Error('Invalid text');
          setContent({ data, text });
        }
      }
    } catch {
      if (active()) setError(action === 'save' ? 'Couldn’t save file' :
        action === 'reader' ? 'Couldn’t open in another app' : 'Preview unavailable');
    } finally {
      if (active()) {
        request.current = null;
        setBusy(undefined);
      }
    }
  }

  return <div ref={element} className="chat-document" style={{ width: card.width }}>
    {visible && !preview && <VisiblePreview message={message} show={setPreview}/>}
    <button type="button" className="chat-attachment" onClick={() => perform('view')}
      disabled={!!busy && !open} aria-haspopup="dialog" aria-label={'Preview ' + info.name + ' · ' + details} title={info.name}>
      {kind === 'pdf' && thumbnail && <img className="document-page" alt="" src={thumbnail} height={card.heroHeight}/>}
      <span className="document-info">
        {needsReader && thumbnail ? <img className="document-cover" alt="" src={thumbnail} width={card.coverWidth} height={card.coverHeight}/> :
          <span className="chat-attachment-icon" data-kind={kind} style={{ width: card.iconSize, height: card.iconSize }}>
            <Icon size={18}/>
          </span>}
        <span className="chat-attachment-name">
          <bdi>{info.name}</bdi>
          {download ? <small><TransferProgress state={download} download/></small> :
            <small role="status">{!open && (error || (busy && 'Saving…')) || details}
              {preview?.excerpt && <bdi> · {preview.excerpt}</bdi>}</small>}
        </span>
      </span>
    </button>
    <button type="button" className="document-save" title="Save a copy" disabled={!!busy}
      aria-label={'Save ' + info.name + ' as…'} onClick={() => perform('save')}><CircleArrowDown size={19}/></button>
    {open && createPortal(<Dialog className="document-viewer" aria-label={info.name} busy={guarded} dismiss={dismiss}
      onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      <header>
        <bdi title={info.name}>{info.name}</bdi>
        <button aria-label="Close preview" title="Close" data-initial-focus="true" disabled={guarded} onClick={dismiss}><X size={18}/></button>
      </header>
      {needsReader ? <div className="document-book">
        {thumbnail ? <img alt="" src={thumbnail}/> : <Icon size={58}/>}
        <span>{details}</span>
        <button type="button" disabled={!!busy} onClick={() => perform('reader')}>{isLinux ? 'Show in Files' : 'Open with…'}</button>
      </div> : content?.text !== undefined ?
        <pre dir="auto" tabIndex={0}>{content.text}</pre> :
        content && kind === 'pdf' ? <PdfPages data={content.data}/> : null}
      {busy === 'loading' && <div role="status">{download ? <TransferProgress state={download} download/> : 'Loading…'}</div>}
      {error && <div role="alert">{error}</div>}
      <footer><button type="button" disabled={!!busy} onClick={() => perform('save')}>
        <CircleArrowDown size={17}/>{busy === 'saving' ? 'Saving…' : 'Save a copy'}
      </button></footer>
    </Dialog>, document.body)}
  </div>;
}
