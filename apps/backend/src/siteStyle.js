import palette from '../../../packages/brand/pepper.json' with { type: 'json' };

const colors = mode => Object.entries(palette[mode]).map(([role, color]) => '--p-' + role + ':' + color).join(';');

export const style = `
#pw-site[data-theme=cayenne]{${colors('cayenne')};color-scheme:light}
#pw-site[data-theme=ember]{${colors('ember')};color-scheme:dark}
#pw-site[data-theme=cayenne]{--sky:url(#ph-dawn);--sun:#fff7ce;--mist:.75;--ridge:#ff9869;--hill:#ee6f4c;--land:#ce472d;--front:#a4322e;--bush:#702334}
#pw-site[data-theme=ember]{--sky:url(#ph-dusk);--sun:#ffce99;--mist:.16;--ridge:#a74b5b;--hill:#813952;--land:#512644;--front:#361d3b;--bush:#261834}
#pw-site{--ink:#301c22;--red:#c73422;--wash:#ffeedb;--field:#ffe3c0;--flare:#ffab6c;--soft:#fff3e9;--glow:#ffd6ad;--shade:#48152130;--edge:#371e2638;--cloud:#fffdf5;container-type:inline-size;background:var(--p-background);color:var(--ink);font:400 15px/1.48 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;letter-spacing:-.008em;isolation:isolate}
#pw-site[data-theme=ember]{--ink:#fff4e9;--red:#ff936c;--wash:#372336;--field:#7d3949;--flare:#eb806a;--soft:#2b2229;--glow:#624052;--shade:#0006;--edge:#ffffff40;--cloud:#f6dabc}
#pw-site *{box-sizing:border-box}
#pw-site [hidden]{display:none!important}
#pw-site button{cursor:pointer;background:none;appearance:none;border:none;font:inherit;letter-spacing:inherit;padding:0;margin:0;color:inherit;text-align:inherit;transition:background-color .16s,color .16s}
#pw-site svg{display:block}
#pw-site .ic{stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;fill:none;width:19px;height:19px;flex:none}
#pw-site .pw-nav,#pw-site .pw-brand,#pw-site .pw-row,#pw-site .pw-btn,#pw-site .pw-theme{display:flex;align-items:center;gap:10px}
#pw-site .pw-nav{padding:20px 0;gap:clamp(14px,3cqw,34px);font-size:14px;font-weight:550;position:relative;z-index:2}
#pw-site .pw-brand{margin-right:auto;gap:7px}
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

#pw-site :is(.pw-nav,.pw-inner,.hero-inner,.details,footer){width:min(89%,1100px);margin-inline:auto}
#pw-site .pw-hero{position:relative;isolation:isolate;background:linear-gradient(transparent 27%,var(--wash) 84%);overflow:hidden}
#pw-site .hero-inner{display:grid;grid-template-columns:56% 44%;padding:30px 0 64px;align-items:center}
#pw-site .pw-copy{padding-bottom:54px}
#pw-site .pw-hero h1{font-size:clamp(52px,7.8cqw,92px);line-height:.98;letter-spacing:-.033em;font-weight:710}
#pw-site h1 span{color:var(--red)}
#pw-site .pw-hero .pw-lead{color:var(--ink);max-width: min(96%,460px)}
#pw-site .pw-wide{position:absolute;bottom:-1px;left:50%;transform:translateX(-50%);width:max(100%,920px);height:min(45%,320px);z-index:-1;background:radial-gradient(circle at 84.7% 44%,var(--flare) 0 68px,var(--glow) 69px 92px,transparent 93px)}
#pw-site .pw-product{display:grid;place-items:center;position:relative}
#pw-site .pw-device{width:clamp(216px,25.5cqw,263px);font-size:clamp(11px,1.31cqw,13.4px);line-height:1.3;position:relative;background:var(--p-background);color:var(--p-text);border-radius:3em;padding:.85em .88em .7em;box-shadow:0 0 0 4px #251b22,0 0 0 6px #977c71,0 0 0 7px #382127,0 25px 48px -6px var(--shade);transform:rotate(5deg);letter-spacing:-.008em}
#pw-site .pw-status{display:flex;align-items:center;justify-content:space-between;padding:0 .8em;font-weight:650;font-size:.91em;position:relative}
#pw-site .pw-status:after{position:absolute;width:29%;border-radius:22px;height:1.4em;background:#120f12;content:"";left:35.5%;top:0}
#pw-site .pw-status svg{width:4.1em;height:1em}
#pw-site .pw-chatname{display:flex;align-items:center;gap:.4em;font-weight:650;margin:1.15em 0 1.9em}
#pw-site .pw-chatname>span,#pw-site .pw-sendbar span{background:var(--p-panel);box-shadow:inset 0 0 0 1px var(--p-line),0 2px 6px #1d0b110c;display:flex;align-items:center;justify-content:center;height:2.5em;min-width:2.5em;border-radius:3em;gap:.47em}
#pw-site .pw-chatname>span:nth-child(2){padding:0 .85em 0 .28em}
#pw-site .pw-chatname>span:last-child{margin-left:auto}
#pw-site .pw-chatname .ic,#pw-site .pw-sendbar .ic{width:1.3em;height:1.3em;color:var(--p-primary)}
#pw-site .pw-ava{width:2em;height:2em;border-radius:50%;overflow:hidden}
#pw-site .pw-msg{max-width:88%;width:fit-content;padding:.51em .76em;border-radius:1.25em 1.25em 1.25em .36em;background:var(--p-surface);margin-top:.47em}
#pw-site .pw-msg.mine{margin-left:auto;border-radius:1.25em 1.25em .36em 1.25em;background:var(--p-outgoing);color:var(--p-onOutgoing)}
#pw-site .pw-photo{position:relative;width:86%;margin:.55em 0 1.3em}
#pw-site .pw-photo>svg{width:100%;aspect-ratio:1.52;border-radius:1.3em 1.3em 1.3em .35em;overflow:hidden}
#pw-site .pw-photo span{position:absolute;bottom:-.7em;right:.65em;background:var(--p-background);padding:.3em .6em;border-radius:25px;box-shadow:0 2px 8px var(--shade);display:flex;gap:.3em;align-items:center;color:var(--red)}
#pw-site .pw-photo span svg{height:1.38em;width:1.38em}
#pw-site .pw-sendbar{display:flex;align-items:center;gap:.5em;margin:1.45em 0 1.1em;color:var(--p-muted)}
#pw-site .pw-sendbar span+span{flex:1;padding-left:1em;justify-content:start}
#pw-site .pw-device:after{content:"";display:block;width:35%;height:3px;border-radius:6px;margin:auto;background:currentColor}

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
  #pw-site .hero-inner,#pw-site .pw-split,#pw-site .details{grid-template-columns:minmax(0,1fr)}
  #pw-site .hero-inner{padding:30px 0 44px;text-align:center}
  #pw-site .pw-copy{padding-bottom:37px}
  #pw-site .pw-hero h1{font-size:clamp(46px,12cqw,68px)}
  #pw-site .pw-hero .pw-lead{margin:16px auto 20px}
  #pw-site .pw-hero .pw-row{justify-content:center}
  #pw-site .pw-wide{width:120%;left:50%;height:clamp(124px,36vw,193px);background:radial-gradient(circle at 83% 46%,var(--flare) 0 35px,var(--glow) 36px 54px,transparent 55px)}
  #pw-site .pw-hero .pw-product{text-align:left}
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
@container(max-width:465px){
  #pw-site .pw-brand svg+svg{display:none}
}
@container(max-width:365px){
  #pw-site .pw-nav{font-size:12px;gap:8px;width:94%}
  #pw-site .terminal label{font-size:12px;margin-left:9px}
  #pw-site .terminal .command button{font-size:12px;padding-inline:6px}
  #pw-site .intro :is(h1,h2){font-size:29px}
  #pw-site .pw-hero .pw-btn .ic{display:none}
}

/* Public reading and setup pages. Private links retain the app theme. */
@font-face{font-family:Newsreader;src:url(/site/newsreader.woff2) format("woff2");font-display:swap}
@font-face{font-family:Newsreader;font-style:italic;src:url(/site/newsreader-italic.woff2) format("woff2");font-display:swap}
#pw-site.public-page[data-theme=cayenne]{
  --p-background:#fffaf0;--p-surface:#f0ede1;--p-line:#d9d9ca;--p-muted:#43564b;--p-primary:#ad341b;
  --ink:#182820;--red:var(--p-primary);--wash:#ffd7ab;--ridge:#cfb77d;--hill:#768658;--bush:#233e30;--front:#31513e
}
#pw-site.public-page[data-theme=ember]{
  --p-background:#10241e;--p-surface:#203a31;--p-line:#395449;--p-muted:#c3d3c8;--p-primary:#ffb895;
  --ink:#fffaf0;--red:var(--p-primary);--wash:#925737;--ridge:#66483c;--hill:#384b35;--bush:#12201c;--front:#1d352a
}
#pw-site.public-page{
  --p-text:var(--ink);font:400 16px/1.5 "Helvetica Neue",Helvetica,Arial,sans-serif;
  letter-spacing:-.015em;-webkit-font-smoothing:antialiased
}
#pw-site.public-page :is(.pw-nav,footer){width:min(88%,1340px);font-size:15px}
#pw-site.public-page .pw-nav{padding:26px 0;gap:clamp(20px,3vw,46px);font-size:16px}
#pw-site.public-page .pw-nav a{display:flex;align-items:center;min-height:44px}
#pw-site.public-page .pw-nav a[aria-current]{text-decoration:underline;text-underline-offset:.36em}
#pw-site.public-page .pw-theme{width:44px;height:44px}
#pw-site.public-page .pw-theme:hover{box-shadow:inset 0 0 0 1px var(--edge)}
#pw-site.public-page main h1{
  font:400 clamp(43px,5.65cqw,84px)/1.04 Newsreader,Georgia,serif;
  letter-spacing:-.033em;margin-left:-.035em
}
#pw-site.public-page h1 span{font-style:italic;color:inherit}
#pw-site.public-page .pw-lead{color:var(--ink)}
#pw-site.public-page article{
  width:min(89%,680px);padding:clamp(26px,4cqw,58px) 0 clamp(48px,7cqw,104px);
  font-size:clamp(16px,1.4cqw,18px);line-height:1.6;overflow-wrap:anywhere
}
#pw-site.public-page article h2{
  font:400 clamp(29px,3.1cqw,38px)/1.1 Newsreader,Georgia,serif;
  margin-top:1.2em;scroll-margin-top:24px
}
#pw-site.public-page article a{text-underline-offset:.16em}
#pw-site.public-page article .pw-btn{background:var(--ink);color:var(--p-background);font-size:16px;padding:15px 24px}
#pw-site.public-page article .pw-btn:hover{opacity:.85}
#pw-site.public-page .terminal{background:#142e25;color:#fffaf0}
#pw-site.public-page .terminal :where(label,.filename){color:#cbdad0}
#pw-site.public-page .terminal label:hover{color:white}
#pw-site.public-page .pw-list a:hover strong{text-decoration:underline;text-underline-offset:.22em}
@container(max-width:720px){
  #pw-site.public-page .pw-nav{width:90%;padding:16px 0;font-size:14px;gap:14px}
  #pw-site.public-page .pw-split{gap:32px;min-height:0}
  #pw-site.public-page .pw-inner{padding-top:26px}
  #pw-site.public-page .intro h1{font-size:clamp(33px,10cqw,48px)}
  #pw-site.public-page .pw-lead{margin:12px 0 18px}
}
@container(max-width:520px){
  #pw-site.public-page .pw-brand svg+svg{display:none}
  #pw-site.public-page .pw-nav{gap:9px;font-size:clamp(13px,3.5cqw,14px)}
}
@container(max-width:365px){
  #pw-site.public-page .pw-nav{width:94%;font-size:12px;gap:6px}
  #pw-site.public-page main h1{font-size:38px}
}
`;
