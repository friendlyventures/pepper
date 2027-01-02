import { tour } from './platform.js';
// This starts with a posted poll. Only the local preview has a perspective switcher.
const question = 'Which night works for dinner?';
const days = ['Friday', 'Saturday', 'Sunday'];
export const tally = `<section id="tally" aria-labelledby="tally-title">
  <div class="tally-about">
    <h2 id="tally-title"><em>Tally</em></h2>
    <p>Everyone sees the same poll in chat. Each voter gets a private ballot. The group sees how many people have voted, then the results when voting ends.</p>
    ${tour('tally', 'Tally')}
    <p>Vote as Sam, then switch to Jo to change her vote. As Organizer, choose Vote and confirm Close poll. Dismiss the ballot to see the totals.</p>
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
        <h3>${question}</h3>
        <div class="tally-shared">
          <small role="status">Choose one or more · 3 voted</small>
          <ul>${days.map(day => `<li><span>${day}</span><i></i><b></b><progress aria-label="${day}" hidden></progress></li>`).join('')}</ul>
          <small class="tally-caption">Results appear when the poll closes.</small>
          <div class="tally-row" hidden>
            <button data-vote>Vote</button>
          </div>
        </div>
      </div>
      <div class="tally-private" hidden>
        <div class="tally-panel-title">
          <b>Tally · <span>Choose one or more</span></b>
          <small>Only you</small>
          <button data-back aria-label="Dismiss bot keyboard"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m3 7 7 7 7-7"/></svg></button>
        </div>
        <p role="status" class="tally-success" hidden>Vote recorded</p>
        <h3>${question}</h3>
        <form autocomplete="off" hidden>
          <p role="alert" hidden>Choose at least one option before voting.</p>
          <fieldset aria-label="Choose one or more">
            ${days.map(day => `<label><input type="checkbox" role="switch">${day}</label>`).join('')}
          </fieldset>
          <small>The bot operator can see your vote.</small>
          <div class="tally-row"><button type="submit">Submit vote</button></div>
        </form>
        <div class="tally-receipt" hidden>
          <p></p>
          <button data-change>Change vote</button>
        </div>
        <p class="tally-ended" role="status" hidden>Voting has ended. See the group poll for results.</p>
        <p class="tally-question" role="alert" hidden>End voting and share the results with the group? This can’t be undone.</p>
        <button data-close hidden>Close poll</button>
        <button data-cancel hidden>Cancel</button>
      </div>
    </div>
    <div class="tally-tools" hidden><span>Browser simulation</span><button>↺ Reset demo</button></div>
  </div>
</section>`;
