// Only the two commands shown here work in this local, simulated conversation.
(() => {
  const demo = document.getElementById('ha');
  if (!demo) return;

  const modes = demo.querySelector('.ha-switch');
  const [voice, text] = modes.querySelectorAll('button');
  const command = demo.querySelector('.ha-command p');
  const note = demo.querySelector('.ha-note');
  const [title, device, metric, detail] = demo.querySelector('[role=status]').children;
  const actions = demo.querySelector('.ha-actions');

  function reply(label, name = '', comparison = '', caption = '') {
    title.textContent = label;
    device.textContent = name;
    metric.textContent = comparison;
    detail.textContent = caption;
    actions.replaceChildren();
  }

  function option(label, activate, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (primary) button.className = 'ha-primary';
    button.addEventListener('click', () => {
      activate();
      // The reply has been replaced. Always focus a non-destructive choice.
      actions.firstElementChild.focus({ preventScroll: true });
    });
    actions.append(button);
  }

  function cancel() {
    reply('Cancelled', 'No changes made.');
    option('Try again', start);
  }

  function review(heater, name) {
    const reading = [name, heater ? '68°F → 72°F' : 'On → Off', heater ? 'Heat set point' : ''];
    reply(heater ? 'Set temperature?' : 'Turn off the light?', ...reading);
    option('Cancel', cancel);
    option(heater ? 'Set to 72°F' : 'Turn off', () => {
      demo.dataset.haDone = heater ? 'heat' : 'light';
      reply(heater ? 'Temperature set' : 'Light turned off', ...reading);
      option('Try again', start);
    }, true);
  }

  function start() {
    const heater = voice.getAttribute('aria-pressed') === 'true';
    delete demo.dataset.haDone;
    note.hidden = !heater;
    command.textContent = heater ? 'Set the living room heater to 72°F.' : 'Turn off the light.';
    if (heater) {
      review(true, 'Living room heater');
    } else {
      reply('Which light?');
      option('Desk', () => review(false, 'Desk lamp'));
      option('Kitchen', () => review(false, 'Kitchen light'));
      option('Cancel', cancel);
    }
  }

  for (const mode of [voice, text]) {
    mode.addEventListener('click', () => {
      if (mode.getAttribute('aria-pressed') === 'true') return;
      voice.setAttribute('aria-pressed', String(mode === voice));
      text.setAttribute('aria-pressed', String(mode === text));
      start();
    });
  }
  start();
  modes.hidden = actions.hidden = false;
})();
