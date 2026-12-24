/**
 * A deck as one self-contained, offline HTML presentation: every slide is the
 * page's own SVG export, inlined, with keyboard navigation and a slide
 * counter. No network request of any kind.
 *
 * What it does beyond showing slides (the same as the editor's presenter):
 *   - transitions: each slide arrives with its `present.transition` (else the
 *     deck's `meta.presentation.transition`, else a fade); `morph` moves the
 *     shapes it shares with the slide before (`motion/match.ts` pairs them at
 *     export, `motion/runtime.ts` plays them; going back plays it in reverse);
 *   - flow: a slide whose page has a flow plays it in step order, on its own,
 *     or — `present.flow: "click"`, or S — one step per → before the next slide;
 *   - T: the guided tour of the slide (`motion/tour.ts`): the camera zooms
 *     region by region with captions, the rest dimmed, the flow playing;
 *   - P presenter view (this slide, the next, notes, clocks, flow step; it pops
 *     out into a window for a second screen), K auto-play (kiosk: each slide
 *     its `present.advance` seconds, looping; `#kiosk` in the URL starts it),
 *     R rehearse (records each slide's time; opened from the editor it offers
 *     to save them into the editor's document, standalone it saves a timed
 *     copy of the deck), L laser, H highlighter, E erase, B blank, G all slides, ? keys.
 *   - prefers-reduced-motion: no transitions, no comets, no camera moves.
 *
 * The Inter faces are embedded once for the whole page, and each slide's SVG
 * ids are prefixed so markers and filters of one slide never resolve to
 * another's.
 */
import type { DiagramFile, Doc, SlideTransition } from '../engine/types';
import { docToSvg } from '../io/exportSvg.ts';
import { interFontFaces } from '../style/interFont.ts';
import { STORE_MIN_CHARS, contentKey } from '../io/assetStore.ts';
import { docFontFaces } from '../style/docFonts.ts';
import { DOC_FLOW_MODES, FLOW_SPECTRUM, FLOW_STEP_CSS, computeFlowStages, flowStepMarks, resolveEdgeFlow } from '../style/edgeFlow.ts';
import { scopeIds } from './motion/scope.ts';
import { PAIR_JS, slideDesc, type SlideDesc } from './motion/match.ts';
import { buildPlan } from './motion/build.ts';
import { buildTour } from './motion/tour.ts';
import { MOTION_RUNTIME } from './motion/runtime.ts';

