import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, Pause, Play } from 'lucide-react';
import { useVoiceExcerpt, type VoiceText } from '../../../mobile/useVoiceExcerpt';
import { type VoicePeek, memoDuration, memoRates, memoTime, useVoiceMemo } from '../../../mobile/voiceMemo';
import { type DownloadState, type UploadState } from '../../../mobile/useUpload';
import { CallAudio } from '../../shared/useCalls';
import * as io from './attachmentIO';
import { TransferProgress } from './TransferProgress';
import './voiceMemo.css';

const count = 48;

export function Waveform({ bars, progress }: { bars: number[]; progress?: number }) {
  const offset = count - bars.length;
  return <svg className="voice-wave" aria-hidden viewBox="0 0 192 32" preserveAspectRatio="none">
    {Array.from({ length: count }, (_, index) => {
      const height = Math.max(3, Math.round((bars[index - offset] ?? 0) * 30));
      const faded = index < offset || (progress !== undefined && index + .5 > progress * count);
      return <rect key={index} x={index * 4 + .5} y={(32 - height) / 2} rx={1.5} width={3}
        height={height} opacity={faded ? .32 : 1}/>;
    })}
  </svg>;
}

function Transcript(props: VoiceText) {
  const { expanded, toggle, excerpt, lines } = useVoiceExcerpt(props);
  const copy = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);

  useLayoutEffect(() => {
    const element = copy.current;
    if (!element) return;
    const measure = () => {
      setLong(element.scrollHeight > lines * parseFloat(getComputedStyle(element).lineHeight) + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.text, excerpt, lines]);

  return <div className="voice-transcript">
    <div className="voice-heading">{props.label}</div>
    <div ref={copy} className="voice-copy" dir="auto" data-lines={expanded ? undefined : lines}>
      {excerpt ? <>{excerpt.before}<mark>{excerpt.match}</mark>{excerpt.after}</> : props.text}
    </div>
    {(long || excerpt?.clipped) && <button type="button" aria-expanded={expanded}
      aria-label={expanded ? 'Show less transcript' : 'Show more transcript'} onClick={toggle}>
      {expanded ? 'Show Less' : 'Show More'}
    </button>}
  </div>;
}

export function VoiceMemo({ durationMs, identity, load, peek, preview, upload, download, voiceTranscript, searchTerm }: {
  voiceTranscript?: string; searchTerm?: string;
  durationMs: number; identity?: string; load?: () => Promise<string>; preview?: boolean;
  peek?: VoicePeek; upload?: UploadState; download?: DownloadState;
}) {
  const blocked = useContext(CallAudio);
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!peek) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, [peek]);
  const memo = useVoiceMemo({ io, durationMs, load, peek: visible ? peek : undefined, blocked, preview, identity, voiceTranscript });
  const [previewMs, setPreviewMs] = useState<number>();
  const dragging = useRef(false);
  const busy = memo.state === 'loading';
  const playing = memo.state === 'playing';
  const active = playing || memo.state === 'paused';
  const disabled = !load || blocked;
  const action = busy ? 'Cancel loading' : playing ? 'Pause' : active ? 'Resume' : 'Play';
  const Icon = busy ? LoaderCircle : playing ? Pause : Play;
  const total = memoDuration(durationMs);
  const ms = previewMs ?? memo.positionMs;
  const clock = active || previewMs !== undefined ? memoTime(ms) : total;
  const transfer = upload ?? download;
  const stop = memo.stop;
  const ownsAudio = busy || active;

  // Alt+Tab can leave Pepper visible. Lock, suspend and tray instead
  // invalidate even a pending download, including in the profile media list.
  useLayoutEffect(() => {
    if (!ownsAudio) return;
    function check() { if (!io.voiceVisible()) void stop(); }
    document.addEventListener('visibilitychange', check);
    document.addEventListener('pepper-window-visibility', check);
    check();
    return () => {
      document.removeEventListener('visibilitychange', check);
      document.removeEventListener('pepper-window-visibility', check);
    };
  }, [ownsAudio, stop]);

  return <div ref={element} className="voice-memo" dir="ltr" onClick={event => event.stopPropagation()}>
    <div className="voice-controls">
      <button type="button" className="chat-attachment-icon" disabled={disabled}
        aria-label={action + ' voice message · ' + total} title={action}
        onClick={() => busy ? void memo.stop() : memo.toggle()}>
        <Icon size={15} className={busy ? 'chat-spinner' : ''} fill={busy ? 'none' : 'currentColor'}/>
      </button>
      <div className="voice-track">
        <Waveform bars={memo.bars} progress={previewMs !== undefined ? previewMs / durationMs :
          active ? memo.progress : undefined}/>
        <input aria-label="Seek voice message" aria-valuetext={memoTime(ms) + ' of ' + total}
          disabled={disabled || busy} type="range" min="0" max={durationMs} step="1" value={Math.round(ms)}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            dragging.current = true;
          }}
          onChange={event => {
            const value = event.currentTarget.valueAsNumber;
            if (dragging.current) setPreviewMs(value);
            else memo.seek(value / durationMs);
          }}
          onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (!event.repeat) memo.toggle();
              return;
            }
            const delta = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -5000 :
              event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 5000 : 0;
            if (!delta) return;
            event.preventDefault();
            memo.seek(Math.min(1, Math.max(0, (ms + delta) / durationMs)));
          }}
          onPointerUp={event => {
            if (!event.isPrimary || event.button !== 0 || !dragging.current) return;
            dragging.current = false;
            memo.seek(event.currentTarget.valueAsNumber / durationMs);
            setPreviewMs(undefined);
          }}
          onLostPointerCapture={() => { dragging.current = false; setPreviewMs(undefined); }}/>
      </div>
      <span className="voice-info">
        {active && <select aria-label="Playback speed" title="Playback speed" value={memo.rate}
          onChange={event => memo.setRate(Number(event.currentTarget.value))}>
          {memoRates.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>}
        <span>{clock}</span>
      </span>
    </div>
    {transfer && <TransferProgress state={transfer} download={!upload}/>}
    {!!memo.error && <small role="alert">{memo.error}</small>}
    {!!memo.transcript && <Transcript key={identity} text={memo.transcript} label={memo.transcriptLabel} searchTerm={searchTerm}/>}
  </div>;
}
