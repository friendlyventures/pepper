import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { videoSeekStep, videoTime } from '../../../mobile/videoControls';
import { Glass } from './Glass';

export function toggleMute(player: HTMLVideoElement) {
  const silent = player.muted || !player.volume;
  if (!player.volume) player.volume = 1;
  player.muted = !silent;
}

function fill(fraction: number) {
  return { '--played': fraction * 100 + '%' } as CSSProperties;
}

// Keep time updates local to the controls, outside the gallery and its media loaders.
export function VideoControls({ player, playing, toggle }: {
  player: HTMLVideoElement; playing: boolean; toggle: () => void;
}) {
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const resume = useRef(false);
  useLayoutEffect(() => {
    const clock = () => setTime(player.currentTime);
    const length = () => setDuration(Number.isFinite(player.duration) ? player.duration : 0);
    const sound = () => setVolume(player.muted ? 0 : player.volume);
    player.addEventListener('timeupdate', clock);
    player.addEventListener('durationchange', length);
    player.addEventListener('volumechange', sound);
    clock();
    length();
    sound();
    return () => {
      player.removeEventListener('timeupdate', clock);
      player.removeEventListener('durationchange', length);
      player.removeEventListener('volumechange', sound);
      // Stop audio synchronously on page changes and dismissal.
      player.pause();
    };
  }, [player]);

  function seek(seconds: number) {
    player.currentTime = Math.max(0, Math.min(seconds, duration));
    setTime(player.currentTime);
  }
  function finishScrub() {
    if (resume.current && player.paused && player.currentTime < duration) void player.play().catch(() => {});
    resume.current = false;
  }
  const elapsed = videoTime(time);
  const total = videoTime(duration || NaN);
  const action = playing ? 'Pause' : 'Play';
  const sound = volume ? 'Mute' : 'Unmute';
  return <div className="chat-transport" role="group" aria-label="Video controls" data-glass="toolbar">
    <Glass/>
    <button aria-label={action} title={action + ' (Space)'} aria-keyshortcuts="Space" onClick={toggle}>
      {playing ? <Pause fill="currentColor"/> : <Play fill="currentColor"/>}
    </button>
    <span aria-hidden="true">{elapsed}</span>
    <input type="range" aria-label="Seek" aria-valuetext={elapsed + ' of ' + total}
      min={0} max={duration} step="any" value={time} disabled={!duration}
      style={fill(duration ? time / duration : 0)}
      onChange={e => seek(e.currentTarget.valueAsNumber)}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          seek(player.currentTime + (e.key === 'ArrowRight' ? videoSeekStep : -videoSeekStep));
        }
      }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        resume.current = !player.paused;
        player.pause();
      }}
      onPointerUp={finishScrub} onPointerCancel={finishScrub} onLostPointerCapture={finishScrub}/>
    <span aria-hidden="true">{total}</span>
    <button aria-label={sound} title={sound + ' (M)'} aria-keyshortcuts="M" onClick={() => toggleMute(player)}>
      {volume ? <Volume2/> : <VolumeX/>}
    </button>
    <input type="range" aria-label="Volume" min={0} max={100} value={Math.round(100 * volume)}
      style={fill(volume)} onChange={e => {
        const level = e.currentTarget.valueAsNumber / 100;
        // Keep the last audible setting for M, just as the Mac player does.
        if (level > 0) player.volume = level;
        player.muted = level === 0;
      }}/>
  </div>;
}
