// The houses and palette are shared with the home page.
export const why = `<article class="pw-why">
  <h1>Why <span>Pepper?</span></h1>
  <p class="pw-lead">We keep years of our lives in our messages. Even those of us who host our own photos and files usually leave our conversations in someone else’s hands.</p>
  <svg class="pw-homes" viewBox="0 0 720 146" aria-hidden="true">
    <circle cx="550" cy="73" r="51" fill="var(--glow)"/>
    <circle cx="550" cy="73" r="37" fill="var(--flare)"/>
    <path d="M0 62Q121 149 300 98T720 89V146H0Z" fill="var(--ridge)"/>
    <path d="M0 95Q98 74 246 113T539 102Q664 49 720 62V146H0Z" fill="var(--hill)"/>
    <path d="M152 66Q360 -20 568 66" stroke="var(--red)" stroke-width="3" stroke-linecap="round" stroke-dasharray="2 10" fill="none"/>
    <path d="M339 9h42a8 8 0 0 1 8 8v15a8 8 0 0 1-8 8h-23l-11 9v-9h-8a8 8 0 0 1-8-8V17a8 8 0 0 1 8-8" fill="var(--red)"/>
    <g fill="var(--p-background)"><circle cx="349" cy="25" r="3"/><circle cx="360" cy="25" r="3"/><circle cx="371" cy="25" r="3"/></g>
    <g color="var(--bush)">
      <use href="#pw-pine" x="35" y="45" width="28" height="85"/><use href="#pw-pine" x="62" y="71" width="20" height="58"/>
      <use href="#pw-pine" x="621" y="54" width="23" height="70"/><use href="#pw-pine" x="648" y="26" width="32" height="96"/>
    </g>
    <use href="#pw-house" x="94" y="50" width="85" height="76"/>
    <use href="#pw-house" x="530" y="47" width="85" height="76"/>
    <path d="M0 134Q95 106 240 125T481 123Q588 100 720 121V146H0Z" fill="var(--front)"/>
  </svg>
  <p>We built Pepper because we wanted to run our own messenger. If you use Signal or Telegram, the chats will feel familiar. Behind the scenes, Pepper is federated, much like <a href="https://docs.joinmastodon.org/user/network/" rel="noreferrer">Mastodon</a>.</p>
  <p>I can run a server for my family, you can run one for yours, and we can all be in the same group chat.</p>
  <p>You can run Pepper in Docker at home. <a href="https://docs.iroh.computer/concepts/nat-traversal" rel="noreferrer">Iroh handles NAT traversal</a> so the servers can connect directly over the internet. You don’t need a VPN, port forwarding or a separate networking account.</p>
  <p>Every connection is encrypted, even when it goes through a relay. Each server stores a readable copy of its conversations, so it matters who runs yours.</p>
  <p>On your server, <a href="https://github.com/friendlyventures/pepper-node#back-up-the-node" rel="noreferrer">one Docker volume</a> holds the message database and all the media you’ve sent and received. Your devices sync with that same archive. You can move it to a new machine or include it in your regular backups. If we stopped working on Pepper tomorrow, you’d still have your history.</p>
  <p>You could write a script to pull photos from the family chat into <a href="https://docs.immich.app/features/command-line-interface/" rel="noreferrer">Immich</a> or bookmark links from the conversation in <a href="https://docs.karakeep.com/api/karakeep-api/" rel="noreferrer">Karakeep</a>. It can go back years, then pick up where it left off each night.</p>
  <p>And sometimes it’s just fun to tinker. You can build <a href="/apps">apps</a> that open as full pages and <a href="/bots">bots</a> that respond to messages. Both use the <a href="/bots/reference">same API</a>. We’re making both the apps and the server open source so you can add a feature, contribute it upstream or keep a fork of your own.</p>
  <div class="pw-row"><a href="/setup" class="pw-btn">Run with Docker <svg class="ic" aria-hidden="true"><use href="#pw-next"/></svg></a><a href="/privacy.html">Privacy details</a></div>
</article>`;
