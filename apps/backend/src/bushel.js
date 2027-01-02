// The list tab only. The surrounding demo controls stay outside the app.
export const groceries = `<div class="groceries" hidden>
  <div class="g-bar"><img src="/site/bot-bushel.webp" width="29" height="29" alt="">Bushel <strong>Groceries</strong></div>
  <template><button class="g-pencil" type="button"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m4 16 12-12 4 4-12 12-5 1zM14 6l4 4"/></svg></button></template>
  <div class="g-board">
    <div class="g-grid g-active" role="group" aria-label="Groceries"></div>
    <div class="g-caption" id="recent-label">Recently used</div>
    <div class="g-grid g-recent" role="group" aria-labelledby="recent-label"></div>
    <div class="g-shelves"></div>
  </div>
  <div class="g-restore" role="group" aria-label="Restored item quantity" hidden>
    <strong aria-live="polite"></strong>
    <div class="g-amounts"></div>
    <button type="button">Done</button>
  </div>
  <form class="g-find" autocomplete="off">
    <div class="g-backdrop" hidden></div>
    <div class="g-ideas" id="g-options" hidden>
      <div class="g-selected" aria-live="polite" hidden>
        <div><span class="g-status"></span><strong></strong></div>
        <button type="button">Edit</button>
      </div>
      <div class="g-amounts" role="group" aria-label="Quantity"></div>
      <div class="g-caption">Suggestions</div>
      <div class="g-grid g-results" role="group" aria-label="Suggestions"></div>
    </div>
    <div class="g-input">
      <input type="search" aria-label="Search or add" aria-controls="g-options" placeholder="Search or add" autocapitalize="none" spellcheck="false" maxlength="4096" enterkeyhint="done">
      <button type="submit" class="g-add" aria-label="Add item" hidden>+</button>
      <button type="button" hidden>Done</button>
    </div>
    <div role="alert"></div>
  </form>
  <div class="g-live" role="status"></div>
  <dialog class="g-edit" aria-labelledby="g-title">
    <form autocomplete="off">
      <span>Bot · Bushel</span>
      <strong id="g-title"></strong>
      <label>Quantity or quantity: details<input required maxlength="128" autofocus></label>
      <div role="alert"></div>
      <div><button type="button">Cancel</button><button type="submit">Save</button></div>
    </form>
  </dialog>
</div>
<noscript><a href="/site/tour-bushel.mp4">Watch the Bushel demo</a></noscript>`;
