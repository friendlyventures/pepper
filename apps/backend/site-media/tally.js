(() => {
  const root = document.getElementById('tally');
  const select = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const viewers = all('.tally-view button');
  const rows = all('.tally-shared li');
  const days = rows.map(row => row.querySelector('span').textContent);
  const checkboxes = all('fieldset input');
  const vote = select('[data-vote]');
  const close = select('[data-close]');
  const cancel = select('[data-cancel]');
  const dismiss = select('[data-back]');
  const panel = select('.tally-private');
  const form = select('.tally-private form');
  const submit = form.querySelector('[type=submit]');
  const error = form.querySelector('[role=alert]');
  const ballots = new Map();
  const organizer = viewers.at(-1);
  let viewer = viewers[0];
  let closed = false;

  // The shared poll only receives turnout and, after closing, totals.
  function poll() {
    viewers.forEach(button => button.setAttribute('aria-pressed', button === viewer));
    vote.hidden = vote.parentElement.hidden = closed;
    select('.tally-shared small').textContent =
      (closed ? 'Closed' : 'Choose one or more') + ' · ' + ballots.size + ' voted';
    select('.tally-caption').textContent = closed
      ? 'Share of voters who picked each option. Multiple answers were allowed.'
      : 'Results appear when the poll closes.';
    rows.forEach((row, i) => {
      const total = [...ballots.values()].filter(choices => choices.includes(i)).length;
      const bar = row.querySelector('progress');
      bar.hidden = !closed;
      row.querySelector('i').textContent = closed ? ' · ' + total : '';
      row.querySelector('b').textContent = closed ? Math.round(100 * total / ballots.size) + '%' : '';
      if (closed) {
        bar.max = ballots.size;
        bar.value = total;
      } else {
        bar.removeAttribute('value');
        bar.removeAttribute('max');
      }
    });
  }

  function confirmClose(value) {
    select('.tally-question').hidden = cancel.hidden = !value;
  }

  function show(screen) {
    confirmClose(false);
    panel.hidden = !screen;
    form.hidden = screen !== 'ballot';
    error.hidden = true;
    form.reset();
    const choices = ballots.get(viewer) || [];
    if (!form.hidden) {
      checkboxes.forEach((box, i) => { box.checked = choices.includes(i); });
      submit.textContent = choices.length ? 'Update vote' : 'Submit vote';
    }
    select('.tally-receipt').hidden = select('.tally-success').hidden = screen !== 'receipt';
    select('.tally-receipt p').textContent = screen === 'receipt' ? choices.map(i => days[i]).join(' · ') : '';
    select('.tally-ended').hidden = !closed;
    dismiss.setAttribute('aria-label', closed ? 'Show poll results' : 'Dismiss bot keyboard');
    close.hidden = closed || !screen || viewer !== organizer;
    select('.tally-panel-title span').textContent = closed ? 'Poll closed'
      : screen === 'receipt' ? 'Your vote' : 'Choose one or more';
  }

  viewers.forEach(button => button.onclick = () => {
    if (viewer === button) return;
    viewer = button;
    show();
    poll();
  });
  vote.onclick = select('[data-change]').onclick = () => {
    show('ballot');
    checkboxes[0].focus();
  };
  form.onchange = () => confirmClose(false);
  form.onsubmit = event => {
    event.preventDefault();
    if (closed || form.hidden) return;
    const choices = checkboxes.flatMap((box, i) => box.checked ? [i] : []);
    if (!choices.length) {
      show('ballot');
      error.hidden = false;
      checkboxes[0].focus();
      return;
    }
    ballots.set(viewer, choices);
    poll();
    show('receipt');
    select('[data-change]').focus();
  };
  dismiss.onclick = () => {
    show();
    (closed ? select('.tally-tools button') : vote).focus();
  };
  close.onclick = () => {
    if (viewer !== organizer || closed) return;
    if (cancel.hidden) {
      confirmClose(true);
      close.scrollIntoView({block: 'nearest'});
      return;
    }
    closed = true;
    poll();
    show('closed');
    dismiss.focus();
  };
  cancel.onclick = () => {
    confirmClose(false);
    close.focus();
  };
  panel.onkeydown = event => {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
    if (event.key === 'Escape') (cancel.hidden ? dismiss : cancel).click();
  };

  function reset() {
    ballots.clear();
    ballots.set(organizer, [0, 1]);
    ballots.set(viewers[1], [1]);
    ballots.set('friend', [0, 1]);
    viewer = viewers[0];
    closed = false;
    show();
    poll();
  }
  select('.tally-tools button').onclick = () => {
    reset();
    vote.focus();
  };
  select('.tally-view').hidden = select('.tally-tools').hidden = false;
  reset();
})();
