// Local simulations only. Keep each interaction inside its own example.
for (const example of document.querySelectorAll('.try-view')) {
  const code = example.closest('.walk')?.querySelector('.walk-code');
  const tabs = example.querySelectorAll('.try-tabs button');
  const list = example.querySelector('.try-list');
  const chat = example.querySelector('.try-chat');
  const status = example.querySelector('[role="status"]');
  const actions = [...example.querySelectorAll('[data-action]')];
  tabs.forEach((tab, index) => {
    tab.disabled = false;
    tab.onclick = () => {
      for (const other of tabs) other.setAttribute('aria-pressed', tab === other);
      chat.hidden = index === 1;
      list.hidden = !chat.hidden;
    };
  });
  for (const button of actions) {
    button.disabled = false;
    button.onclick = () => {
      const action = button.dataset.action;
      if (list) {
        const checked = button.getAttribute('aria-pressed') === 'false';
        button.setAttribute('aria-pressed', checked);
        button.textContent = (checked ? '✓' : '○') + button.textContent.slice(1);
        const left = actions.filter(item => item.getAttribute('aria-pressed') === 'false').length;
        status.textContent = left === 1 ? '1 item left' : left + ' items left';
      } else {
        const paused = action === 'pause';
        status.querySelector('strong').textContent = paused ? 'Backup paused' : 'Backing up photos';
        button.dataset.action = paused ? 'resume' : 'pause';
        button.textContent = paused ? 'Resume backup' : 'Pause backup';
      }
      if (code) {
        // Update the colored tokens in place so Copy uses the current view.
        const indicators = list ? actions : [status.querySelector('strong'), ...actions];
        const set = (span, value) => {
          const next = JSON.stringify(value);
          if (span.textContent === next) return;
          span.textContent = next;
          if (span.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            span.animate([{background: 'var(--p-selection)'}, {background: 'transparent'}], 700);
          }
        };
        code.querySelectorAll('[data-field="label"]').forEach((span, i) => set(span, indicators[i].textContent));
        code.querySelectorAll('[data-field="actionId"]').forEach((span, i) => set(span, actions[i].dataset.action));
        set(code.querySelector('[data-field="fallback"]'), list ? status.textContent :
          action === 'pause' ? 'Backup paused' : 'Backup in progress');
        code.querySelector('output').textContent = 'Last action · ' + action;
      }
    };
  }
}
