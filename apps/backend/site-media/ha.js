// Only the two commands shown here work in this local, simulated conversation.
(() => {
  const demo = document.getElementById('ha');
  if (!demo) return;

  const modes = demo.querySelector('.ha-switch');
  const [voice, text] = modes.querySelectorAll('button');
  const command = demo.querySelector('.ha-command p');
  const note = demo.querySelector('.ha-note');
  const [title, detail] = demo.querySelector('[role=status]').children;
  const actions = demo.querySelector('.ha-actions');
  const replay = demo.querySelector('.ha-replay');
  const request = command.textContent;
  const reviewTitle = title.textContent;
  const proposal = detail.textContent;

  // Start the two-minute review period when the example first comes into view.
  let timer, deadline;
  const visible = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    visible.disconnect();
    deadline = Date.now() + 120000;
    timer = setTimeout(expire, 120000);
  });
  function expire() {
    const focused = actions.contains(document.activeElement);
    finish('Request expired', 'Nothing changed. Send a new message to try again.');
    if (focused) replay.focus({preventScroll: true});
  }

  function reply(label, description = '') {
    clearTimeout(timer);
    visible.disconnect();
    deadline = undefined;
    title.textContent = label;
    detail.textContent = description;
    actions.replaceChildren();
    actions.hidden = true;
    replay.hidden = true;
  }

  function option(label, activate, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (primary) button.className = 'ha-primary';
    button.addEventListener('click', () => {
      if (deadline && Date.now() >= deadline) expire();
      else activate();
      (actions.firstElementChild || replay).focus({ preventScroll: true });
    });
    actions.append(button);
    actions.hidden = false;
  }

  function finish(label, description) {
    reply(label, description);
    replay.hidden = false;
  }

  // This fictional fan has a reviewed shortcut for each specific state.
  function fan(on) {
    reply(on ? 'Laundry fan · On' : 'Laundry fan · Off');
    option(on ? 'Turn off' : 'Turn on', () => fan(!on), true);
  }

  function start() {
    const speaker = voice.getAttribute('aria-pressed') === 'true';
    note.hidden = !speaker;
    demo.querySelector('.ha-shortcut').hidden = speaker;
    command.textContent = speaker ? request : 'Is the laundry fan running?';
    if (speaker) {
      reply(reviewTitle, proposal);
      visible.observe(actions);
      option('Cancel', () => finish('Cancelled', 'No change was made.'));
      option('Apply', () => finish('Current state', 'Studio speaker · Idle · character warm'), true);
    } else {
      fan(true);
    }
  }

  replay.addEventListener('click', () => {
    start();
    actions.firstElementChild.focus({ preventScroll: true });
  });
  demo.addEventListener('keydown', event => {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
  });
  for (const mode of [voice, text]) {
    mode.addEventListener('click', () => {
      if (mode.getAttribute('aria-pressed') === 'true') return;
      voice.setAttribute('aria-pressed', String(mode === voice));
      text.setAttribute('aria-pressed', String(mode === text));
      start();
    });
  }
  start();
  modes.hidden = false;
})();
