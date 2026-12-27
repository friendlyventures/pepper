import { artwork, wordmark } from '../../../packages/brand/mark.mjs';

// Inline the shared vectors as reusable symbols. Each mark needs its own
// gradient IDs, and this site lets the reader override the system theme.
function symbol(id, svg) {
  return svg.replace(/<svg [^>]*viewBox="([^"]+)"[^>]*>/, '<symbol viewBox="$1">')
    .replace('</svg>', '</symbol>')
    .replace(/<style>[\s\S]*?<\/style>/, '')
    .replace(/class="pepper-type" fill="[^"]+"/, 'fill="currentColor"')
    .replaceAll('pepper-', id + '-')
    .replace('<symbol ', '<symbol id="' + id + '" ');
}

export const symbols = `<svg width="0" height="0" class="symbols" aria-hidden="true">
  <defs>
    ${symbol('pepper-cayenne', artwork({ appearance: 'cayenne' }))}
    ${symbol('pepper-ember', artwork({ appearance: 'ember' }))}
    ${symbol('pepper-sans', wordmark())}
    <symbol id="pep-ava" viewBox="0 0 64 64">
        <rect width="64" height="64" fill="#acdcca"/>
        <path d="M7 64Q9 48 31 47Q53 46 58 64" fill="#455194"/>
        <path d="M24 39H41L40 49Q35 56 25 50Z" fill="#b35d44"/>
        <path d="M14 22Q16 5 36 8Q54 10 50 37Q48 49 38 49C25 49 20 41 20 37Q12 38 13 31Q13 27 18 28Z" fill="#ec9b6b"/>
        <path d="M18 31C15 20 7 22 12 14C9 6 20 3 24 6C29-1 36 1 39 4C49 0 58 10 51 17C50 22 42 21 36 18Q34 26 26 24L24 33Z" fill="#362633"/>
        <circle cx="33" cy="30" r="1.6"/><circle cx="45" cy="30" r="1.6"/>
        <path d="M34 39q4 4 9 0" stroke="#85393b" stroke-width="2" stroke-linecap="round" fill="none"/>
      </symbol>
      <symbol id="pep-maya" viewBox="0 0 64 64">
        <rect width="64" height="64" fill="#f6bfad"/>
        <path d="M7 50C11 38 3 23 13 12C25-4 51 0 55 18C58 28 52 38 62 48Q36 67 7 50" fill="#482a38"/>
        <path d="M6 65Q10 48 33 47Q54 46 61 65" fill="#b73728"/>
        <path d="M24 41V51Q34 59 41 50L39 38" fill="#c77b5c"/>
        <path d="M16 25Q29 25 34 12Q38 22 46 26Q51 21 52 27Q52 35 46 35Q43 47 32 48Q15 47 16 25" fill="#ffc08d"/>
        <g fill="#321729"><ellipse cx="23" cy="30" rx="1.6" ry="2.1"/><ellipse cx="37" cy="30" rx="1.6" ry="2.1"/></g>
        <path d="M25 38q5 5 10 0" fill="none" stroke="#a84835" stroke-width="2" stroke-linecap="round"/>
        <circle cx="48" cy="35" r="2.5" fill="#fff2c8"/>
      </symbol>
      <symbol id="pep-go" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></symbol>
      <symbol id="pep-back" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></symbol>
      <symbol id="pep-signal" viewBox="0 0 60 14"><path d="M1 12V9h3v3zm5 0V7h3v5zm5 0V5h3v7zm5 0V2h3v10zM23 5q7-7 14 0l-2 2q-5-5-10 0zm3 3q4-4 8 0l-2 2q-2-2-4 0zm3 3q1-1 2 0l-1 1.5z" fill="currentColor"/><rect x="41" y="2.5" width="16" height="9" rx="2.5" fill="none" stroke="currentColor"/><rect x="42.5" y="4" width="13" height="6" rx="1" fill="currentColor"/><path d="M59 5v4" stroke="currentColor"/></symbol>
      <linearGradient id="ph-dawn" x2="0" y2="1"><stop stop-color="#ffb088"/><stop offset="1" stop-color="#ffedd1"/></linearGradient>
      <linearGradient id="ph-dusk" x2="0" y2="1"><stop stop-color="#36264f"/><stop offset=".62" stop-color="#945472"/><stop offset="1" stop-color="#ff9371"/></linearGradient>
      <symbol id="ph-valley" viewBox="0 0 320 150" preserveAspectRatio="xMidYMid slice">
        <rect width="320" height="150" fill="var(--sky)"/>
        <circle cx="164" cy="89" r="46" fill="var(--sun)"/>
        <g fill="#fff8dd">
          <path d="M12 36q3-7 13-7q9-19 26-5q11-1 15 7l19 5ZM248 27q15-4 19-9q15-11 27 4l17 5Z" opacity="var(--mist)"/>
          <path d="M103 17q1 8 8 8q-7 1-8 8q-1-7-8-8q7 0 8-8M210 29q1 9 9 9q-8 1-9 9q-1-9-9-9q8 0 9-9M62 53l2-4 2 4-2 4ZM226 12l2-4 2 4-2 4Z"/>
        </g>
        <path d="M0 53C75 53 130 111 172 104Q271 64 320 50V150H0Z" fill="var(--ridge)"/>
        <path d="M0 104Q49 56 130 100T320 66V151H0Z" fill="var(--hill)"/>
        <path d="M0 130Q38 78 105 106Q186 130 239 97T320 71V151H0Z" fill="var(--land)"/>
        <g fill="#512337">
          <path d="M30 113V61Q15 78 17 98Q18 108 30 106Z M30 106Q57 104 30 61Z M118 110V75Q98 105 118 106ZM118 106Q135 104 118 75Z"/>
          <path d="M278 103V51Q260 77 265 92Q270 100 278 99ZM278 99Q304 97 278 51Z M300 100V71Q282 99 300 98ZM300 98Q316 97 300 71Z"/>
        </g>
        <g transform="translate(49 56)">
          <path fill="#9f3735" d="M0 26H57V57H0Z"/>
          <path fill="#fff0cd" d="M0 26L19 5L38 26V57H0Z"/>
          <path fill="#512337" d="M-5 28L18 2H44L63 28H37L18 8L0 28Z"/>
          <path fill="#ca3030" d="M13 57V44a6 6 0 1 1 12 0V57Z"/>
          <circle cx="19" cy="26" r="4.5" fill="#fc9860"/>
          <path d="M44 35h7v10h-7z" fill="#ffdd82"/>
        </g>
        <g transform="translate(256 39) scale(-1.13 1.13)">
          <path fill="#702839" d="M41 22V5h8v17Z"/>
          <path fill="#c04435" d="M0 26H57V57H0Z"/>
          <path fill="#fff6de" d="M0 26L19 5L38 26V57H0Z"/>
          <path fill="#f53e29" d="M-5 28L18 2H44L63 28H37L18 8L0 28Z"/>
          <path fill="#54273c" d="M13 57V44a6 6 0 1 1 12 0V57Z"/>
          <path d="M44 34h7v10h-7z" fill="#ffdc7d"/>
          <circle cx="19" cy="26" r="4.5" fill="#ff9b53"/>
        </g>
        <path fill="var(--front)" d="M0 111Q36 101 109 116Q167 126 202 107Q260 87 320 101V150H0Z"/>
        <path fill="#ffb588" d="M230 101Q251 113 196 120T154 150H95Q65 128 174 118Q241 111 230 101Z"/>
        <path d="M170 109Q147 86 155 76Q163 70 170 78Q179 70 186 77Q193 86 170 109Z" transform="translate(60 -23) scale(.56)" fill="#f03434"/>
        <path d="M0 119Q4 109 17 114Q23 100 39 114Q64 119 83 151H0ZM320 106Q303 98 289 119Q266 112 261 131Q238 125 220 151H320Z" fill="var(--bush)"/>
      </symbol>

 <symbol id="pw-moon" viewBox="0 0 24 24"><path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/></symbol>
 <symbol id="pw-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></symbol>
 <symbol id="pw-down" viewBox="0 0 24 24"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></symbol>
 <symbol id="pw-next" viewBox="0 0 24 24"><path d="M3 12h17m-7-7 7 7-7 7"/></symbol>
 <symbol id="pw-pine" viewBox="0 0 24 70"><path d="M10 70V58C-6 56-1 27 12 0C25 25 30 57 14 58V70Z" fill="currentColor"/></symbol>
 <symbol id="pw-house" viewBox="0 0 100 89"><path d="M11 36H91V86H11Z" fill="#a51f2a"/><path d="M11 36L39 5L67 36V86H11Z" fill="#fff1d3"/><path d="M2 40L36 2H68L99 40H66L37 11L12 40Z" fill="#57213a"/><path d="M29 86V66a10 10 0 0 1 20 0V86Z" fill="#ef492b"/><circle cx="39" cy="38" r="7" fill="#ffb054"/><path d="M75 52h9v15h-9z" fill="#ffcc65"/></symbol>
 <symbol id="pw-lake" viewBox="0 0 300 200" preserveAspectRatio="xMidYMid slice">
   <rect width="300" height="200" fill="url(#ph-dawn)"/><circle cx="184" cy="84" r="46" fill="#fff5ba"/>
   <path d="M0 32L100 99 156 67 201 103 300 50V170H0" fill="#fa8458"/>
   <path d="M0 51L98 106 155 119 234 83 264 86 300 72V150H0" fill="#b6393c"/>
   <path d="M0 75L119 122H0M300 88L202 111 166 122H300" fill="#73283a"/>
   <path d="M0 121H300V200H0Z" fill="#ffaf72"/><path d="M138 123h85l-30 3 15 3-55 4 48 2-18 4 42 5-85 5 26-7-30-2 22-6-37-3 55-4Z" fill="#fff4bc"/>
   <path d="M0 139Q68 150 118 164Q250 156 300 126V200H0" fill="#642035"/>
   <g color="#371f38"><use href="#pw-pine" width="42" height="138" x="9" y="46"/><use href="#pw-pine" width="26" height="88" x="51" y="99"/><use href="#pw-pine" width="34" height="108" x="256" y="76"/><use href="#pw-pine" width="20" height="68" x="233" y="106"/></g>
   <path d="M0 156Q48 155 117 182Q207 181 300 139V200H0" fill="#371f38"/><path d="M97 36q7-2 11 4q2-7 9-9m10 16q5-2 8 2q2-4 7-5" fill="none" stroke="#57213a" stroke-width="2.5" stroke-linecap="round"/>
 </symbol>
 <symbol id="pw-hills" viewBox="0 0 1000 300" preserveAspectRatio="none">
   <path d="M0 181Q92 165 180 217Q380 261 567 148T865 115Q931 86 1000 36V300H0Z" fill="var(--ridge)"/>
   <path d="M0 198Q155 200 285 243Q419 170 550 205Q810 224 1000 95V300H0Z" fill="var(--hill)"/>
   <path d="M0 213Q194 268 372 235T643 181Q814 136 1000 184V300H0Z" fill="var(--land)"/>
   <g color="var(--bush)"><use href="#pw-pine" x="37" y="138" width="30" height="104"/><use href="#pw-pine" x="68" y="180" width="22" height="62"/><use href="#pw-pine" x="475" y="151" width="24" height="76"/><use href="#pw-pine" x="948" y="78" width="34" height="128"/><use href="#pw-pine" x="921" y="121" width="24" height="83"/></g>
   <use href="#pw-house" x="100" y="166" width="88" height="84"/><use href="#pw-house" x="400" y="171" width="60" height="64"/>
   <path d="M0 235Q80 217 195 245Q318 272 434 225Q660 151 771 195T1000 142V300H0Z" fill="var(--front)"/>
   <path d="M132 235Q102 255 226 264T340 302H205Q236 281 154 267T132 235" fill="#ffb68c"/>
   <path d="M0 233Q34 219 58 254Q86 252 94 277Q131 262 165 301H0ZM1000 203Q969 178 948 212Q930 205 918 225Q893 220 878 260Q850 240 808 305H1000Z" fill="var(--bush)"/>
   <g fill="var(--cloud)"><path d="M874 69q12-8 22-8q14-26 38-5q17 0 24 13Z"/><path d="M525 105q17-9 24-10q14-23 33-9q20-3 28 12l14 7Z"/></g>
 </symbol>
</defs></svg>`;

