import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronLeft, Headphones, House, Link2, Mic, MicOff, MonitorUp, Phone, RefreshCw, Square, Video, VideoOff, Volume2, X } from 'lucide-react';
import { avatarUri } from '../../../mobile/avatarUri';
import type { CallActions } from '../../../mobile/calling';
import { callDate, callStripHeight, connectedCallBar, recordLabel } from '../../shared/callDisplay';
import { chatSlideCurve, chatSlideDuration } from '../../shared/chatSlide';
import { splitSidebar } from '../../shared/inboxLayout';
import { type CallDisplay, type HistoryPosition, useCallHistory, useHistorySlide, useCallPresentation, useCallStatus } from '../../shared/useCalls';
import { Avatar } from './Avatar';
import { CallButton } from './PeerProfile';
import { Dialog } from './Dialog';
import { CallWindowButtons, useCallWindow } from './CallWindowButtons';
import { CallScene } from './CallScene';
import { setCallScene } from './shell';
import { stopVoicePreview } from './AttachmentRow';
import { stopPlayback } from './attachmentIO';
import './calls.css';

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

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function watchMotion(listener: () => void) {
  reducedMotion.addEventListener('change', listener);
  return () => reducedMotion.removeEventListener('change', listener);
}

type HistoryProps = {
  position: HistoryPosition; fromMenu: boolean; onBack: () => void;
  calls: CallActions; select: (peer: string) => void;
};

export function CallHistory({ split, visitingPeer, onClosed, ...props }: HistoryProps & {
  split: boolean; visitingPeer: boolean; onClosed: () => void;
}) {
  const { calls } = props;
  const reduced = useSyncExternalStore(watchMotion, () => reducedMotion.matches);
  // A transcript pushes over the history. Don't also slide the list back.
  const { open, moving, id, settle } = useHistorySlide(!!calls.historyOpen, reduced || visitingPeer);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open) wasOpen.current = true;
    else if (!moving && wasOpen.current) {
      wasOpen.current = false;
      onClosed();
    }
  }, [open, moving, onClosed]);
  if (!open && !moving) return null;
  return <div className="call-history-frame" inert={!open} style={{
    ...(split && splitSidebar), marginTop: calls.current?.minimized ? callStripHeight : 0,
  }}>
    <section aria-label="Calls" className="call-history" style={{
      transition: reduced ? 'none' : 'transform ' + chatSlideDuration + 'ms cubic-bezier(' + chatSlideCurve.join(',') + ')',
    }} onTransitionEnd={event => {
      if (event.target === event.currentTarget && event.propertyName === 'transform') settle(id);
    }}>
      <HistoryList {...props}/>
    </section>
  </div>;
}