export { scopeIds };

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** JSON safe to place inside a <script> element. */
const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const CSS = `
*{box-sizing:border-box}html,body{margin:0;height:100%;background:#0b0f19;color:#e5e7eb;font:13px/1.4 system-ui,sans-serif;overflow:hidden}
.slide{position:fixed;inset:0;display:none;align-items:center;justify-content:center}
.slide.on{display:flex}@media (prefers-reduced-motion:reduce){.slide *{animation:none!important}}.slide svg{width:min(100vw,calc(100vh * 1400 / 840));height:auto;max-height:100vh}
body.console .slide{right:min(420px,36vw)}body.console .slide svg{width:min(calc(100vw - min(420px,36vw)),calc(100vh * 1400 / 840))}
nav{position:fixed;right:16px;bottom:12px;display:flex;gap:6px;align-items:center;opacity:.35;transition:opacity .2s;z-index:20}
nav:hover,nav:focus-within{opacity:1}nav button{background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:6px;padding:4px 9px;cursor:pointer;font:inherit}
nav button[aria-pressed=true]{color:#7fb4ff;border-color:#2f5d93}#count{font-variant-numeric:tabular-nums;padding:0 4px}
#fx{position:fixed;inset:0;z-index:10;pointer-events:none;display:none;background:#0b0f19;overflow:hidden}#fx.on{display:block}
.slide svg.stepping [class*="dg-flow"]{display:none}
.slide svg.tdim [data-node-id],.slide svg.tdim [data-edge-id],.slide svg.tdim [data-edge-label]{transition:opacity .35s ease}
.slide svg.tdim [data-node-id]:not(.ton),.slide svg.tdim [data-edge-id]:not(.ton),.slide svg.tdim [data-edge-label]:not(.ton){opacity:.3}
.slide svg.tdim [data-node-id].tsoft:not(.ton){opacity:.55}
#cap{position:fixed;left:50%;bottom:22px;transform:translate(-50%,10px);opacity:0;transition:opacity .25s,transform .25s;z-index:15;max-width:min(640px,calc(100vw - 32px));
  background:#111827ee;border:1px solid #374151;border-radius:12px;padding:10px 14px;box-shadow:0 10px 30px #0008;pointer-events:none}
#cap.on{opacity:1;transform:translate(-50%,0)}#cap b{display:block;color:#7fb4ff;font-size:13px}#cap span{display:block;color:#d1d5db;font-size:13px;margin-top:2px}
#cap .dots{display:flex;gap:4px;margin-top:6px}#cap .dots i{width:6px;height:6px;border-radius:50%;background:#374151}#cap .dots i.on{background:#7fb4ff}
#ink{position:fixed;inset:0;z-index:16;pointer-events:none}#ink.on{pointer-events:auto}#ink.laser{cursor:none}#ink.pen{cursor:crosshair}
#blank{position:fixed;inset:0;z-index:30;background:#000;display:none}#blank.on{display:block}
.panel{position:fixed;z-index:25;display:none}.panel.on{display:block}
#grid{inset:0;background:#05080dee;overflow:auto;padding:28px}#grid .g{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px;max-width:1500px;margin:0 auto}
#grid button{all:unset;cursor:pointer;display:grid;gap:6px;color:#cbd5e1;font-size:12px}#grid .t{aspect-ratio:5/3;background:#fff;border-radius:6px;overflow:hidden;box-shadow:0 8px 24px #0006}
#grid .t svg{width:100%;height:100%;display:block}#grid button.on .t{box-shadow:0 0 0 2px #7fb4ff}#grid b{color:#7fb4ff;margin-right:4px}
#help{inset:0;background:#04080e99}#help .c{width:min(520px,calc(100vw - 32px));margin:12vh auto 0;background:#0f1621;border:1px solid #253042;border-radius:12px;padding:14px 16px;color:#d9e2ee}
#help dl{margin:6px 0 0;display:grid;gap:4px}#help dl div{display:grid;grid-template-columns:110px 1fr;gap:10px}#help dt{font:600 12px ui-monospace,monospace;color:#7fb4ff}#help dd{margin:0}
#con{top:0;right:0;bottom:0;width:min(420px,36vw);background:#0c121b;border-left:1px solid #253042;padding:12px;overflow:auto;color:#d9e2ee}
#con.on{display:flex;flex-direction:column;gap:10px}#con .h{display:flex;gap:8px;align-items:center}#con .h b{font-size:11px;letter-spacing:.4px;text-transform:uppercase;color:#8d9bb0}
#con .clk{font:600 15px ui-monospace,monospace;font-variant-numeric:tabular-nums}#con .sl{color:#8d9bb0;font-size:12px}#con .sl.over{color:#f59e0b}#con .sp{flex:1}
#con .nx{background:#fff;border-radius:6px;overflow:hidden;aspect-ratio:5/3;width:70%}#con .nx svg{width:100%;height:100%;display:block}
#con .lb{font-size:10px;text-transform:uppercase;letter-spacing:.5px;color:#6b7a90}#con .nt{white-space:pre-wrap;font-size:15px;line-height:1.5;color:#e5e7eb;flex:1}
#con .st{color:#7fb4ff;font-variant-numeric:tabular-nums}#con button{background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:6px;padding:3px 8px;cursor:pointer;font:inherit}
#rec{position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:22;display:none;padding:5px 12px;border-radius:999px;background:#2a0f0fe6;border:1px solid #5b2525;color:#fecaca;font-size:12px;cursor:pointer}
#rec.on{display:block}
body.console nav{right:calc(min(420px,36vw) + 16px)}
#saved{position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:26;display:none;gap:8px;align-items:center;padding:10px 12px;border-radius:12px;background:#111827f2;border:1px solid #374151;box-shadow:0 10px 30px #0008;max-width:calc(100vw - 24px);flex-wrap:wrap}
#saved.on{display:flex}#saved button{background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:8px;padding:6px 10px;cursor:pointer;font:inherit}#saved button.go{background:#2563eb;border-color:#2563eb;color:#fff}
/* builds: what a click has not shown yet, and how it arrives */
.pb-hide{opacity:0!important;pointer-events:none}
@keyframes pb-fade{from{opacity:0}}@keyframes pb-fly{from{opacity:0;translate:0 64px}}@keyframes pb-zoom{from{opacity:0;scale:.5}}
.pb-in{animation:pb-fade .5s ease-out both;transform-box:view-box}.pb-in.pb-fly{animation:pb-fly .62s cubic-bezier(.2,.75,.25,1) both}.pb-in.pb-zoom{animation:pb-zoom .5s cubic-bezier(.2,.8,.3,1.08) both}.pb-in.pb-appear{animation:none}
@media (prefers-reduced-motion:reduce){.pb-in{animation:none!important}}
/* phones and tablets: the slide keeps the room, the controls are thumb-sized, the console shares the screen */
html,body{touch-action:pan-x pan-y;overscroll-behavior:none;-webkit-user-select:none;user-select:none}
#fs{display:inline-flex}
@media (pointer:coarse){nav{opacity:.9;bottom:calc(10px + env(safe-area-inset-bottom,0px));right:50%;transform:translateX(50%);gap:4px;padding:4px;background:#0b0f19cc;border-radius:14px}
  nav button{min-width:44px;min-height:44px;border-radius:10px;font-size:15px}}
@media (max-width:820px),(max-height:480px){#steps,#tourb,#kiosk{display:none}nav{flex-wrap:nowrap;max-width:calc(100vw - 16px)}}
#count,#stepn{white-space:nowrap}#pres .ic{display:none}nav button{display:inline-flex;align-items:center;justify-content:center;line-height:1.2}
#stepn:not(:empty){font-size:11px;color:#7fb4ff;margin-left:2px}
@media (max-width:560px),(max-height:480px){nav{gap:3px;padding:3px}nav button{font-size:14px;padding:4px 6px;min-width:40px}
  #pres .tx{display:none}#pres .ic{display:inline}#count{font-size:13px}#stepn{font-size:10px;padding:1px 5px;border-radius:8px;background:#1d2a3b}}
@media (orientation:portrait) and (max-width:820px){body.console .slide{right:0;bottom:calc(min(52vh,480px) + 60px);align-items:flex-end}
  body.console .slide svg{width:100vw;max-height:calc(100vh - min(52vh,480px) - 60px)}
  #con{top:auto;left:0;width:auto;height:min(52vh,480px);border-left:0;border-top:1px solid #253042}
  body.console nav{right:50%;bottom:calc(min(52vh,480px) + 8px)}#con .nx{width:42%}}
@media (orientation:landscape) and (max-height:560px){#con{width:min(300px,42vw)}body.console .slide{right:min(300px,42vw)}
  body.console .slide svg{width:min(calc(100vw - min(300px,42vw)),calc(100vh * 1400 / 840))}body.console nav{right:calc(min(300px,42vw) + 8px)}
  #con .nt{font-size:13px}#cap{bottom:8px;padding:6px 10px}}
#grid .g{grid-template-columns:repeat(auto-fill,minmax(min(220px,42vw),1fr))}
`;

