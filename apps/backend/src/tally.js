import { tour } from './platform.js';
// This starts with a posted poll. Only the local preview has a perspective switcher.
const days = ['Friday', 'Saturday', 'Sunday'];
export const tally = `<section id="tally" aria-labelledby="tally-title">
  <div class="tally-about">
    <h2 id="tally-title">Find a night<br> with <em>Tally</em></h2>
    <p>One poll in the group chat. A private ballot for each friend. Tally counts the votes and shows the group the totals when voting ends.</p>
    ${tour('tally', 'Tally')}
    <p>Vote as Sam. Switch to Jo to change her vote. To reveal the results, choose Organizer, then Vote and Close poll.</p>
    <a href="/bots/reference#ballot">Build a private ballot →</a>
  </div>
  <div class="tally-stage">
    <div class="tally-view" role="group" aria-label="View the poll as" hidden>
      <button aria-pressed="true">Sam</button>
      <button aria-pressed="false">Jo</button>
      <button aria-pressed="false">Organizer</button>
    </div>
    <div class="tally-chat">
      <div class="tally-head">Dinner club</div>
      <div class="tally-card">
        <b><img class="bot-icon" src="/site/bot-tally.webp" width="26" height="26" alt=""> Tally</b>
        <h3>Which night works for dinner?</h3>
        <div class="tally-shared">
          <small role="status">Choose one or more · 3 voted</small>
          <ul>${days.map(day => `<li><span>${day}</span><b></b><progress aria-label="${day}" hidden></progress></li>`).join('')}</ul>
          <small class="tally-caption">Results appear when the poll closes.</small>
          <div class="tally-row" hidden>
            <button data-vote>Vote</button>
          </div>
        </div>
        <div class="tally-private" hidden>
          <div><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="8" rx="2"/><path d="M5 7V4a3 3 0 0 1 6 0v3"/></svg>Only you · <span>Choose one or more</span></div>
          <form autocomplete="off" hidden>
            <fieldset aria-label="Choose one or more">
              ${days.map(day => `<label><input type="checkbox">${day}</label>`).join('')}
            </fieldset>
            <small>The bot operator can see your vote.</small>
            <div class="tally-row"><button type="button" data-back>Cancel</button><button type="submit" disabled>Submit vote</button></div>
          </form>
          <div class="tally-receipt" hidden>
            <p role="status"></p>
            <div class="tally-row"><button data-back>Back to poll</button><button data-change>Change vote</button></div>
          </div>
          <button data-close hidden>Close poll</button>
        </div>
      </div>
      <dialog aria-labelledby="tally-question" closedby="any">
        <strong id="tally-question">Close this poll?</strong>
        <p>End voting and share the results with the group? This can’t be undone.</p>
        <form method="dialog" class="tally-row">
          <button value="cancel" autofocus>Cancel</button><button value="close">Close poll</button>
        </form>
      </dialog>
    </div>
    <div class="tally-tools" hidden><span>Local preview</span><button>↺ Reset demo</button></div>
  </div>
</section>`;