const phone = ` <div class="pw-device" role="img" aria-label="A Pepper chat with Maya sharing a sunset photo and a heart reaction">
   <div class="pw-status">9:41<svg><use href="#pep-signal"/></svg></div>
   <div class="pw-chatname"><span><svg class="ic"><use href="#pep-back"/></svg></span><span><svg class="pw-ava"><use href="#pep-maya"/></svg>Maya<svg class="ic"><use href="#pep-go"/></svg></span><span><svg class="ic" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></span></div>
   <div class="pw-msg">Found our spot 🌲</div>
   <div class="pw-photo"><svg><use href="#pw-lake"/></svg><span><svg viewBox="0 0 24 24"><path d="M12 22C-12 6 6-3 12 6C18-3 36 6 12 22" fill="#ef3e36"/></svg><svg class="pw-ava"><use href="#pep-ava"/></svg></span></div>
   <div class="pw-msg mine">That sunset!</div>
   <div class="pw-msg">Same time tomorrow?</div>
   <div class="pw-msg mine">I’ll bring the coffee ☕</div>
   <div class="pw-sendbar"><span><svg class="ic" viewBox="0 0 24 24"><path d="M12 4v16M4 12h16"/></svg></span><span>Message</span></div>
 </div>`;

export const home = `<section class="pw-hero">
  <svg class="pw-wide" aria-hidden="true" viewBox="0 0 1000 300" preserveAspectRatio="none"><use href="#pw-hills" width="1000" height="300"/></svg>
  <div class="hero-inner">
    <div class="pw-copy">
      <h1>Self-hosted<br><span>messaging.</span></h1>
      <p class="pw-lead">Run Pepper in Docker. Friends can join your server or host their own and still be in the same group chat.</p>
      <div class="pw-row">
        <a class="pw-btn" href="#setup">Run with Docker <svg class="ic" aria-hidden="true"><use href="#pw-next"/></svg></a>
        <a class="pw-btn alt" href="/download"><svg class="ic" aria-hidden="true"><use href="#pw-down"/></svg>Get Pepper</a>
      </div>
    </div>
    <div class="pw-product">${phone}</div>
  </div>
</section>`;

export const details = `<div class="details">
  <div>
    <h2>Across servers</h2>
    <p>Share a contact link to chat with someone on another node. Send a node invite to give them an account on yours.</p>
  </div>
  <div>
    <h2>Behind NAT</h2>
    <p>Pepper uses Iroh to connect directly over UDP, with a relay when a direct connection fails.</p>
  </div>
  <div>
    <h2>On disk</h2>
    <p>Each node stores its copy of the conversation. Node operators can read the messages stored there.</p>
  </div>
</div>`;