/** The deck's runtime: navigation, charts' story steps, flow steps, transitions, tour, presenter modes. */
const JS = String.raw`
(function(){
var $=function(id){return document.getElementById(id);};
var D=JSON.parse($('plota-deck').textContent),s=[].slice.call(document.querySelectorAll('.slide')),i=0,c=$('count');
var reduce=matchMedia('(prefers-reduced-motion: reduce)').matches,NS='http://www.w3.org/2000/svg';
var store={get:function(k){try{return localStorage.getItem(k);}catch(e){return null;}},set:function(k,v){try{localStorage.setItem(k,v);}catch(e){}}};
var steps=store.get('plota-deck-steps')==='1',at=null,bAt=null,kiosk=false,ktimer=0,run=null,rec=null,t0=Date.now(),tSlide=Date.now();
function S(k){return D.slides[k]||{};}
function svgOf(k){return s[k]&&s[k].querySelector('svg');}
function q(id){return '[data-node-id="'+CSS.escape(id)+'"],[data-edge-id="'+CSS.escape(id)+'"],[data-edge-label="'+CSS.escape(id)+'"]';}

// ── builds: the slide's content arrives one group per click (bullets, cards, rows), then its chart, then its flow
function B(k){return S(k).build;}
function paintBuild(k,anim){var sv=svgOf(k),b=B(k);if(!sv||!b)return;
  [].forEach.call(sv.querySelectorAll('.pb-hide,.pb-in'),function(e){e.classList.remove('pb-hide','pb-in','pb-fade','pb-fly','pb-zoom','pb-appear');e.style.transformOrigin='';});
  if(bAt===null)return;
  b.groups.forEach(function(g,j){var ids=g.n.concat(g.e);if(j>bAt)ids.forEach(function(id){[].forEach.call(sv.querySelectorAll(q(id)),function(e){e.classList.add('pb-hide');});});
    else if(j===bAt&&anim&&!reduce){var o=g.o?g.o[0]+'px '+g.o[1]+'px':'';ids.forEach(function(id){[].forEach.call(sv.querySelectorAll(q(id)),function(e){
      // a chart replays its entry as it arrives
      if(e.getAttribute('data-kind')==='chart'&&!e.querySelector('[data-story]')){var f=e.cloneNode(true);e.parentNode.replaceChild(f,e);e=f;}
      e.style.transformOrigin=o;e.classList.add('pb-in','pb-'+b.effect);});});}});}
function setBuild(v,anim){bAt=v;paintBuild(i,anim);status();}

// ── charts: a story chart tells its steps before the slide moves on
function story(){return [].slice.call(s[i].querySelectorAll('[data-story]'));}
function show(g,k){[].slice.call(g.children).forEach(function(f,j){f.style.display=j===k?'':'none';});g.setAttribute('data-at',k);}
function step(){var gs=story();for(var j=0;j<gs.length;j++){var g=gs[j],n=+g.getAttribute('data-story'),a=+(g.getAttribute('data-at')||0);if(a<n-1){show(g,a+1);return true;}}return false;}

// ── flow by hand: steps told stay lit, the step reached plays once in the connector's own style
function byHand(k){var f=S(k).flow;return !kiosk&&S(k).last>=0&&(f==='click'||(f!=='auto'&&steps));}
function hue(sv,p,st){return D.palette==='edge'?getComputedStyle(p).stroke:D.spectrum[st%D.spectrum.length];}
function mk(g,tag,a){var e=document.createElementNS(NS,tag);for(var k in a)e.setAttribute(k,a[k]);e.classList.add('pstep');g.appendChild(e);return e;}
function paintEdge(sv,id,st,now,style){var g=sv.querySelector('[data-edge-id="'+CSS.escape(id)+'"]');if(!g)return;var p=g.querySelector('path');if(!p)return;
  var d=p.getAttribute('d'),cs=getComputedStyle(p),w=parseFloat(cs.strokeWidth)||1.5,h=hue(sv,p,st),own=cs.stroke;
  var marks=D.marks[(style||S(i).fstyle||'comet')+(now&&!reduce?'1':'0')]||D.marks.comet0;
  marks.m.forEach(function(m){var a={d:d,fill:'none',stroke:m.ink==='hue'?h:m.ink==='white'?'#fff':m.ink==='gap'?'var(--dg-flow-gap,#fff)':own,'stroke-width':Math.max(m.min||0,w*(m.mul||1)+m.add),'stroke-linecap':'round',class:m.cls};if(m.len)a.pathLength=100;mk(g,'path',a);});
  if(marks.r)try{var L=p.getTotalLength(),qq=p.getPointAtLength(L);mk(g,'circle',{cx:qq.x,cy:qq.y,r:2,stroke:h,class:'dg-step-ripple'});}catch(e){}}
function clearSteps(sv){[].forEach.call(sv.querySelectorAll('.pstep'),function(n){n.remove();});}
function paint(k){var sv=svgOf(k);if(!sv)return;clearSteps(sv);sv.classList.toggle('stepping',at!==null);if(at===null)return;
  var st=S(k).stages||{},sy=S(k).styles||{};Object.keys(st).forEach(function(id){if(st[id]<=at)paintEdge(sv,id,st[id],st[id]===at,sy[id]);});}
function setAt(v){at=v;paint(i);status();}

// ── transitions (motion runtime: fade, push, morph). A morph pairs the two slides shown, adjacent or not.
var pairCache={};
function pairsFor(a,b){if(!D.desc||!window.plotaPair)return null;var k=a+'>'+b;if(!pairCache[k])pairCache[k]=plotaPair(D.desc[a],D.desc[b]);return pairCache[k];}
function box(sv){var r=sv.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};}
function go(n,how){n=Math.max(0,Math.min(s.length-1,n));if(n===i&&how!=='init')return;
  if(run){run.finish();run=null;}endTour(true);
  var from=i,back=n<from,fromSvg=svgOf(from),fb=fromSvg?box(fromSvg):null;
  story().forEach(function(g){show(g,+g.getAttribute('data-story')-1);});
  if(rec&&how!=='init'){rec.t[from]=(rec.t[from]||0)+(Date.now()-rec.since)/1000;rec.since=Date.now();}
  i=n;s.forEach(function(e,k){e.classList.toggle('on',k===i);});tSlide=Date.now();
  if(!reduce)story().forEach(function(g){show(g,0);});
  var told=back&&how==='step';
  bAt=B(i)&&!kiosk?(told?B(i).groups.length-1:-1):null;paintBuild(i,false);
  at=byHand(i)?(told?S(i).last:-1):null;paint(i);
  c.textContent=(i+1)+'/'+s.length;history.replaceState(null,'','#'+(i+1)+(kiosk?'-kiosk':''));
  clearInk();status();schedule();
  // going back plays the transition the slide being left came in with
  var type=how==='init'?'none':back?(S(from).transition||'fade'):(S(n).transition||'fade');
  var toSvg=svgOf(i);if(!fromSvg||!toSvg||type==='none'||reduce)return;
  // a morph pairs the slide being left with the one arriving, whichever they are (the grid, Home, End jump too)
  var pairs=type==='morph'?pairsFor(from,n):null;
  if(type==='morph'&&!pairs)type='fade';
  var fx=$('fx');fx.classList.add('on');
  run=PlotaMotion.run(fx,fromSvg,toSvg,{type:type,pairs:pairs,back:type==='morph'?false:back,fromBox:fb,toBox:box(toSvg)});
  var me=run;run.done.then(function(){if(run===me)run=null;if(!run)fx.classList.remove('on');});}
function forward(){if(run){run.finish();return;}if(tour.on){tourStep(1);return;}
  var b=B(i);if(b&&bAt!==null&&bAt<b.groups.length-1){setBuild(bAt+1,true);return;}
  if(step())return;
  if(at!==null&&at<S(i).last){setAt(at+1);return;}
  if(S(i).tour&&S(i).tourAuto&&!tour.done){startTour(true);return;}
  if(i===s.length-1&&kiosk){go(0);return;}go(i+1,'step');}
function backward(){if(run){run.finish();return;}if(tour.on){tourStep(-1);return;}if(at!==null&&at>-1){setAt(at-1);return;}
  if(bAt!==null&&bAt>-1){setBuild(bAt-1,false);return;}go(i-1,'step');}

// ── kiosk: each slide its time, then the next, round and round
function schedule(){clearTimeout(ktimer);if(!kiosk)return;var sec=S(i).advance||D.advance||8;ktimer=setTimeout(function(){if(i===s.length-1)go(0);else go(i+1);},sec*1000);}
function setKiosk(v){kiosk=v;$('kiosk').setAttribute('aria-pressed',String(v));at=byHand(i)?-1:null;paint(i);bAt=null;paintBuild(i,false);schedule();history.replaceState(null,'','#'+(i+1)+(kiosk?'-kiosk':''));}

// ── guided tour of a slide: the camera flies on the viewBox (a composited move while it flies), the rest dimmed, captions
var tour={on:false,k:-1,auto:true,timer:0,beats:[],vb:null,raf:0,done:false};
function vbOf(sv){var b=sv.viewBox.baseVal;return {x:b.x,y:b.y,w:b.width,h:b.height};}
function setVb(sv,v){sv.setAttribute('viewBox',v.x+' '+v.y+' '+v.w+' '+v.h);}
function flyVb(sv,to,ms){cancelAnimationFrame(tour.raf);var a=vbOf(sv),t=performance.now();sv.style.transform='';sv.style.willChange='';if(reduce||!ms){setVb(sv,to);return;}
  // fly as a transform of the picture already drawn (no repaint per frame), then draw it sharp at the end
  var r=sv.getBoundingClientRect(),sx=r.width/a.w,sy=r.height/a.h;sv.style.transformOrigin='0 0';sv.style.willChange='transform';
  (function f(now){var k=Math.min(1,(now-t)/ms),e=1-Math.pow(1-k,3),v={x:a.x+(to.x-a.x)*e,y:a.y+(to.y-a.y)*e,w:a.w+(to.w-a.w)*e,h:a.h+(to.h-a.h)*e};
    if(k<1){var z=a.w/v.w;sv.style.transform='translate('+((a.x-v.x)*sx*z)+'px,'+((a.y-v.y)*sy*z)+'px) scale('+z+')';tour.raf=requestAnimationFrame(f);}
    else{sv.style.transform='';sv.style.willChange='';setVb(sv,to);}})(t);}
function unionBox(sv,ids,eids){var x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;function add(el){if(!el)return;var b=el.getBBox();x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.width);y1=Math.max(y1,b.y+b.height);}
  ids.forEach(function(id){add(sv.querySelector('[data-node-id="'+CSS.escape(id)+'"]'));});(eids||[]).forEach(function(id){add(sv.querySelector('[data-edge-id="'+CSS.escape(id)+'"]'));});
  return x0>x1?null:{x:x0,y:y0,w:x1-x0,h:y1-y0};}
function capt(st){var c=$('cap');if(!st){c.classList.remove('on');return;}c.innerHTML='';var b=document.createElement('b');b.textContent=st.title||'';c.appendChild(b);
  if(st.caption){var p=document.createElement('span');p.textContent=st.caption;c.appendChild(p);}
  var d=document.createElement('div');d.className='dots';S(i).tour.forEach(function(_,j){var x=document.createElement('i');if(j===tour.k)x.className='on';d.appendChild(x);});c.appendChild(d);c.classList.add('on');}
function showStop(){var sv=svgOf(i),st=S(i).tour[tour.k];if(!sv||!st)return;tour.beats.forEach(clearTimeout);tour.beats=[];clearTimeout(tour.timer);
  [].forEach.call(sv.querySelectorAll('.ton,.tsoft'),function(e){e.classList.remove('ton','tsoft');});clearSteps(sv);
  capt(st);status();
  if(!st.nodes.length){sv.classList.remove('tdim');flyVb(sv,tour.vb,620);}
  else{sv.classList.add('tdim');st.nodes.concat(st.keep||[]).forEach(function(id){var e=sv.querySelector('[data-node-id="'+CSS.escape(id)+'"]');if(e)e.classList.add('ton');});
    st.edges.forEach(function(id){[].forEach.call(sv.querySelectorAll('[data-edge-id="'+CSS.escape(id)+'"],[data-edge-label="'+CSS.escape(id)+'"]'),function(e){e.classList.add('ton');});});
    var b=unionBox(sv,st.nodes,st.edges);if(b){var pad=Math.max(36,Math.max(b.w,b.h)*.12),v=tour.vb,ar=v.w/v.h,w=b.w+pad*2,h=b.h+pad*2+60;
      w=Math.max(w,v.w*.5);if(w/h>ar)h=w/ar;else w=h*ar;w=Math.min(w,v.w);h=Math.min(h,v.h);var x=b.x+b.w/2-w/2,y=b.y+b.h/2-h/2+24;
      x=Math.max(v.x,Math.min(v.x+v.w-w,x));y=Math.max(v.y,Math.min(v.y+v.h-h,y));flyVb(sv,{x:x,y:y,w:w,h:h},680);}}
  if(st.edges.length){var by={},ks=[];st.edges.forEach(function(id,j){var k=st.stages[j]||0;if(!by[k]){by[k]=[];ks.push(k);}by[k].push(id);});
    var sy=S(i).styles||{};ks.sort(function(a,b){return a-b;}).forEach(function(k,j){tour.beats.push(setTimeout(function(){by[k].forEach(function(id){paintEdge(sv,id,k,true,sy[id]);});},700+j*760));});}
  if(tour.auto)tour.timer=setTimeout(function(){tourStep(1);},st.ms||3200);}
function tourStep(d){var n=tour.k+d,t=S(i).tour||[];if(n>=t.length){var next=tour.fromForward;endTour();if(next)go(i+1,'step');return;}if(n<0)n=0;tour.k=n;showStop();}
function startTour(fromForward){var t=S(i).tour;if(!t||!t.length)return;var sv=svgOf(i);if(!sv)return;if(tour.on)endTour();
  bAt=B(i)?B(i).groups.length-1:null;paintBuild(i,false);
  tour={on:true,k:-1,auto:true,timer:0,beats:[],vb:vbOf(sv),raf:0,done:false,fromForward:!!fromForward};at=null;paint(i);sv.classList.add('stepping');tourStep(1);}
function endTour(silent){if(!tour.on)return;var sv=svgOf(i);tour.beats.forEach(clearTimeout);clearTimeout(tour.timer);cancelAnimationFrame(tour.raf);
  if(sv){sv.style.transform='';sv.style.willChange='';setVb(sv,tour.vb);sv.classList.remove('tdim');[].forEach.call(sv.querySelectorAll('.ton,.tsoft'),function(e){e.classList.remove('ton','tsoft');});clearSteps(sv);}
  tour.on=false;tour.done=true;capt(null);if(!silent){at=byHand(i)?-1:null;paint(i);}status();}

// ── ink: laser and highlighter
var ink=$('ink'),ig=ink.getContext('2d'),mode='off',strokes=[],trail=[],drawing=null,inkDirty=true;
function sizeInk(){var r=devicePixelRatio||1;ink.width=innerWidth*r;ink.height=innerHeight*r;ig.setTransform(r,0,0,r,0,0);inkDirty=true;}sizeInk();addEventListener('resize',sizeInk);
function setInk(m){mode=mode===m?'off':m;ink.className=mode==='off'?'':'on '+mode;inkDirty=true;}
function clearInk(){strokes=[];trail=[];inkDirty=true;}
// the ink canvas repaints only while there is something on it (an idle deck costs no frames)
(function paintInk(){var now=performance.now();trail=trail.filter(function(p){return now-p[2]<260;});
  if(inkDirty||trail.length||drawing){inkDirty=trail.length>0||!!drawing;ig.clearRect(0,0,ink.width,ink.height);ig.lineCap='round';ig.lineJoin='round';
  strokes.forEach(function(st){if(st.length<2)return;ig.strokeStyle='rgba(250,204,21,.42)';ig.lineWidth=16;ig.beginPath();ig.moveTo(st[0][0],st[0][1]);st.slice(1).forEach(function(p){ig.lineTo(p[0],p[1]);});ig.stroke();});
  if(mode==='laser'&&trail.length){for(var k=1;k<trail.length;k++){var a=1-(now-trail[k][2])/260;ig.strokeStyle='rgba(239,68,68,'+(.55*a)+')';ig.lineWidth=2+6*a;ig.beginPath();ig.moveTo(trail[k-1][0],trail[k-1][1]);ig.lineTo(trail[k][0],trail[k][1]);ig.stroke();}
    var p=trail[trail.length-1],gr=ig.createRadialGradient(p[0],p[1],0,p[0],p[1],16);gr.addColorStop(0,'rgba(255,90,90,.95)');gr.addColorStop(.35,'rgba(239,68,68,.55)');gr.addColorStop(1,'rgba(239,68,68,0)');ig.fillStyle=gr;ig.beginPath();ig.arc(p[0],p[1],16,0,7);ig.fill();}}
  requestAnimationFrame(paintInk);})();
ink.addEventListener('pointermove',function(e){if(mode==='laser')trail.push([e.clientX,e.clientY,performance.now()]);if(drawing)drawing.push([e.clientX,e.clientY]);});
ink.addEventListener('pointerdown',function(e){if(mode!=='pen')return;drawing=[[e.clientX,e.clientY]];strokes.push(drawing);ink.setPointerCapture(e.pointerId);});
ink.addEventListener('pointerup',function(){drawing=null;inkDirty=true;});

// ── presenter view, grid, help, rehearse
var con=$('con'),pop=null;
function fmt(t){t=Math.max(0,Math.floor(t));var m=Math.floor(t/60),x=t%60;return m+':'+(x<10?'0':'')+x;}
function thumb(k){var sv=svgOf(k);if(!sv)return null;var c2=sv.cloneNode(true);c2.removeAttribute('style');[].forEach.call(c2.querySelectorAll('.pstep'),function(n){n.remove();});[].forEach.call(c2.querySelectorAll('.pb-hide,.pb-in'),function(n){n.classList.remove('pb-hide','pb-in');});return c2;}
function status(){var st=S(i),b=B(i);$('stepn').textContent=b&&bAt!==null&&bAt<b.groups.length-1?'build '+(bAt+1)+'/'+b.groups.length:at!==null&&st.last>=0?'step '+Math.max(0,at+1)+'/'+(st.last+1):tour.on?'tour '+(tour.k+1)+'/'+st.tour.length:'';
  if(!con.classList.contains('on'))return;var q2=function(sel){return con.querySelector(sel);};
  q2('.nm').textContent=(i+1)+' / '+s.length+' · '+(st.name||'');q2('.st').textContent=b&&bAt!==null&&bAt<b.groups.length-1?'Build '+(bAt+1)+' of '+b.groups.length:at!==null&&st.last>=0?'Flow step '+Math.max(0,at+1)+' of '+(st.last+1):'';
  q2('.nt').textContent=st.notes||'No notes for this slide.';var nx=q2('.nx');nx.innerHTML='';var t=thumb(i+1);if(t)nx.appendChild(t);else nx.textContent='End of the show';
  q2('.nn').textContent=S(i+1).name||'';}
function tick(){if(con.classList.contains('on')){con.querySelector('.clk').textContent=fmt((Date.now()-t0)/1000);var sl=(Date.now()-tSlide)/1000,pl=S(i).advance;var e=con.querySelector('.sl');e.textContent=fmt(sl)+(pl?' / '+fmt(pl):'');e.classList.toggle('over',!!pl&&sl>pl);}
  if(rec)$('rec').textContent='● Rehearsing · this slide '+fmt((Date.now()-rec.since)/1000+(rec.t[i]||0))+' · total '+fmt((Date.now()-rec.start)/1000)+' · R to save';}
setInterval(tick,500);
function setConsole(v){con.classList.toggle('on',v);document.body.classList.toggle('console',v&&!pop);status();tick();}
$('pop').onclick=function(){if(pop){pop.close();return;}var w=open('','plota-deck-presenter','width=1000,height=640');if(!w)return;pop=w;
  w.document.title='Presenter view';w.document.head.innerHTML='<meta name="viewport" content="width=device-width, initial-scale=1"><style>'+document.querySelector('style:last-of-type').textContent+'body{margin:0;background:#0c121b}#con{position:static!important;width:auto!important;height:100vh}</style>';
  w.document.body.appendChild(w.document.adoptNode(con));con.classList.add('on');document.body.classList.remove('console');w.addEventListener('keydown',onKey,true);
  var iv=setInterval(function(){if(w.closed){clearInterval(iv);pop=null;document.body.appendChild(document.adoptNode(con));setConsole(false);}},600);status();};
$('cx').onclick=function(){if(pop)pop.close();setConsole(false);};
function grid(){var g=$('grid');if(g.classList.toggle('on')){var box2=g.querySelector('.g');box2.innerHTML='';s.forEach(function(_,k){var b=document.createElement('button');if(k===i)b.className='on';
  var t=document.createElement('div');t.className='t';var th=thumb(k);if(th)t.appendChild(th);var l=document.createElement('span');l.innerHTML='<b>'+(k+1)+'</b>';l.appendChild(document.createTextNode(S(k).name||''));
  b.appendChild(t);b.appendChild(l);b.onclick=function(){g.classList.remove('on');go(k);};box2.appendChild(b);});}}
// the deck opened from the editor saves its timings back into the editor's document; a standalone file saves a timed copy
function linked(){try{return !!(D.link&&window.opener&&!window.opener.closed);}catch(e){return false;}}
function download(){var root=document.documentElement.cloneNode(true);[].forEach.call(root.querySelectorAll('.pstep'),function(n){n.remove();});
  var fx2=root.querySelector('#fx');if(fx2)fx2.innerHTML='';[].forEach.call(root.querySelectorAll('.on,.stepping,.tdim,.ton,.console,.pb-hide,.pb-in'),function(n){n.classList.remove('on','stepping','tdim','ton','console','pb-hide','pb-in');});
  if(!root.querySelector('#con'))root.querySelector('body').appendChild(con.cloneNode(true));
  var D2=JSON.parse(JSON.stringify(D));delete D2.link;
  var html='<!doctype html>\n'+root.outerHTML.replace(/(<script type="application\/json" id="plota-deck">)[\s\S]*?(<\/script>)/,function(_,a,b){return a+JSON.stringify(D2).replace(/</g,'\\u003c')+b;});
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([html],{type:'text/html'}));a.download=(document.title||'deck').replace(/[^\w.-]+/g,'-')+'-timed.html';document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},800);}
function offerSave(t){var p=$('saved'),n=Object.keys(t).length;p.innerHTML='';var m=document.createElement('span');m.textContent='Rehearsed '+n+' slide'+(n===1?'':'s')+'.';p.appendChild(m);
  function btn(label,cls,f){var b=document.createElement('button');b.type='button';b.textContent=label;if(cls)b.className=cls;b.onclick=function(){f();p.classList.remove('on');};p.appendChild(b);}
  btn('Save timings to the editor','go',function(){var times={};Object.keys(t).forEach(function(k){if(S(k).id)times[S(k).id]=t[k];});
    try{window.opener.postMessage({type:'plota-deck-timings',link:D.link,times:times},location.origin==='null'?'*':location.origin);}catch(e){}});
  btn('Download a timed copy','',download);btn('Dismiss','',function(){});p.classList.add('on');}
function rehearse(){if(!rec){rec={start:Date.now(),since:Date.now(),t:{}};$('rec').classList.add('on');tick();return;}
  rec.t[i]=(rec.t[i]||0)+(Date.now()-rec.since)/1000;var t=rec.t,secs={};rec=null;$('rec').classList.remove('on');
  Object.keys(t).forEach(function(k){if(t[k]>=1){D.slides[k].advance=Math.round(t[k]);secs[k]=Math.round(t[k]);}});
  if(linked())offerSave(secs);else download();}
function fullscreen(){try{if(document.fullscreenElement)document.exitFullscreen();else (document.documentElement.requestFullscreen||document.documentElement.webkitRequestFullscreen).call(document.documentElement);}catch(e){}}
document.addEventListener('fullscreenchange',function(){$('fs').setAttribute('aria-pressed',String(!!document.fullscreenElement));});

// ── keys, clicks and touch
function onKey(e){if(e.metaKey||e.ctrlKey||e.altKey)return;var k=e.key;
  if($('help').classList.contains('on')&&(k==='Escape'||k==='?')){$('help').classList.remove('on');e.preventDefault();return;}
  if($('grid').classList.contains('on')&&k==='Escape'){$('grid').classList.remove('on');e.preventDefault();return;}
  if(k==='ArrowRight'||k==='PageDown'||k===' '||k==='ArrowDown'||k==='Enter'){if(tour.on&&k===' '){tour.auto=!tour.auto;clearTimeout(tour.timer);if(tour.auto)tour.timer=setTimeout(function(){tourStep(1);},1200);}else{$('blank').classList.remove('on');forward();}}
  else if(k==='ArrowLeft'||k==='PageUp'||k==='ArrowUp'||k==='Backspace'){$('blank').classList.remove('on');backward();}
  else if(k==='Home')go(0);else if(k==='End')go(s.length-1);
  else if(k==='f'||k==='F')fullscreen();
  else if(k==='s'||k==='S'){steps=!steps;store.set('plota-deck-steps',steps?'1':'0');$('steps').setAttribute('aria-pressed',String(steps));at=byHand(i)?-1:null;paint(i);status();}
  else if(k==='t'||k==='T'){if(tour.on)endTour();else startTour(false);}
  else if(k==='p'||k==='P')setConsole(!con.classList.contains('on'));
  else if(k==='k'||k==='K')setKiosk(!kiosk);
  else if(k==='r'||k==='R')rehearse();
  else if(k==='l'||k==='L')setInk('laser');else if(k==='h'||k==='H')setInk('pen');else if(k==='e'||k==='E')clearInk();
  else if(k==='b'||k==='B'||k==='.')$('blank').classList.toggle('on');
  else if(k==='g'||k==='G')grid();
  else if(k==='?'||k==='/')$('help').classList.toggle('on');
  else if(k==='Escape'){if(tour.on)endTour();else if(mode!=='off')setInk(mode);else return;}
  else return;e.preventDefault();}
addEventListener('keydown',onKey);
$('prev').onclick=function(){backward();};$('next').onclick=function(){forward();};
$('steps').onclick=function(){onKey({key:'s',preventDefault:function(){}});};$('steps').setAttribute('aria-pressed',String(steps));
$('kiosk').onclick=function(){setKiosk(!kiosk);};$('tourb').onclick=function(){if(tour.on)endTour();else startTour(false);};$('fs').onclick=fullscreen;
$('pres').onclick=function(){setConsole(!con.classList.contains('on'));};$('rec').onclick=rehearse;$('blank').onclick=function(){$('blank').classList.remove('on');};
$('help').onclick=function(e){if(e.target===$('help'))$('help').classList.remove('on');};
// tap zones (left third back, the rest forward) and swipes (left: forward, right: back); no pinch zoom of the page
var tx=null,swiped=0;
addEventListener('touchstart',function(e){if(e.touches.length>1){e.preventDefault();tx=null;return;}var t=e.touches[0];tx={x:t.clientX,y:t.clientY,t:Date.now()};},{passive:false});
addEventListener('touchmove',function(e){if(e.touches.length>1)e.preventDefault();},{passive:false});
addEventListener('touchend',function(e){if(!tx)return;var t=e.changedTouches[0],dx=t.clientX-tx.x,dy=t.clientY-tx.y;var ok=Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.4&&Date.now()-tx.t<800;tx=null;
  if(!ok||e.target.closest('nav,.panel,#ink.on,#blank,#saved'))return;swiped=Date.now();if(dx<0)forward();else backward();});
document.addEventListener('gesturestart',function(e){e.preventDefault();});
addEventListener('click',function(e){if(Date.now()-swiped<500)return;if(e.target.closest('nav,.panel,#ink.on,#blank,#saved,#rec'))return;if(e.clientX<innerWidth/3)backward();else forward();});
var h=location.hash.slice(1);if(/kiosk/.test(h))kiosk=true;$('kiosk').setAttribute('aria-pressed',String(kiosk));
go((parseInt(h,10)||1)-1,'init');
})();
`;

