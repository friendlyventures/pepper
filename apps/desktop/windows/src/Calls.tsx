import { useLayoutEffect, useRef } from 'react';
import { ChevronDown, ChevronLeft, Headphones, Mic, MicOff, Phone, PhoneOff, Video, Volume2 } from 'lucide-react';
import type { CallActions } from '../../../mobile/calling';
import { callDate, callStripHeight, privacyAction, recordLabel } from '../../shared/callDisplay';
import { splitSidebar } from '../../shared/inboxLayout';
import { type CallDisplay, useCallHistory, useCallStatus } from '../../shared/useCalls';
import { Avatar } from './Avatar';
import { CallButton } from './PeerProfile';
import { Dialog } from './Dialog';
import { stopVoicePreview } from './AttachmentRow';
import { stopPlayback } from './attachmentIO';
import './calls.css';

export function CallPrivacy({ privacy, name }: { privacy: NonNullable<CallActions['privacy']>; name: string }) {
  return <Dialog className="call-privacy" aria-labelledby="call-privacy-title" aria-describedby="call-privacy-description"
    dismiss={privacy.cancel} onKeyDown={event => {
      // Don't let the browser dismiss the ringing dialog underneath as well.
      if (event.key !== 'Escape' && event.key !== 'BrowserBack' && !(event.altKey && event.key === 'ArrowLeft')) return;
      event.preventDefault();
      event.stopPropagation();
      privacy.cancel();
    }}>
    <h2 id="call-privacy-title">{privacy.title}</h2>
    <div id="call-privacy-description">
      <strong>{privacyAction(privacy)} <bdi>{name}</bdi></strong>
      <p>{privacy.message}</p>
    </div>
    <div className="win-buttons">
      <button className="win-action" data-initial-focus onClick={privacy.cancel}>Cancel</button>
      <button className="win-action primary" onClick={privacy.continue}>Continue</button>
    </div>
  </Dialog>;
}

function pauseAudible(target: EventTarget | null) {
  if (target instanceof HTMLVideoElement && !target.srcObject && !target.muted && target.volume > 0) {
    target.pause();
  }
}

export async function releasePlayback() {
  stopVoicePreview();
  document.querySelectorAll('video').forEach(pauseAudible);
  await stopPlayback();
}

export function useCallVideoFocus(audio: boolean) {
  useLayoutEffect(() => {
    if (!audio) return;
    const pause = (event: Event) => pauseAudible(event.target);
    const controller = new AbortController();
    for (const event of ['play', 'volumechange']) {
      document.addEventListener(event, pause, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
  }, [audio]);
}

export function CallHistory({ calls, split, select }: {
  calls: CallActions; split: boolean; select: (peer: string) => void;
}) {
  const { rows, missed, filter } = useCallHistory(calls);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const prior = document.activeElement === document.body
      ? document.querySelector('.win-menu-trigger') : document.activeElement;
    back.current?.focus({ preventScroll: true });
    return () => {
      // The main pane may still be inert until this commit finishes.
      queueMicrotask(() => {
        if (document.activeElement === document.body && prior instanceof HTMLElement && prior.isConnected) {
          prior.focus({ preventScroll: true });
        }
      });
    };
  }, []);
  return <section aria-label="Calls" className="call-history" style={{
    ...(split && splitSidebar), marginTop: calls.current?.minimized ? callStripHeight : 0,
  }}>
    <header>
      <button ref={back} className="win-icon" aria-label="Back to chats" onClick={() => calls.closeHistory()}><ChevronLeft/></button>
      <h2>Calls</h2>
    </header>
    <div className="win-segments" role="group" aria-label="Call filter">
      <button aria-pressed={!missed} onClick={() => filter(false)}>All</button>
      <button aria-pressed={missed} onClick={() => filter(true)}>Missed</button>
    </div>
    <div className="call-records" key={String(missed)}>
      {!rows.length && <p>{missed ? 'No missed calls' : 'No recent calls'}</p>}
      {rows.map(({ row, peer }) => <div className="call-record" key={row.id}>
        <button className="call-contact" disabled={!peer} onClick={() => {
          if (!peer) return;
          calls.closeHistory();
          select(peer.id);
        }}>
          {peer ? <Avatar person={peer} size={38}/> : <Phone size={22}/>}
          <span>
            <span className="call-line">
              <strong className="win-truncate">{peer?.name ?? 'Unknown contact'}</strong>
              <time title={new Date(row.startedAt).toLocaleString()}>{callDate(row.startedAt)}</time>
            </span>
            <span className="call-line" data-missed={row.outcome === 'missed'}>{recordLabel(row)}</span>
          </span>
        </button>
        {peer && <CallButton peer={peer}/>}
      </div>)}
    </div>
  </section>;
}

export function VoiceCall(props: CallDisplay) {
  const { calls, call, dismiss } = props;
  const { peer, name, status, incoming, video, canMute, ended, roster, answer, leave, notice, output } = useCallStatus(props);
  const strip = call.minimized;
  const controls = <>
    {canMute && <button aria-pressed={call.muted} aria-label={call.muted ? 'Unmute' : 'Mute'}
      onClick={() => calls.mute(call.id, !call.muted)}>
      {call.muted ? <MicOff/> : <Mic/>}<span>{call.muted ? 'Unmute' : 'Mute'}</span>
    </button>}
    {!ended && <button className="end" aria-label={leave} onClick={() => calls.end(call.id)}>
      <PhoneOff/><span>{leave === 'End call' ? 'End' : leave}</span>
    </button>}
    {incoming && !strip && <>
      <button className="answer" onClick={() => calls.answer(call.id, 'voice')}>
        <Phone/><span>{answer}</span>
      </button>
      {video && <button className="answer" onClick={() => calls.answer(call.id, 'video')}><Video/><span>Video</span></button>}
    </>}
  </>;
  if (strip) return <section className="call-strip" aria-label="Current call" style={{ height: callStripHeight }}
    onMouseDown={event => event.preventDefault()}>
    <button className="resume" aria-label={'Return to call with ' + name} onClick={() => calls.minimize(call.id, false)}>
      <Phone/><span className="win-truncate"><strong>{name}</strong><br/>{status}</span>
    </button>
    {controls}
  </section>;
  return <Dialog className="voice-call" aria-label={'Call with ' + name} dismiss={dismiss}
    onKeyDown={event => {
      // Chromium can send non-cancelable close requests to both dialogs
      // when an incoming call opens over a viewer without a user gesture.
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }}>
    <header>
      <button aria-label={ended ? 'Close' : 'Minimize call'} data-initial-focus onClick={dismiss}><ChevronDown/></button>
      <span>{status}</span>
      {output && <button className="call-output" aria-label={'Audio output, ' + output.label} aria-haspopup="menu"
        title="Choose audio output" onClick={output.open}>
        {output.headphones ? <Headphones/> : <Volume2/>}{output.label}
      </button>}
    </header>
    <section className={roster.length ? 'call-roster' : undefined}>
      {peer && !roster.length && <Avatar person={peer} size={notice ? 56 : 88}/>}
      <h2 className={notice ? 'win-truncate' : undefined}>{name}</h2>
      {roster.length ? roster.map(member =>
        <div key={member.person.id} className="call-member">
          <Avatar person={member.person} size={30}/>
          <bdi className="win-truncate">{member.name}</bdi>
          <span>{member.status}</span>
        </div>) : !ended && <p>{call.kind === 'video' && (incoming || video) ? 'Video call' : 'Voice call'}</p>}
    </section>
    {notice && <p className="call-notice">{notice}</p>}
    <footer>{controls}</footer>
  </Dialog>;
}
