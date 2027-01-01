import palette from '../../../packages/brand/pepper.json' with { type: 'json' };
import wordmark from '../../../packages/brand/wordmark.json' with { type: 'json' };

const colors = mode => Object.entries(palette[mode]).map(([role, color]) => '--p-' + role + ':' + color).join(';');

// Both the landing page and the rest of the site follow the app's system defaults.
// Keep a dark surface for the film, the photo receipt, the sunset panel and code examples in either theme.
export const themes = `
[data-theme=cayenne]{${colors('cayenne')};--p-wordmark:${wordmark.light};color-scheme:light}
[data-theme=ember],#top :is(.friends,.movie,.receipt),.public-page .terminal,.snippet,.inspect>div{${colors('ember')};--p-wordmark:${wordmark.dark};color-scheme:dark}
body{accent-color:var(--p-primary)}
::selection{background:var(--p-selection);color:var(--p-text)}
[data-theme=cayenne]{--sky:url(#ph-dawn);--sun:#fff7ce;--mist:.75;--ridge:#ff9869;--hill:#ee6f4c;--land:#ce472d;--front:#a4322e;--bush:#702334}
[data-theme=ember]{--sky:url(#ph-dusk);--sun:#ffce99;--mist:.16;--ridge:#a74b5b;--hill:#813952;--land:#512644;--front:#361d3b;--bush:#261834}
`;
export const style = themes + `
#pw-site{--ink:var(--p-text);--red:var(--p-primary);--wash:#ffeedb;--field:#ffe3c0;--flare:#ffab6c;--soft:#fff3e9;--glow:#ffd6ad;--shade:#48152130;--edge:#371e2638;--cloud:#fffdf5;container-type:inline-size;background:var(--p-background);color:var(--ink);font:400 15px/1.48 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;letter-spacing:-.008em;isolation:isolate}
#pw-site[data-theme=ember]{--wash:#372336;--field:#7d3949;--flare:#eb806a;--soft:#2b2229;--glow:#624052;--shade:#0006;--edge:#ffffff40;--cloud:#f6dabc}
#pw-site *{box-sizing:border-box}
#pw-site [hidden]{display:none!important}
#pw-site button{cursor:pointer;background:none;appearance:none;border:none;font:inherit;letter-spacing:inherit;padding:0;margin:0;color:inherit;text-align:inherit;transition:background-color .16s,color .16s}
#pw-site svg{display:block}
#pw-site .ic{stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;fill:none;width:19px;height:19px;flex:none}
#pw-site .pw-nav,#pw-site .pw-brand,#pw-site .pw-row,#pw-site .pw-btn,#pw-site .pw-theme{display:flex;align-items:center;gap:10px}
#pw-site .pw-nav{padding:20px 0;gap:clamp(14px,3cqw,34px);font-size:14px;font-weight:550;position:relative;z-index:2}
#pw-site .pw-brand{margin-right:auto;gap:7px}
#pw-site .pw-links{display:flex;align-items:center;gap:inherit}
@container(max-width:650px){
  #pw-site .pw-nav{flex-wrap:wrap}
  #pw-site .pw-nav .pw-links{order:1;width:100%;justify-content:space-between;gap:4px}
  #pw-site .pw-nav .pw-links a{display:flex;align-items:center;min-height:38px}
}
#pw-site .pw-brand svg:first-child{width:35px;height:35px}
#pw-site .pw-brand svg+svg{width:102px;height:30px}
#pw-site .pw-theme{border-radius:50%;width:36px;height:36px;background:var(--p-surface);justify-content:center}
#pw-site .pw-nav a[aria-current=page],#pw-site .pw-nav a:hover,#pw-site .pw-link{color:var(--p-primary)}
#pw-site .pw-btn{font-weight:600;font-size:14px;line-height:1.25;min-height:44px;justify-content:center;background:var(--p-primary);color:var(--p-onPrimary);border-radius:40px;padding:12px 19px;gap:7px;text-align:center}
#pw-site .pw-btn:hover{background:var(--p-primaryHover)}
#pw-site .pw-btn .ic{width:17px;height:17px}
#pw-site .pw-btn.alt{background:var(--p-background);box-shadow:inset 0 0 0 1px var(--edge);color:var(--ink)}
#pw-site .pw-btn.alt:hover,#pw-site .pw-theme:hover{background:var(--p-surface)}
#pw-site .pw-link{font-weight:600}
#pw-site .pw-link:hover{text-decoration:underline;text-underline-offset:3px}
#pw-site .pw-row{flex-wrap:wrap}
#pw-site h1,#pw-site h2,#pw-site h3,#pw-site p{margin:0;color:inherit}
#pw-site h1,#pw-site h2,#pw-site h3{font-family:inherit;line-height:1.04;font-weight:680;letter-spacing:-.028em;text-wrap:balance}
#pw-site h1{font-size:clamp(38px,5.6cqw,62px)}
#pw-site h2{font-size:clamp(25px,3.6cqw,40px)}
#pw-site h3{font-size:20px;letter-spacing:-.022em}
#pw-site p{color:var(--p-muted);text-wrap:pretty}
#pw-site .pw-lead{font-size:clamp(16px,1.92cqw,20px);line-height:1.48;max-width:420px;margin:21px 0 25px;letter-spacing:-.012em}

#pw-site :is(.pw-nav,.pw-inner,.details,footer){width:min(89%,1100px);margin-inline:auto}
#pw-site h1 span{color:var(--red)}
#pw-site .pw-inner{padding-block:clamp(36px,5cqw,72px)}
#pw-site .pw-split{display:grid;grid-template-columns:1fr 1fr;gap:5cqw;align-items:center;min-height:60vh}
#pw-site .pw-split .pw-lead{font-size:clamp(16px,1.8cqw,19px)}
#pw-site .pw-artwork{width:100%;height:auto;aspect-ratio:320/150;border-radius:22px;overflow:hidden}
#pw-site .pw-list{border-block:1px solid var(--p-line)}
#pw-site .pw-list>*{display:flex;align-items:center;gap:14px;width:100%;padding:20px 4px}
#pw-site .pw-list>*+*{border-top:1px solid var(--p-line)}
#pw-site .pw-list strong{display:block;font-size:19px;letter-spacing:-.01em}
#pw-site .pw-list small{color:var(--p-muted);font-size:14px;line-height:1.45}
#pw-site .pw-list .pw-update{display:none}
#pw-site .pw-list .pw-notice{display:block;margin-top:6px}
#pw-site .pw-list :target .pw-update{display:block;margin-top:6px;color:var(--p-text)}
#pw-site .pw-list a:target,#pw-site .pw-list a:hover,#pw-site .pw-list .ic:last-child{color:var(--red)}
#pw-site .pw-list .ic:first-child{width:29px;height:29px;stroke-width:1.55}
#pw-site .pw-list .ic:last-child{margin-left:auto}
#pw-site .pw-kicker{color:var(--red);font-weight:600;margin-bottom:14px}
#pw-site #apps .pw-link{display:inline-block;margin-top:20px}

#pw-site .pw-changelog{max-width:900px}
#pw-site .pw-log-bar,#pw-site .pw-log-bar nav,#pw-site .pw-log-bar a{display:flex;align-items:center}
#pw-site .pw-log-bar{justify-content:space-between;margin-top:24px;font-weight:600}
#pw-site .pw-log-bar nav{gap:clamp(16px,3.5cqw,32px);color:var(--p-muted)}
#pw-site .pw-log-bar a{min-height:48px;gap:5px}
#pw-site .pw-log-bar a:hover,#pw-site .pw-log-bar [aria-current]{color:var(--p-primary)}
#pw-site .pw-log-bar [aria-current]{box-shadow:inset 0 -3px currentColor}
#pw-site .pw-day{border-top:1px solid var(--p-line);display:grid;grid-template-columns:21% minmax(0,1fr);gap:3%;padding-block:clamp(28px,4cqw,44px)}
#pw-site .pw-day h2{position:sticky;top:24px;align-self:start;font-size:17px;line-height:1.55;letter-spacing:-.01em;color:var(--p-muted)}
#pw-site .pw-day h3{line-height:1.3;font-size:clamp(18px,2.4cqw,21px)}
#pw-site .pw-day a:hover{color:var(--p-primary);text-decoration:underline;text-underline-offset:4px}
#pw-site .pw-day section{scroll-margin-top:24px}
#pw-site .pw-day:target h2,#pw-site .pw-day section:target h3{color:var(--p-primary)}
#pw-site .pw-day section+section{margin-top:30px}
#pw-site .pw-day ul{padding-left:1.2em;margin:10px 0 0;font-size:16px;line-height:1.55;color:var(--p-text);overflow-wrap:anywhere}
#pw-site .pw-day li+li{margin-top:7px}
#pw-site .pw-day li::marker{color:var(--red)}

#pw-site .intro :is(h1,h2){font-size:clamp(34px,4.3cqw,52px)}
#pw-site .intro p{margin:10px 0 32px;max-width:none;font-size:18px}
#pw-site .install-grid{display:grid;grid-template-columns:minmax(0,1.75fr) minmax(0,1fr);gap:clamp(28px,5vw,68px);align-items:start}
#pw-site .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
#pw-site .terminal{--pad:clamp(12px,2vw,24px);border-radius:19px;background:#231d24;color:#fff5e9;border:1px solid #ffffff1f}
#pw-site fieldset{position:relative;min-width:0;border:none;margin:0;padding:0}
#pw-site .terminal label{display:inline-block;color:#cec2c5;font-size:14px;font-weight:560;margin:0 0 0 var(--pad);padding:17px 0 14px;cursor:pointer;border-bottom:2px solid transparent}
#pw-site .terminal label:hover{color:white}
#pw-site .terminal input:checked+label{color:#ffb191;border-color:currentColor}
#pw-site .terminal input:focus-visible+label{outline:2px solid #ffb191;outline-offset:1px}
#pw-site .install-grid:not(:has(#run:checked)) .run,#pw-site .install-grid:has(#run:checked) .compose{display:none}
#pw-site .filename{border-top:1px solid #fff2;padding:14px var(--pad);font-size:13px;color:#cec2c5;display:flex;justify-content:space-between}
#pw-site .filename a{color:#ffb191}
#pw-site .terminal .command{border-top:1px solid #fff2;padding:18px var(--pad)}
#pw-site .pw-code{display:block;min-width:0;white-space:pre;overflow-x:auto;overscroll-behavior-inline:contain;letter-spacing:-.015em;font:clamp(12px,1.06vw,13px)/1.6 Menlo,Consolas,monospace}
#pw-site #compose-yaml{max-height:min(21lh,55vh);overflow-y:auto}
#pw-site .terminal .pw-code:focus-visible{outline-color:#ffb191}
#pw-site .command button{display:none;align-items:center;gap:5px;font-size:13px;font-weight:560;border-radius:8px;padding:8px 9px;flex:none}
#pw-site .command button:hover{background:var(--p-line)}
#pw-site .command .ic{width:15px;height:15px}
#pw-site .terminal .command button{position:absolute;right:12px;top:9px;background:#fff1}
#pw-site .terminal .command button:hover{background:#ffffff20}
#pw-site .instructions{padding-top:6px}
#pw-site :is(.instructions,.details) :is(h2,h3){font-size:23px;letter-spacing:-.022em;margin-bottom:11px}
#pw-site .instructions :is(h2,h3):not(:first-child){margin-top:32px}
#pw-site .install-grid:has(#run:checked) .instructions .compose+:is(h2,h3){margin-top:0}
#pw-site .instructions p{margin-bottom:12px}
#pw-site .instructions .command{background:var(--p-surface);display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 8px 8px 15px;border-radius:12px}
#pw-site .instructions code:not(.pw-code){font-family:Menlo,Consolas,monospace;color:var(--ink);font-size:.9em}
#pw-site details{margin:12px 0 16px}
#pw-site summary{color:var(--p-primary);font-weight:600}
#pw-site details p{margin-top:10px}
#pw-site .details{display:grid;grid-template-columns:repeat(3,1fr);gap:4vw;padding:45px 0 55px;border-top:1px solid var(--p-line)}
html{margin:0;background:${palette.cayenne.background}}
@media(prefers-color-scheme:dark){html{background:${palette.ember.background}}}
body{margin:0 auto;display:flex;flex-direction:column;min-height:100vh}
a{color:inherit;text-decoration:none}
.symbols{position:absolute}
:focus-visible{outline:3px solid var(--p-primary);outline-offset:4px}
summary{cursor:pointer}
#pw-site .pw-nav .pw-theme{cursor:pointer;flex-shrink:0}
#pw-site footer{display:flex;flex-wrap:wrap;gap:12px 24px;padding:24px 0 36px;color:var(--p-muted);border-top:1px solid var(--p-line);font-size:14px}
#pw-site footer span{margin-right:auto}
#pw-site footer a:hover{text-decoration:underline}
#pw-site article{max-width:760px;margin:auto;padding:4cqw 5.4cqw 6cqw}
#pw-site article h2{margin:1.4em 0 .5em;font-size:26px}
#pw-site article p{margin:1em 0}
#pw-site article a{color:var(--p-primary);text-decoration:underline;overflow-wrap:anywhere}
#pw-site .pw-why{width:min(89%,680px);padding:clamp(22px,4cqw,58px) 0 6cqw;line-height:1.6;font-size:clamp(16px,1.5cqw,18px)}
#pw-site .pw-why .pw-lead{color:var(--ink);max-width:55ch;margin:16px 0 24px;font-size:clamp(19px,2cqw,23px)}
#pw-site .pw-homes{width:100%;height:auto;background:linear-gradient(transparent,var(--wash));border-radius:18px;margin-bottom:24px}
#pw-site .pw-why h2{font-size:clamp(22px,3cqw,27px);line-height:1.18}
#pw-site .pw-why a{text-underline-offset:3px}
#pw-site .pw-why .pw-row{gap:20px;margin-top:28px;font-size:15px}
#pw-site .pw-why .pw-btn{color:var(--p-onPrimary);text-decoration:none}
#pw-site main{flex:1}
#pw-site .private{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);overflow-wrap:anywhere}
#pw-site .private code:not(:empty){display:block;margin:0 0 24px}
#pw-site .private p{margin:16px 0}
#pw-site .private .pw-row{margin:16px 0 24px}
#pw-site .pw-theme{display:none}
#pw-site[data-js] .pw-theme,#pw-site[data-js] .command button{display:flex}
#pw-site .pw-split>*{min-width:0}

@container(max-width:840px){
  #pw-site .install-grid{grid-template-columns:minmax(0,1fr)}
  #pw-site .details{gap:24px}
  #pw-site .pw-btn{padding-inline:16px}
}
@container(max-width:720px){
  #pw-site .pw-day{grid-template-columns:minmax(0,1fr);gap:16px}
  #pw-site .pw-day h2{position:static;font-size:15px}
  #pw-site .pw-day section+section{margin-top:24px}
  #pw-site .pw-split,#pw-site .details{grid-template-columns:minmax(0,1fr)}
  #pw-site .pw-nav{padding:15px 0;font-size:13px}
  #pw-site .pw-brand svg:first-child{width:29px;height:29px}
  #pw-site .pw-brand svg+svg{width:80px;height:24px}
  #pw-site .intro p{font-size:16px;margin-bottom:21px}
  #pw-site footer span{width:100%}
}
@container(max-width:410px){
  #pw-site .pw-nav{gap:10px}
  #pw-site .pw-btn{font-size:13px;padding-inline:12px;gap:5px}
  #pw-site .terminal label{font-size:13px}
  #pw-site .terminal .command button{right:7px;top:8px}
  #pw-site .terminal .command button .ic{display:none}
}
@container(max-width:365px){
  #pw-site .pw-nav{font-size:12px;gap:8px;width:94%}
  #pw-site .terminal label{font-size:12px;margin-left:9px}
  #pw-site .terminal .command button{font-size:12px;padding-inline:6px}
  #pw-site .intro :is(h1,h2){font-size:29px}
}

`;
