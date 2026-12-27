import wordmarkInk from './wordmark.json' with { type: 'json' };

// The 200-point Wide Cutout P and Cutout Sans vectors are shared with the
// invitation Worker. Keep this module free of Node and bundler dependencies.
export const cutout = 'M43 76C43 51 60 36 84 36H118C149 36 170 57 170 84C170 112 149 133 119 133H86C80 151 64 166 43 168C37 169 34 166 36 160C42 143 43 132 43 111Z M74 84A19 19 0 0 1 93 65H121A19 19 0 0 1 121 103H80Q74 103 74 97Z';
const shell = 'M100 0C134 0 151 0 165 5C179 10 190 21 195 35C200 49 200 66 200 100S200 151 195 165C190 179 179 190 165 195C151 200 134 200 100 200S49 200 35 195C21 190 10 179 5 165C0 151 0 134 0 100S0 49 5 35C10 21 21 10 35 5C49 0 66 0 100 0Z';
export const gradients = {
  red: ['#ff6c2a', '#ff352b', '#df073b'],
  black: ['#43364a', '#261e2c', '#121017'],
  fire: ['#ffbc5d', '#ff693f', '#ff365c'],
};
export const ivory = '#fffaf0';

function gradient(name) {
  const [top, middle, bottom] = gradients[name];
  return `<linearGradient id="pepper-${name}" x1=".3" x2=".72" y2="1">
    <stop stop-color="${top}"/><stop offset=".48" stop-color="${middle}"/><stop offset="1" stop-color="${bottom}"/>
  </linearGradient>`;
}

// Launchers supply the mask and lighting. Flat surfaces use the signature
// edge, glint and shadow. The adaptive SVG can also be embedded inline.
export function artwork({ size = 1024, appearance = 'system', masked = false, foreground = true } = {}) {
  const dark = appearance === 'ember';
  const base = masked ? '<rect width="200" height="200"' : `<path d="${shell}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${size}" height="${size}" role="img" aria-label="Pepper">
  <defs>
    ${gradient('red')}
    ${gradient('black')}
    ${gradient('fire')}
    <linearGradient id="pepper-glint" x2=".14" y2="1">
      <stop stop-color="#fff" stop-opacity=".65"/><stop offset=".45" stop-color="#fff" stop-opacity=".03"/><stop offset="1" stop-color="#210e26" stop-opacity=".12"/>
    </linearGradient>
  </defs>
  ${appearance === 'system' ? `<style>@media (prefers-color-scheme:dark) {
    .pepper-shell { fill:url(#pepper-black) }
    .pepper-shadow { fill:#060208 }
    .pepper-letter { fill:url(#pepper-fire) }
  }</style>` : ''}
  ${base} class="pepper-shell" fill="url(#pepper-${dark ? 'black' : 'red'})"/>
  ${masked ? '' : `<path d="${shell}" transform="translate(.8 .8) scale(.992)" fill="none" stroke="url(#pepper-glint)" stroke-width="1.5"/>
  <path class="pepper-shadow" d="${cutout}" fill-rule="evenodd" transform="translate(0 4)" fill="${dark ? '#060208' : '#b80a31'}" opacity=".35"/>`}
  ${foreground ? `<path class="pepper-letter" fill-rule="evenodd" d="${cutout}" fill="${dark ? 'url(#pepper-fire)' : ivory}"/>` : ''}
</svg>`;
}

export function wordmark({ width = 470 } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 470 132" width="${width}" height="${width * 132 / 470}" role="img" aria-label="Pepper">
  <style>@media (prefers-color-scheme:dark) { .pepper-type { fill:${wordmarkInk.dark} } }</style>
  <defs>
    <path id="pepper-sans-p" d="M0 23H21V32C26 25 34 21 45 21C66 21 80 38 80 61C80 85 65 102 44 102C34 102 27 98 22 92V126H0ZM22 61V75Q22 81 28 81H39C50 81 58 73 58 61C58 49 50 41 40 41C29 41 22 49 22 61Z"/>
    <path id="pepper-sans-e" d="M76 68H22C24 79 31 85 42 85C50 85 56 82 60 76L75 85C68 96 57 102 41 102C16 102 0 86 0 62C0 38 16 21 39 21C63 21 78 39 76 68ZM22 54H55C54 44 48 38 39 38C30 38 24 44 22 54Z"/>
  </defs>
  <g class="pepper-type" fill="${wordmarkInk.light}" fill-rule="evenodd">
    <path d="M0 2H45C69 2 84 16 84 38C84 60 69 74 45 74H24V100H0ZM23 38V50Q23 54 27 54H44C54 54 61 48 61 38C61 28 54 22 44 22H39C30 22 23 28 23 38Z"/>
    <use href="#pepper-sans-e" x="83"/><use href="#pepper-sans-p" x="166"/><use href="#pepper-sans-p" x="253"/><use href="#pepper-sans-e" x="337"/>
    <path d="M420 23H441V37C445 28 452 21 466 22V44C449 43 442 50 442 66V100H420Z"/>
  </g>
</svg>`;
}