/**
 * A picture shown on many slides is written once: each slide's `<image>` names
 * it (`data-a`), and a script fills the `href`s from one store when the page
 * opens — a 120-slide deck repeating its pictures stays the size of its media.
 */
const ASSET_JS = `(function(){var a=JSON.parse(document.getElementById('plota-assets').textContent);[].forEach.call(document.querySelectorAll('image[data-a]'),function(e){var v=a[e.getAttribute('data-a')];if(v)e.setAttribute('href',v);});})();`;

/** What the deck's runtime knows of each slide. */
interface SlideData {
  name: string;
  /** the page's id (a deck opened from the editor saves rehearsed timings back by it) */
  id?: string;
  notes?: string;
  transition?: SlideTransition;
  advance?: number;
  flow?: 'click' | 'auto';
  /** connector id → flow step, and the last step (-1: no flow) */
  stages?: Record<string, number>;
  last: number;
  /** the flow style of the page's connectors when stepped by hand (default comet), and those of its own */
  fstyle?: string;
  styles?: Record<string, string>;
  /** click builds: each group's shapes (`n`), connectors (`e`) and centre (`o`, a zoom's origin) */
  build?: { effect: string; groups: { n: string[]; e: string[]; o: [number, number] }[] };
  tour?: { title: string; caption: string; nodes: string[]; keep?: string[]; edges: string[]; stages: number[]; ms: number; kind: string }[];
  tourAuto?: boolean;
}

