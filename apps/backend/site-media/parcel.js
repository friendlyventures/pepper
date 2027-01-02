// Local sample only. “Next update” advances the demo clock outside the message.
{
  const scene = document.querySelector('.parcel-scene, .delivery');
  const updates = scene.querySelectorAll('.parcel-reply [role="status"] p');
  const controls = document.querySelector('.parcel-controls');
  const advance = controls.querySelector('button');
  const index = controls.querySelector('[data-parcel-index]');
  const card = scene.querySelector('.parcel-reply');
  const stopped = scene.querySelector('.parcel-stopped');
  const muted = card.querySelector('b span');
  const actions = card.querySelector('.parcel-actions');
  const [mute, stop, cancel] = actions.querySelectorAll('button');
  const question = actions.querySelector('[role=alert]');
  let step = 0;

  function confirmStop(value) {
    question.hidden = cancel.hidden = !value;
  }

  function setMuted(value) {
    confirmStop(false);
    muted.hidden = !value;
    mute.textContent = value ? 'Unmute' : 'Mute';
  }

  function show(next, removed = false) {
    confirmStop(false);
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
    if (question.hidden) return confirmStop(true);
    show(step, true);
    advance.focus();
  });
  cancel.addEventListener('click', () => {
    confirmStop(false);
    stop.focus();
  });
  actions.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !question.hidden) cancel.click();
    if (event.repeat && event.key === 'Enter') event.preventDefault();
  });
  show(0);
  controls.hidden = false;
}
