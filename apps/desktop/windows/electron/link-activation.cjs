'use strict';

// Suppress key repeats in the DOM. Consuming a repeating keyDown in
// before-input-event also drops its keyUp on some Chromium versions.
function linkActivation(target) {
  const held = new Set();
  let release;
  let active = false;
  let ignoreRepeat = false;
  function cancel() {
    held.clear();
    release?.(false);
  }
  target.addEventListener('blur', cancel);
  target.addEventListener('keydown', event => {
    if (!event.isTrusted) return;
    if (event.key === 'Escape' && release) {
      cancel();
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (!event.repeat) ignoreRepeat = false;
      if (!active && !ignoreRepeat) {
        held.add(event.code);
        return;
      }
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  target.addEventListener('keyup', event => {
    if (!event.isTrusted || !held.delete(event.code)) return;
    if (!held.size) release?.(true);
  }, true);

  return async function confirm(open) {
    if (active) return true;
    active = true;
    let timer;
    try {
      if (held.size) {
        timer = setTimeout(cancel, 5000);
        const ready = await new Promise(resolve => { release = resolve; });
        clearTimeout(timer);
        release = undefined;
        if (!ready) return true;
      }
      return await open();
    } finally {
      active = false;
      ignoreRepeat = true;
    }
  };
}

module.exports = { linkActivation };