function deckTransition(file: DiagramFile): SlideTransition | undefined {
  const t = (file.meta as { presentation?: { transition?: unknown } } | undefined)?.presentation?.transition;
  return t === 'none' || t === 'fade' || t === 'push' || t === 'morph' ? t : undefined;
}

function slideData(doc: Doc, name: string, deckT: SlideTransition | undefined): SlideData {
  const live = Object.values(doc.edges ?? {}).filter((e) => !e.hidden && (e.from.node || e.to.node));
  const out: SlideData = { name, last: -1 };
  if (doc.speakerNotes?.trim()) out.notes = doc.speakerNotes.trim();
  const transition = doc.present?.transition ?? deckT;
  if (transition) out.transition = transition;
  if (doc.present?.advance) out.advance = doc.present.advance;
  if (doc.present?.flow) out.flow = doc.present.flow;
  if (live.length) {
    const plan = computeFlowStages(doc);
    out.stages = Object.fromEntries(live.map((e) => [e.id, plan.stages.get(e.id) ?? 0]));
    out.last = plan.maxStage;
    // stepped by hand, each connector keeps its own style (a dash marches, a pulse glows)
    const base = doc.flow && doc.flow !== 'comet' ? doc.flow : undefined;
    if (base) out.fstyle = base;
    const own: Record<string, string> = {};
    for (const e of live) {
      const f = resolveEdgeFlow(e, doc.theme, { flow: doc.flow ?? 'comet' });
      if (f !== (base ?? 'comet') && f !== 'off') own[e.id] = f;
    }
    if (Object.keys(own).length) out.styles = own;
  }
  const plan = buildPlan(doc);
  if (plan) {
    out.build = {
      effect: plan.effect,
      groups: plan.groups.map((g) => {
        const ns = g.nodes.map((id) => doc.nodes[id]).filter(Boolean);
        const x0 = Math.min(...ns.map((n) => n.x)), y0 = Math.min(...ns.map((n) => n.y));
        const x1 = Math.max(...ns.map((n) => n.x + n.w)), y1 = Math.max(...ns.map((n) => n.y + n.h));
        return { n: g.nodes, e: g.edges, o: ns.length ? [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)] as [number, number] : [0, 0] as [number, number] };
      }),
    };
  }
  // a guided tour wherever there is something to walk through
  {
    try {
      const t = buildTour(doc, { name });
      if (t.length > 2) out.tour = t;
    } catch { /* no tour for a page it cannot read */ }
    if (doc.present?.tour?.autoplay) out.tourAuto = true;
  }
  return out;
}

