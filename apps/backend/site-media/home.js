// Keep old bookmarks for the setup instructions working.
if (location.hash === '#setup') location.replace('/setup');

const header = document.querySelector('header');
const menu = header.querySelector('.menu');
const links = header.querySelector('nav');

function showMenu(open) {
  header.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
  if (open) links.querySelector('a').focus({ preventScroll: true });
}
menu.onclick = () => showMenu(!header.classList.contains('open'));
document.addEventListener('click', (event) => {
  if (!menu.contains(event.target) && !event.target.closest('.pw-theme')) showMenu(false);
});
document.addEventListener('focusin', (event) => {
  if (!links.contains(event.target) && event.target !== menu) showMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && header.classList.contains('open')) {
    showMenu(false);
    menu.focus();
  }
});

const watch = document.querySelector('.watch');
const modal = document.querySelector('dialog');
const video = modal.querySelector('video');
const film = modal.querySelector('.cinema');
const play = modal.querySelector('.simple');
const surface = modal.querySelector('.toggle');
const slider = modal.querySelector('input');
const elapsed = modal.querySelector('.elapsed');
const total = modal.querySelector('.total');
const error = modal.querySelector('[role=alert]');

function sync() {
  const playing = !video.paused && !video.ended;
  film.classList.toggle('playing', playing);
  film.classList.toggle('started', video.currentTime > 0 || playing);
  const label = playing ? 'Pause video' : video.ended ? 'Replay video' : 'Play video';
  play.setAttribute('aria-label', label);
}

function clock(seconds) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

function position() {
  const duration = video.duration;
  if (!(duration > 0) || !Number.isFinite(duration)) return;
  slider.max = duration;
  slider.value = video.currentTime;
  slider.style.setProperty('--progress', (100 * video.currentTime) / duration + '%');
  elapsed.textContent = clock(video.ended ? Math.round(duration) : video.currentTime);
  total.textContent = clock(Math.round(duration));
  slider.setAttribute('aria-valuetext', elapsed.textContent + ' of ' + total.textContent);
}

for (const event of ['timeupdate', 'loadedmetadata', 'seeked']) video.addEventListener(event, position);
for (const event of ['play', 'pause', 'ended', 'seeked']) video.addEventListener(event, sync);
video.onerror = () => {
  error.hidden = false;
  if (modal.open) error.querySelector('a').focus({ preventScroll: true });
};
slider.oninput = () => {
  if (Number.isFinite(video.duration)) video.currentTime = Number(slider.value);
};
slider.onkeydown = (event) => {
  if (!Number.isFinite(video.duration)) return;
  if (!['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  const change = ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 1;
  video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + change));
};

function start() {
  video.play().catch(sync);
}
surface.onclick = play.onclick = () => (video.paused ? start() : video.pause());
watch.onclick = (event) => {
  if (!modal.showModal || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  // No movie or poster requests on page load.
  if (!video.src || video.error) {
    error.hidden = true;
    video.poster = '/site/overview.webp';
    video.src = watch.href;
  }
  modal.showModal();
  start();
};
modal.querySelector('.close').onclick = () => modal.close();
modal.onclick = (event) => {
  if (event.target === modal) modal.close();
};
modal.onclose = () => {
  video.pause();
  video.currentTime = 0;
  watch.focus({ preventScroll: true });
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) video.pause();
});
