// Each step is bundled in the page. This preview never looks up a parcel.
{
  const scene = document.querySelector('.parcel-scene');
  const updates = scene.querySelectorAll('[role="status"] p');
  const controls = document.querySelector('.parcel-controls');
  const advance = controls.querySelector('button');
  const index = controls.querySelector('[data-parcel-index]');
  const card = scene.querySelector('.parcel-reply');
  const stopped = scene.querySelector('.parcel-stopped');
  const muted = card.querySelector('b span');
  const actions = card.querySelector('.parcel-actions');
  const [mute, stop] = actions.querySelectorAll('button');
  const dialog = card.querySelector('dialog');
  let step = 0;
  function setMuted(value) {
    muted.hidden = !value;
    mute.textContent = value ? 'Unmute' : 'Mute';
  }
  function show(next, removed = false) {
    updates[step].hidden = true;
    step = next;
    updates[step].hidden = false;
    card.hidden = removed;
    stopped.hidden = !removed;
    scene.dataset.stop = step;
    index.textContent = step + 1;
    const finished = removed || step === updates.length - 1;
    actions.hidden = finished;
    if (finished) setMuted(false);
    advance.firstChild.textContent = finished ? 'Replay ' : 'Next update ';
    advance.lastElementChild.textContent = finished ? '↻' : '→';
  }
  advance.addEventListener('click', () => show(card.hidden ? 0 : (step + 1) % updates.length));
  mute.addEventListener('click', () => setMuted(muted.hidden));
  stop.addEventListener('click', () => {
    dialog.returnValue = '';
    dialog.showModal();
  });
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'stop') {
      show(step, true);
      advance.focus();
    }
  });
  show(0);
  controls.hidden = false;
}
