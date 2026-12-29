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

const film = document.querySelector('.cinema');
const video = film.querySelector('video');
const file = film.querySelector('.film-file');
const play = film.querySelector('.simple');
const slider = film.querySelector('input');
const elapsed = film.querySelector('.elapsed');
const total = film.querySelector('.total');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const connection = navigator.connection;
let visible = 0;
let timer;
// A user pause, autoplay refusal or the last frame always wins over scrolling.
let stopped = false;

function sync() {
  const playing = !video.paused && !video.ended;
  film.classList.toggle('playing', playing);
  play.setAttribute('aria-label', playing ? 'Pause video' : video.ended ? 'Replay video' : 'Play video');
}

function clock(seconds) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

function position() {
  const duration = video.duration;
  if (!(duration > 0) || !Number.isFinite(duration)) return;
  slider.disabled = false;
  slider.max = duration;
  slider.value = video.currentTime;
  slider.style.setProperty('--progress', (100 * video.currentTime) / duration + '%');
  elapsed.textContent = clock(video.ended ? Math.round(duration) : video.currentTime);
  total.textContent = clock(Math.round(duration));
  slider.setAttribute('aria-valuetext', elapsed.textContent + ' of ' + total.textContent);
}

function start() {
  if (!video.src) {
    video.muted = true;
    video.src = file.href;
  }
  video.play().catch((error) => {
    if (error.name === 'AbortError') return; // Scrolled away while starting.
    stopped = true;
    film.classList.remove('auto');
    sync();
  });
}

function togglePlayback() {
  clearTimeout(timer);
  stopped = !video.paused;
  if (stopped) video.pause();
  else start();
}

function update() {
  clearTimeout(timer);
  const automatic = !stopped && !video.ended && !motion.matches && !connection?.saveData;
  film.classList.toggle('auto', automatic);
  if (visible < 0.35 || document.hidden) video.pause();
  else if (visible >= 0.8 && automatic && video.paused) {
    // A navigation link can scroll past the film before the observer catches up.
    timer = setTimeout(() => {
      const { top, bottom, height } = video.getBoundingClientRect();
      if (Math.min(bottom, innerHeight) - Math.max(0, top) >= 0.8 * height) start();
    }, 250);
  }
}

for (const event of ['timeupdate', 'loadedmetadata', 'seeked', 'ended']) video.addEventListener(event, position);
for (const event of ['play', 'pause', 'ended', 'seeked']) video.addEventListener(event, sync);
video.onplaying = () => {
  file.hidden = true;
};
video.onended = () => {
  stopped = true;
};
video.onerror = () => {
  stopped = true;
  film.classList.remove('auto');
  film.querySelector('[role=alert]').hidden = false;
  film.querySelector('.console').hidden = true;
};
slider.oninput = () => {
  video.currentTime = Number(slider.value);
};
slider.onkeydown = (event) => {
  if (!['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(event.key)) return;
  event.preventDefault();
  const change = ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 1;
  video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + change));
};

// The poster is a direct link when scripting is unavailable.
file.tabIndex = -1;
file.setAttribute('aria-hidden', 'true');
file.onclick = (event) => {
  if (video.error || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  togglePlayback();
};
play.onclick = video.onclick = togglePlayback;
film.querySelector('.console').hidden = false;
if ('IntersectionObserver' in window) {
  // Wait for a good view before starting. Don't pause on a slight scroll.
  new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].intersectionRatio;
    update();
  }, { threshold: [0, 0.35, 0.8] }).observe(video);
  document.addEventListener('visibilitychange', update);
  motion.addEventListener('change', () => {
    if (motion.matches) video.pause();
    update();
  });
}
