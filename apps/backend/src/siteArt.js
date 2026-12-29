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
</defs></svg>`;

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