function HistoryList({ calls, select, fromMenu, onBack, position: session }: HistoryProps) {
  const { rows, missed, filter, position } = useCallHistory(calls, session);
  // The ref cleanup reads the offset while the old filter is still attached.
  const records = useCallback((list: HTMLDivElement | null) => {
    if (!list) return;
    list.scrollTop = position.y;
    return () => { position.y = list.scrollTop; };
  }, [position]);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!calls.historyOpen) return;
    const menu = document.querySelector<HTMLDialogElement>('.win-menu[open]');
    const prior = menu || document.activeElement === document.body
      ? document.querySelector('.win-menu-trigger') : document.activeElement;
    const focus = () => back.current?.focus({ preventScroll: true });
    if (menu) menu.addEventListener('close', focus, { once: true });
    else focus();
    return () => {
      menu?.removeEventListener('close', focus);
      // The main pane may still be inert until this commit finishes.
      queueMicrotask(() => {
        if (document.activeElement === document.body && prior instanceof HTMLElement && prior.isConnected) {
          prior.focus({ preventScroll: true });
        }
      });
    };
  }, [calls.historyOpen]);
  return <>
    <header>
      <button ref={back} className="win-icon" aria-label={fromMenu ? 'Back to menu' : 'Back to chats'} onClick={onBack}><ChevronLeft/></button>
      <h2>Calls</h2>
    </header>
    <div className="win-segments" data-missed={missed} role="group" aria-label="Call filter">
      <button aria-pressed={!missed} onClick={() => filter(false)}>All</button>
      <button aria-pressed={missed} onClick={() => filter(true)}>Missed</button>
    </div>
    <div className="call-records" ref={records} key={String(missed)}>
      {!rows.length && <p>{missed ? 'No missed calls' : 'No recent calls'}</p>}
      {rows.map(({ row, peer }) => <div className="call-record" key={row.id}>
        <button className="call-contact" disabled={!peer} onClick={() => {
          if (!peer) return;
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
  </>;
}

// Chromium stays unthrottled in the tray. The shell also tracks session
// lock and suspend, neither of which reliably changes document.hidden.
function watchWindow(refresh: () => void) {
  document.addEventListener('pepper-window-visibility', refresh);
  return () => document.removeEventListener('pepper-window-visibility', refresh);
}

function windowShown() {
  return !document.documentElement.hasAttribute('data-window-hidden');
}

export function VoiceCall(props: CallDisplay & { focused: boolean }) {
  const { calls, call, dismiss } = props;
  const { peer, name, status, incoming, video, canMute, ended, failed, roster, answer, leave, output,
    waiting, stageStatus, routeLabel, subtitle, visual, width, height, saved, corner } = useCallStatus(props, !!setCallScene);
  const screenKey = useRef<(key: string) => boolean>(null);
  const { remote, startCamera, startScreen, cameraOn, sharing, stopScreenLabel, stopCameraLabel } = visual;
  const screen = remote === 'screen';
  const scene = remote !== 'off' ? remote : visual.preview ? 'local' : undefined;
  const strip = call.minimized;
  useCallWindow(props);
  const minimize = useRef<HTMLButtonElement>(null);
  const answerButton = useRef<HTMLButtonElement>(null);
  const shown = useSyncExternalStore(watchWindow, windowShown);
  useCallPresentation(props, props.focused && shown, () => {
    const button = answerButton.current;
    if (!button?.closest(':modal') || document.hidden || !document.hasFocus() || !windowShown()) return false;
    const { left, top, width, height } = button.getBoundingClientRect();
    return width > 0 && height > 0 && button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
  // Replacing a capture control (or the whole presentation) drops Chromium's
  // focused button. Keep subsequent keys in the call and off destructive actions.
  useLayoutEffect(() => {
    if (document.activeElement === document.body && minimize.current?.closest(':modal')) {
      minimize.current.focus({ preventScroll: true });
    }
  });
  const minimizeLabel = ended ? 'Close' : 'Minimize call';
  const muteLabel = call.muted ? 'Unmute' : 'Mute';
  const { cameraLabel, shareLabel } = visual;
  const controls = <>
    {canMute && <button aria-pressed={call.muted} aria-label={muteLabel} title={muteLabel}
      onClick={() => calls.mute(call.id, !call.muted)}>
      {call.muted ? <MicOff/> : <Mic/>}
    </button>}
    {output && <button className="call-output" aria-label={'Audio output, ' + output.label} aria-haspopup="menu"
      title={'Choose audio output · ' + output.label} onClick={output.open}>
      {output.headphones ? <Headphones/> : <Volume2/>}
    </button>}
    {visual.setup && !cameraOn && <button disabled title="Camera" aria-label="Camera"><VideoOff/></button>}
    {cameraOn && <button aria-pressed="true" aria-label={stopCameraLabel} title={stopCameraLabel}
      onClick={() => calls.camera?.(call.id, false)}>
      {stopCameraLabel === 'Cancel camera' ? <X/> : <Video fill="currentColor"/>}
    </button>}
    {startCamera && <button aria-label={cameraLabel} title={cameraLabel} onClick={() => calls.camera?.(call.id, true)}>
      {call.visual?.cameraFailed ? <RefreshCw/> : <VideoOff/>}
    </button>}
    {visual.setup && <button disabled title="Share screen" aria-label="Share screen"><MonitorUp/></button>}
    {sharing && <button className="stop-sharing" aria-label={stopScreenLabel} title={stopScreenLabel}
      onClick={() => calls.screen?.(call.id, false)}>
      {strip ? <span>{stopScreenLabel}</span> : <Square fill="currentColor" size={16}/>}
    </button>}
    {startScreen && <button aria-label={shareLabel} title={shareLabel} onClick={() => calls.screen?.(call.id, true)}>
      <MonitorUp/>
    </button>}
    {visual.flip && <button aria-label="Switch camera" title="Switch camera" onClick={() => calls.flipCamera?.(call.id)}>
      <RefreshCw/>
    </button>}
    {!ended && <button className="end" aria-label={leave} title={leave} onClick={() => calls.end(call.id)}>
      <Phone fill="currentColor"/>{incoming && <span>{leave}</span>}
    </button>}
    {incoming && !strip && <>
      <button ref={answerButton} className="answer" onClick={() => calls.answer(call.id, 'voice')}>
        <Phone/><span>{answer}</span>
      </button>
      {video && <button className="answer" onClick={() => calls.answer(call.id, 'video')}><Video/><span>Video</span></button>}
    </>}
  </>;
  if (strip) return <section className="call-strip" aria-label="Current call" style={{ height: callStripHeight }}
    onMouseDown={event => event.preventDefault()}>
    {failed ? <>
      <span className="win-truncate" role="alert">{status} · {name}</span>
      <button aria-label="Close" onClick={dismiss}><X/></button>
    </> : <button className="resume" aria-label={'Return to call with ' + name} onClick={() => calls.minimize(call.id, false)}>
      <Phone/><span className="win-truncate"><strong>{name}</strong><br/>{status}</span>
    </button>}
    {controls}
  </section>;
  return <Dialog className="voice-call" aria-label={'Call with ' + name} dismiss={dismiss}
    onKeyDown={event => {
      // Chromium can send non-cancelable close requests to both dialogs
      // when an incoming call opens over a viewer without a user gesture.
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && event.repeat) {
        event.preventDefault();
        return;
      }
      if (screen && !event.altKey && !event.ctrlKey && !event.metaKey &&
          (!event.shiftKey || event.key === '+') && screenKey.current?.(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== 'Escape' && event.key !== 'BrowserBack' && !(event.altKey && event.key === 'ArrowLeft')) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }}>
    {!scene && !roster.length && peer?.photo && <img alt="" className="call-backdrop" src={avatarUri(peer.photo)}/>}
    <header>
      <button ref={minimize} aria-label={minimizeLabel} title={minimizeLabel} data-initial-focus onClick={dismiss}>
        {ended ? <X/> : <ChevronDown/>}
      </button>
      <span className="call-heading">
        {(scene || visual.setup) && <strong className="win-truncate" title={name}>{name}</strong>}
        {!incoming && !failed && <span className="call-status">
          {routeLabel && <span role="img" title={routeLabel} aria-label={routeLabel}>
            {call.route === 'direct' ? <Link2/> : <House/>}
          </span>}
          <span className="win-truncate" title={stageStatus}>{stageStatus}</span>
        </span>}
      </span>
      <CallWindowButtons {...props}/>
    </header>
    {scene ? <CallScene key={scene} callId={call.id} name={name} source={scene} corner={corner} preview={visual.preview}
      width={width} height={height} saved={saved} screenKey={screenKey}/> :
    <section className={roster.length ? 'call-roster' : undefined}>
      {peer && !roster.length && <div className="call-portrait" data-waiting={waiting && props.focused && shown}>
        <Avatar person={peer} size={156}/>
      </div>}
      {!visual.setup && <h2 className="win-truncate">{name}</h2>}
      {roster.length ? roster.map(member =>
        <div key={member.person.id} className="call-member">
          <Avatar person={member.person} size={30}/>
          <bdi className="win-truncate">{member.name}</bdi>
          <span>{member.status}</span>
        </div>) : failed ? <p role="alert">{status}</p> : !ended && !visual.setup && <p>{subtitle}</p>}
    </section>}
    <footer className={incoming ? 'incoming' : canMute ? 'connected' : undefined}
      style={canMute ? { ...connectedCallBar, width: 'calc(100% - 16px)' } : undefined}>{controls}</footer>
  </Dialog>;
}
