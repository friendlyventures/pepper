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

const film = document.querySelector('.movie');
const video = film.querySelector('video');
const poster = film.querySelector('img');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const connection = navigator.connection;
let visible = 0;
let timer;
let requested = false;
let stopped = false;

function sync() {
  if (video.error) return;
  const playing = !video.paused && !video.ended;
  film.setAttribute('aria-label', playing ? 'Pause video' : video.ended ? 'Replay video' : 'Play video');
}

function start() {
  clearTimeout(timer);
  requested = false;
  stopped = false;
  if (!video.src) {
    video.muted = true;
    video.src = film.href;
  }
  video.play().catch((error) => {
    if (error.name === 'AbortError' || video.error) return;
    stopped = true;
    sync();
  });
}

function togglePlayback() {
  clearTimeout(timer);
  requested = false;
  if (video.paused) start();
  else {
    stopped = true;
    video.pause();
  }
}

function update() {
  clearTimeout(timer);
  if (visible < 0.35 || document.hidden) video.pause();
  else if (visible >= 0.8 && video.paused) {
    if (requested) return start();
    if (stopped || video.ended || motion.matches || connection?.saveData) return;
    // A navigation link can scroll past the film before the observer catches up.
    timer = setTimeout(() => {
      const { top, bottom, height } = film.getBoundingClientRect();
      if (Math.min(bottom, innerHeight) - Math.max(0, top) >= 0.8 * height) start();
    }, 250);
  }
}

for (const event of ['play', 'pause', 'ended']) video.addEventListener(event, sync);
video.onplaying = () => {
  poster.hidden = true;
};
video.onerror = () => {
  stopped = true;
  poster.hidden = false;
  film.removeAttribute('role');
  film.setAttribute('aria-label', 'Open video');
};

// Without scripting or if playback fails, the poster is a direct link.
film.setAttribute('role', 'button');
film.onclick = (event) => {
  if (video.error || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  togglePlayback();
};
film.onkeydown = (event) => {
  if (video.error || event.key !== ' ') return;
  event.preventDefault();
  if (!event.repeat) togglePlayback();
};
document.querySelector('.watch').onclick = (event) => {
  if (video.error || !video.paused || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (visible >= 0.35 || !('IntersectionObserver' in window)) start();
  else requested = true;
};
if ('IntersectionObserver' in window) {
  new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].intersectionRatio;
    update();
  }, { threshold: [0, 0.35, 0.8] }).observe(film);
  document.addEventListener('visibilitychange', update);
  motion.addEventListener('change', () => {
    if (motion.matches) video.pause();
    update();
  });
}

// The 9:16 film moves between a full iPhone and close-ups. Clip away
// its solid matte using the edit's camera positions in iPhone points.
// Each cue is [start second, end second, zoom, centre X, centre Y].
const shots = [
  [0.33, 2.30, 1.026, 201, 507],
  [2.14, 3.33, 1.031, 201, 494],
  [5.85, 7.31, 0.767, 201, 437],
  [8.07, 9.75, 1.025, 201, 503],
  [10.26, 11.81, 1.063, 201, 481],
  [12.00, 13.92, 1.035, 201, 489],
  [14.40, 16.35, 1.034, 201, 518],
  [16.65, 19.14, 1.062, 193, 532],
  [21.05, 22.72, 0.767, 201, 437],
];

function silhouette(time) {
  let zoom = 0.767;
  let x = 201;
  let y = 437;
  for (const [start, end, scale, cx, cy] of shots) {
    if (time <= start) break;
    const t = Math.min(1, (time - start) / (end - start));
    const k = t * t * t * (10 + t * (6 * t - 15));
    zoom += (scale - zoom) * k;
    x += (cx - x) * k;
    y += (cy - y) * k;
  }
  const unit = 100 * zoom / 402;
  const vertical = unit * 9 / 16;
  // Allow for antialiasing and a frame of movement at the matte edge.
  const left = 50.6 - x * unit;
  const top = 50.34 - y * vertical;
  const right = 50.6 - (402 - x) * unit;
  const bottom = 50.34 - (874 - y) * vertical;
  // Keep a small curve where the top or bottom scrolls out of the shot.
  const radius = (edge) => Math.max(4, 55 * unit + Math.min(0, edge) * 16 / 9);
  const corners = [radius(top), radius(top), radius(bottom), radius(bottom)];
  return 'inset(' + Math.max(0, top) + '% ' + right + '% ' + Math.max(0, bottom) + '% ' + left +
    '% round ' + corners.join('% ') + '% / ' + corners.map(r => r * 9 / 16).join('% ') + '%)';
}
if (video.requestVideoFrameCallback) {
  let previous;
  function drawFrame(now, frame) {
    const mask = silhouette(frame.mediaTime);
    if (mask !== previous) video.style.clipPath = previous = mask;
    video.requestVideoFrameCallback(drawFrame);
  }
  video.style.clipPath = silhouette(0);
  video.requestVideoFrameCallback(drawFrame);
}

// These examples only change the local page. They never contact a worker.
const groceries = document.querySelector('.groceries');
const items = [...groceries.querySelectorAll('button')];
for (const item of items) {
  item.disabled = false;
  item.onclick = () => {
    item.setAttribute('aria-pressed', String(item.getAttribute('aria-pressed') !== 'true'));
    const n = items.filter(button => button.getAttribute('aria-pressed') === 'true').length;
    groceries.querySelector('progress').value = n;
    groceries.querySelector('[role="status"]').textContent = (items.length - n) + ' to get · ' + n + ' in basket';
  };
}

const delivery = document.querySelector('.delivery');
const updates = delivery.querySelectorAll('[role="status"] p');
const next = delivery.querySelector('button');
next.hidden = false;
next.onclick = () => {
  const stop = (+delivery.dataset.stop + 1) % updates.length;
  delivery.dataset.stop = String(stop);
  updates.forEach((p, i) => p.hidden = i !== stop);
  next.textContent = stop === updates.length - 1 ? 'Replay ↻' : 'Next update →';
};