/** The step marks of every flow style (`flowStepMarks`), by `style + now`. */
function stepMarks(): Record<string, { m: unknown[]; r: boolean }> {
  const out: Record<string, { m: unknown[]; r: boolean }> = {};
  for (const st of DOC_FLOW_MODES) for (const now of [false, true]) {
    const { marks, ripple } = flowStepMarks(st, now);
    out[`${st}${now ? 1 : 0}`] = { m: marks, r: ripple };
  }
  return out;
}

export interface DeckHtmlOptions {
  title?: string;
  /**
   * The deck is opened from the editor: rehearsed timings are offered back to
   * the editor's document (a `plota-deck-timings` message to the opener with
   * this `link`, timings by page id) instead of a downloaded copy.
   */
  link?: string;
}

export function deckToHtml(file: DiagramFile, o: DeckHtmlOptions = {}): string {
  const title = (o.title ?? file.title ?? 'Presentation').trim() || 'Presentation';
  const store: Record<string, string> = {};
  const keys = new Map<string, string>();
  const share = (svg: string): string => svg.replace(/<image\b([^>]*?)\s(xlink:href|href)="(data:[^"]+)"/g, (m, pre: string, attr: string, uri: string) => {
    if (uri.length < STORE_MIN_CHARS) return m;
    let k = keys.get(uri);
    if (!k) { k = contentKey(uri); keys.set(uri, k); store[k] = uri; }
    return `<image${pre} ${attr}="" data-a="${k}"`;
  });
  const deckT = deckTransition(file);
  const data = file.pages.map((p) => slideData(p.doc, p.name, deckT));
  if (o.link) file.pages.forEach((p, i) => { data[i].id = p.id; });
  // a morph anywhere: every slide's description, so the deck pairs any two slides it moves between
  const desc: SlideDesc[] | undefined = data.some((d) => d.transition === 'morph') ? file.pages.map((p) => slideDesc(p.doc)) : undefined;
  const slides = file.pages.map((p, i) => {
    // charts enter when their slide appears (showing a slide restarts its CSS animations);
    // a flow plays on its own unless the slide tells it on click
    const auto = !!p.doc.flow && data[i].flow !== 'click';
    const svg = docToSvg(p.doc, { embedFonts: false, watermark: false, animateFlow: auto, animateCharts: true })
      .replace(/^[\s\S]*?(?=<svg[\s>])/, '')
      .replace(/<metadata[\s\S]*?<\/metadata>/, '');
    // chart class and keyframe names are per node; node ids repeat across slides
    return `<section class="slide" aria-label="${esc(p.name)}">${share(scopeIds(svg, `s${i + 1}-`).replace(/(?<![\w-])ch-/g, `s${i + 1}ch-`))}</section>`;
  });
  // the pages' own fonts (an imported template's embedded faces), once for the whole deck
  const lists = new Set(file.pages.map((p) => p.doc.meta?.fonts).filter(Boolean));
  const faces = [...new Set([...lists].map((fonts) => docFontFaces({ meta: { fonts } })).filter(Boolean))].join('');
  const assets = keys.size
    ? `<script type="application/json" id="plota-assets">${JSON.stringify(store).replace(/</g, '\\u003c')}</script>\n<script>${ASSET_JS}</script>\n`
    : '';
  const palette = file.pages.find((p) => p.doc.flowPalette)?.doc.flowPalette ?? 'spectrum';
  const deck = { slides: data, spectrum: [...FLOW_SPECTRUM], palette, marks: stepMarks(), ...(desc ? { desc } : {}), ...(o.link ? { link: o.link } : {}) };
  const keysHelp: [string, string][] = [
    ['→ Space', 'Forward: the next chart or flow step, then the next slide'], ['←', 'Back'], ['G', 'All slides'],
    ['S', 'Flow on click'], ['T', 'Guided tour of this slide'], ['P', 'Presenter view'], ['K', 'Auto-play, looping'],
    ['R', 'Rehearse (saves the timings: to the editor when opened from it, else a timed copy)'], ['L / H / E', 'Laser / highlighter / erase'], ['B', 'Blank screen'], ['F', 'Full screen'],
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="plota">
<title>${esc(title)}</title>
<style>${interFontFaces()}${faces}</style>
<style>${CSS}${FLOW_STEP_CSS}</style>
</head>
<body>
${slides.join('\n')}
${assets}<div id="fx" aria-hidden="true"></div>
<canvas id="ink" aria-hidden="true"></canvas>
<div id="cap" role="status" aria-live="polite"></div>
<div id="blank"></div>
<button id="rec" type="button"></button>
<div id="grid" class="panel" role="dialog" aria-label="All slides"><div class="g"></div></div>
<div id="help" class="panel" role="dialog" aria-label="Keys"><div class="c"><b>Keys</b><dl>${keysHelp.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div></div>
<aside id="con" class="panel" aria-label="Presenter view"><div class="h"><b>Presenter</b><span class="clk"></span><span class="sl"></span><span class="sp"></span><button id="pop" type="button">Pop out</button><button id="cx" type="button" aria-label="Close">×</button></div>
<div class="nm"></div><div class="st"></div><span class="lb">Next</span><div class="nx"></div><div class="nn sl"></div><span class="lb">Notes</span><div class="nt"></div></aside>
<nav aria-label="Slides"><button id="prev" aria-label="Previous">←</button><span id="count"></span><span id="stepn"></span><button id="next" aria-label="Next">→</button>
<button id="steps" title="Flow on click (S)">Steps</button><button id="tourb" title="Guided tour (T)">Tour</button><button id="pres" title="Presenter view (P)" aria-label="Presenter view"><span class="ic" aria-hidden="true">▤</span><span class="tx">Presenter</span></button><button id="kiosk" title="Auto-play (K)">Auto</button><button id="fs" title="Full screen (F)" aria-label="Full screen">⛶</button></nav>
<div id="saved" role="dialog" aria-label="Save timings"></div>
<script type="application/json" id="plota-deck">${scriptJson(deck)}</script>
<script>${MOTION_RUNTIME}</script>
${desc ? `<script>${PAIR_JS}</script>\n` : ''}
<script>${JS}</script>
</body>
</html>
`;
}
