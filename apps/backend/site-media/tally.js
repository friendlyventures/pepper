(() => {
  const root = document.getElementById('tally');
  const select = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const viewers = all('.tally-view button');
  const rows = all('.tally-shared li');
  const checkboxes = all('fieldset input');
  const vote = select('[data-vote]');
  const close = select('[data-close]');
  const confirm = select('.tally-stage dialog');
  const form = select('.tally-private form');
  const submit = form.querySelector('[type=submit]');
  const ballots = new Map();
  const organizer = viewers.at(-1);
  let viewer = viewers[0];
  let closed = false;

  function show(screen) {
    select('.tally-shared').hidden = screen !== 'poll';
    select('.tally-private').hidden = screen === 'poll';
    select('.tally-private div span').textContent = screen === 'ballot' ? 'Choose one or more' : 'Your vote';
    form.hidden = screen !== 'ballot';
    select('.tally-receipt').hidden = screen !== 'receipt';
  }

  function poll() {
    show('poll');
    // Clear all private text and form state on a change of perspective.
    select('.tally-receipt p').textContent = '';
    form.reset();
    viewers.forEach(button => button.setAttribute('aria-pressed', button === viewer));
    vote.parentElement.hidden = closed;
    close.hidden = viewer !== organizer;
    const counts = select('.tally-shared small');
    counts.textContent = (closed ? 'Closed' : 'Choose one or more') + ' · ' + ballots.size + ' voted';
    select('.tally-caption').textContent = closed
      ? (ballots.size ? 'Share of voters who picked each option. Multiple answers were allowed.' : '')
      : 'Results appear when the poll closes.';
    rows.forEach((row, i) => {
      const total = row.querySelector('b');
      const bar = row.querySelector('progress');
      bar.hidden = !closed;
      total.textContent = '';
      if (closed) {
        const n = [...ballots.values()].filter(choices => choices.includes(i)).length;
        total.textContent = n;
        bar.max = ballots.size || 1;
        bar.value = n;
      } else {
        bar.removeAttribute('value');
        bar.removeAttribute('max');
      }
    });
  }

  viewers.forEach(button => button.onclick = () => {
    if (viewer === button) return;
    viewer = button;
    poll();
  });
  form.onchange = () => { submit.disabled = !checkboxes.some(box => box.checked); };
  vote.onclick = select('[data-change]').onclick = () => {
    show('ballot');
    const choices = ballots.get(viewer) || [];
    checkboxes.forEach((box, i) => { box.checked = choices.includes(i); });
    submit.textContent = choices.length ? 'Update vote' : 'Submit vote';
    form.onchange();
    checkboxes[0].focus();
  };
  form.onsubmit = e => {
    e.preventDefault();
    if (closed || form.hidden || submit.disabled) return;
    const choices = checkboxes.flatMap((box, i) => box.checked ? [i] : []);
    ballots.set(viewer, choices);
    show('receipt');
    select('.tally-receipt p').textContent = 'Vote recorded · ' +
      choices.map(i => rows[i].querySelector('span').textContent).join(' · ');
    select('.tally-receipt [data-back]').focus();
  };
  for (const button of all('[data-back]')) button.onclick = () => {
    poll();
    vote.focus();
  };
  close.onclick = () => {
    confirm.returnValue = '';
    confirm.showModal();
  };
  confirm.onclose = () => {
    if (viewer !== organizer || confirm.returnValue !== 'close') return;
    closed = true;
    poll();
    select('.tally-tools button').focus({preventScroll:true});
  };
  function reset() {
    // Three fictional votes are already in. Sam can add a fourth.
    ballots.clear();
    ballots.set(organizer, [0, 1]);
    ballots.set(viewers[1], [1]);
    ballots.set('friend', [0, 1]);
    viewer = viewers[0];
    closed = false;
    poll();
  }
  select('.tally-tools button').onclick = () => {
    reset();
    vote.focus();
  };
  select('.tally-view').hidden = select('.tally-tools').hidden = false;
  reset();
})();
