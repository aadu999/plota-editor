/**
 * Interactive HTML: one self-contained, offline page per diagram. Used by
 * `plota render -f html`, the editor's Export, and the MCP export_diagram.
 *
 * The rendered SVG goes inline (fonts embedded) with the editable Plota JSON
 * beside it, and a small runtime adds what a static image cannot:
 *   - flow: a comet runs along every connector in request order, earliest
 *     arrival from the entry nodes (or the document's own flow stages), lights
 *     each node as it arrives and ripples at the target. Live / Still, and
 *     Still for anyone who prefers reduced motion.
 *   - camera: eased zoom / fit / focus (cubic ease-out), wheel and pinch zoom,
 *     drag to pan, a minimap that follows and steers the view.
 *   - focus: click a shape to frame it with its neighbours, the rest dimmed.
 *   - tour: walks the flow one step at a time with a caption.
 * No network request of any kind; the "Open in editor" link is the only thing
 * that leaves the page, and only when clicked.
 */
import type { Doc } from '../engine/types';
import { FLOW_SPECTRUM, computeFlowStages, flowEnds, shapeLabel } from '../style/edgeFlow';
import { buildTour } from '../present/motion/tour';
import { chartTable } from '../chart/data';
import { chartTypeOf, formatValue } from '../chart/format';
import { chartSpecOf } from '../chart/render';

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** JSON safe to place inside a <script> element. */
const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export interface HtmlViewerOpts {
  title?: string;
  /** base URL of the editor the "Open in editor" link targets */
  editorUrl?: string;
  /** `#d=…` share fragment for the editor link; omitted when the doc is too large for a URL */
  shareHash?: string;
  /** `present`: run inside the presenter, opening on step 1 and handing ← past
   *  the first step / → past the last back to the slides; `tour`: the guided
   *  tour plays on its own and hands back at its end */
  embed?: 'present' | 'stage' | 'tour';
}

/** What the runtime needs from the doc: who each connector joins, and node captions. */
function flowGraph(doc: Doc) {
  // the same step plan as the canvas, so a story plays in the same order everywhere
  const plan = computeFlowStages(doc);
  // a sequence message joins lifelines (or is a free line over them), which
  // the page has no shape for: it belongs to the actor heading the lifeline,
  // and `row` frames the step on the message line rather than on the actors
  const edges = Object.values(doc.edges ?? {})
    .filter((e) => !e.hidden)
    .map((e) => {
      const f = flowEnds(doc, e);
      return { id: e.id, from: f.from ?? null, to: f.to ?? null, stage: plan.stages.get(e.id) ?? null, label: e.label ?? '', row: f.row };
    })
    .filter((e) => e.from || e.to);
  const names: Record<string, string> = {};
  for (const n of Object.values(doc.nodes ?? {})) {
    if (n.text) names[n.id] = n.text.replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  // a deck card is a painted body with its title laid over it: the body answers to the title
  for (const e of edges) for (const id of [e.from, e.to]) if (id && !names[id]) { const l = shapeLabel(doc, id); if (l) names[id] = l.slice(0, 80); }
  return { edges, names, palette: doc.flowPalette ?? 'spectrum', spectrum: [...FLOW_SPECTRUM] };
}

/** The guided tour's stops, ids only (the runtime frames and lights them). */
function tourOf(doc: Doc, name: string): { steps: ReturnType<typeof buildTour>; autoplay: boolean } {
  let steps: ReturnType<typeof buildTour> = [];
  try { steps = buildTour(doc, { name }); } catch { /* a page the tour cannot read still opens */ }
  return { steps, autoplay: doc.present?.tour?.autoplay === true };
}

/**
 * Hover read-outs for chart nodes: per chart, its categories and series with
 * every value already formatted, so the runtime only looks the mark up
 * (`data-si` / `data-di`, written by `chart/render.ts`). Only the types whose
 * marks map one-to-one onto the table get one.
 */
function chartTips(doc: Doc): Record<string, { cats: string[]; series: { name: string; values: string[] }[]; offset?: number }> {
  const out: Record<string, { cats: string[]; series: { name: string; values: string[] }[]; offset?: number }> = {};
  for (const n of Object.values(doc.nodes ?? {})) {
    if (n.kind !== 'chart' || n.hidden) continue;
    const spec = chartSpecOf(n);
    const type = chartTypeOf(spec);
    if (!['bar', 'line', 'area', 'combo', 'pie', 'donut', 'funnel', 'waterfall', 'radar'].includes(type)) continue;
    const t = chartTable(spec.data);
    const f = (v: number | null | undefined) => formatValue(v ?? null, spec.unit ?? '');
    let cats = t.cats;
    let series = t.series.map((x, i) => ({ name: x.name ?? `Series ${i + 1}`, values: x.values.map(f) }));
    if (type === 'pie' || type === 'donut' || type === 'funnel') {
      const rows = t.cats.map((c, i) => ({ c, v: t.series[0]?.values[i] ?? 0 })).filter((r) => (r.v ?? 0) > 0 || type === 'funnel');
      if (type === 'funnel') rows.sort((a, b) => (b.v ?? 0) - (a.v ?? 0));
      cats = rows.map((r) => r.c);
      series = [{ name: t.series[0]?.name ?? '', values: rows.map((r) => f(r.v)) }];
    }
    out[n.id] = { cats: cats.slice(0, 500), series: series.slice(0, 12), ...(type === 'waterfall' ? { offset: 1 } : {}) };
  }
  return out;
}

const CHART_CSS = `
#tip{position:fixed;z-index:5;pointer-events:none;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:6px 9px;font-size:12px;box-shadow:0 6px 20px #0f1b2d24;opacity:0;transition:opacity .12s;backdrop-filter:blur(10px)}
#tip.on{opacity:1}#tip b{display:block;font-weight:600;margin-bottom:2px}#tip span{color:var(--mute)}#tip em{font-style:normal;font-weight:700;font-variant-numeric:tabular-nums;margin-left:8px}
#paper [data-chart]:not([data-motion]){animation:pc-in .5s ease-out both}
#paper [data-chart] [data-di]{transition:opacity .15s}
#paper [data-chart]:hover [data-di]:not(:hover){opacity:.55}
#paper [data-motion]{cursor:pointer}
.js #paper [data-motion]:not(.play) *{animation-play-state:paused!important}
@keyframes pc-in{from{opacity:0}}
@media (prefers-reduced-motion:reduce){#paper [data-chart],#paper [data-chart] *{animation:none!important}}
`;

/**
 * Chart motion: each moving chart (\`data-motion\`, its entry as CSS keyframes)
 * waits, paused on its first frame, until it scrolls into view, then plays. A
 * story chart (\`data-story\`, one frame per step) opens on step 1; a click on
 * it, or → / Space when the page has no flow to step through, reveals the next
 * step, and a click past the last replays it. Reduced motion: the final frame.
 */
const CHART_MOTION = String.raw`
(function(){
  var charts=[].slice.call(document.querySelectorAll('#paper [data-motion]'));if(!charts.length)return;
  var still=matchMedia('(prefers-reduced-motion: reduce)').matches;
  function replay(g){g.classList.add('play');if(g.getAnimations)g.getAnimations({subtree:true}).forEach(function(a){a.cancel();a.play();});}
  function frames(g){return [].slice.call(g.children).filter(function(f){return f.hasAttribute('data-frame');});}
  function show(g,k){var fs=frames(g);k=Math.max(0,Math.min(fs.length-1,k));fs.forEach(function(f,i){f.style.display=i===k?'':'none';});g.setAttribute('data-at',k);replay(g);}
  function start(g){if(g.hasAttribute('data-story'))show(g,0);else replay(g);}
  function next(g){var n=+g.getAttribute('data-story'),at=+(g.getAttribute('data-at')||0);if(n&&at<n-1){show(g,at+1);return true;}return false;}
  if(still){charts.forEach(function(g){g.classList.add('play');});return;}
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting&&!e.target.__seen){e.target.__seen=1;start(e.target);}});},{threshold:.35});
  charts.forEach(function(g){io.observe(g);g.addEventListener('click',function(ev){ev.stopPropagation();if(!next(g))start(g);});});
  var flow=JSON.parse(document.getElementById('plota-flow').textContent);
  if(!flow.edges.length)addEventListener('keydown',function(e){
    if(e.metaKey||e.ctrlKey||e.altKey)return;
    var fwd=e.key==='ArrowRight'||e.key==='ArrowDown'||e.key===' '||e.key==='PageDown',back=e.key==='ArrowLeft'||e.key==='ArrowUp'||e.key==='PageUp';
    if(!fwd&&!back)return;
    var g=charts.filter(function(c){return c.hasAttribute('data-story');})[0];if(!g)return;
    var at=+(g.getAttribute('data-at')||0);
    if(fwd&&next(g)||back&&at>0&&(show(g,at-1),1)){e.preventDefault();e.stopImmediatePropagation();}
  },true);
})();
`;

const CHART_RUNTIME = String.raw`
(function(){
  var data=JSON.parse(document.getElementById('plota-charts').textContent),tip=document.getElementById('tip');
  document.getElementById('paper').addEventListener('pointermove',function(e){
    var m=e.target.closest&&e.target.closest('[data-di]'),n=m&&m.closest('[data-node-id]'),d=n&&data[n.getAttribute('data-node-id')];
    if(!d){tip.classList.remove('on');return;}
    var si=+m.getAttribute('data-si')-(d.offset||0),di=+m.getAttribute('data-di'),s=d.series[si]||d.series[0];
    if(!s||s.values[di]===undefined){tip.classList.remove('on');return;}
    tip.innerHTML='';var b=document.createElement('b');b.textContent=d.cats[di]||'';tip.appendChild(b);
    var row=document.createElement('div'),k=document.createElement('span'),v=document.createElement('em');
    k.textContent=s.name||'';v.textContent=s.values[di];row.appendChild(k);row.appendChild(v);tip.appendChild(row);
    tip.style.left=Math.min(innerWidth-tip.offsetWidth-8,e.clientX+14)+'px';tip.style.top=Math.max(8,e.clientY-tip.offsetHeight-10)+'px';tip.classList.add('on');
  });
  document.getElementById('paper').addEventListener('pointerleave',function(){tip.classList.remove('on');});
})();
`;

const CSS = `
:root{--bg:#f4f6f9;--panel:#ffffffeb;--line:#d7dde6;--text:#0f1b2d;--mute:#5b6b80;--accent:#2474c8;--glow:#2474c8;color-scheme:light}
:root[data-theme=dark]{--bg:#0b1017;--panel:#151c27eb;--line:#273141;--text:#e6edf6;--mute:#8d9bb0;--accent:#58a6ff;--glow:#58a6ff;color-scheme:dark}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0b1017;--panel:#151c27eb;--line:#273141;--text:#e6edf6;--mute:#8d9bb0;--accent:#58a6ff;--glow:#58a6ff;color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
#stage{position:fixed;inset:0;cursor:grab;touch-action:none;background:radial-gradient(circle at 1px 1px,color-mix(in srgb,var(--mute) 22%,transparent) 1px,transparent 0) 0 0/22px 22px}
#stage.drag{cursor:grabbing}
#paper{position:absolute;left:0;top:0;transform-origin:0 0;background:#fff;border-radius:8px;box-shadow:0 12px 40px #0f1b2d2e;will-change:transform}
#paper svg{display:block}
#paper [data-node-id]{cursor:pointer;transition:opacity .25s ease}
#paper [data-edge-id],#paper [data-edge-label]{transition:opacity .25s ease}
#paper.focusing [data-node-id]:not(.on),#paper.focusing [data-edge-id]:not(.on),#paper.focusing [data-edge-label]:not(.on){opacity:.14}
#paper.slide.focusing [data-node-id]:not(.on),#paper.slide.focusing [data-edge-id]:not(.on),#paper.slide.focusing [data-edge-label]:not(.on){opacity:.3}
#paper.focusing [data-kind=group]:not(.on),#paper.focusing [data-kind=lane]:not(.on){opacity:.5}
.pf-glow{fill:none;stroke-linecap:round;filter:blur(3px);pointer-events:none}
.pf-head{fill:none;stroke-linecap:round;pointer-events:none}
.pf-ripple{fill:none;stroke-width:1.8;pointer-events:none}
.pf-spark{pointer-events:none}
header{position:fixed;top:12px;left:12px;right:12px;display:flex;gap:8px;align-items:center;pointer-events:none;z-index:3}
.bar{display:flex;gap:2px;align-items:center;padding:4px;background:var(--panel);border:1px solid var(--line);border-radius:10px;backdrop-filter:blur(12px);pointer-events:auto;box-shadow:0 4px 16px #0f1b2d14}
h1{font-size:13px;font-weight:600;margin:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:36vw}
button,a.btn{all:unset;cursor:pointer;padding:5px 9px;border-radius:7px;color:var(--text);font-size:12px;white-space:nowrap}
button:hover,a.btn:hover{background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
button:focus-visible,a.btn:focus-visible{outline:2px solid var(--accent)}
button[aria-pressed=true]{background:color-mix(in srgb,var(--accent) 18%,transparent);color:var(--accent)}
button:disabled{opacity:.4;cursor:default}
#step-n{min-width:0;padding:0 4px;color:var(--mute);font-variant-numeric:tabular-nums;font-size:12px}
#zoom{min-width:44px;text-align:center;color:var(--mute);font-variant-numeric:tabular-nums}
.sp{flex:1}
#mini{position:fixed;right:12px;bottom:12px;width:180px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px;backdrop-filter:blur(12px);cursor:pointer;z-index:3;box-shadow:0 4px 16px #0f1b2d14}
#mini .wrap{position:relative;overflow:hidden;border-radius:6px;background:#fff}
#mini svg{display:block;width:100%;height:auto;pointer-events:none}
#mini .vp{position:absolute;border:1.5px solid var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);border-radius:3px;pointer-events:none}
#caption{position:fixed;left:50%;bottom:18px;transform:translate(-50%,12px);opacity:0;transition:opacity .25s,transform .25s;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:9px 14px;backdrop-filter:blur(12px);display:flex;gap:10px;align-items:center;max-width:min(560px,calc(100vw - 32px));z-index:3;box-shadow:0 8px 24px #0f1b2d1f}
#caption.on{opacity:1;transform:translate(-50%,0)}
#caption b{color:var(--accent);font-variant-numeric:tabular-nums;white-space:nowrap}
#caption span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#caption.guide{flex-direction:column;align-items:flex-start;gap:2px;max-width:min(640px,calc(100vw - 32px))}
#caption.guide b{font-variant-numeric:normal;white-space:normal}
#caption.guide span{white-space:normal;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
#caption .dots{display:flex;gap:4px;margin-top:4px}#caption .dots i{width:6px;height:6px;border-radius:50%;background:var(--line)}#caption .dots i.on{background:var(--accent)}
@media (max-width:720px){h1{display:none}.hide-sm{display:none}#mini{display:none}}
`;

/** The page runtime. Plain ES2017, no dependencies; reads #plota-flow and the SVG's data attributes. */
const RUNTIME = String.raw`
(function(){
  var stage=document.getElementById('stage'),paper=document.getElementById('paper'),svg=paper.querySelector('svg');
  var NS='http://www.w3.org/2000/svg',flow=JSON.parse(document.getElementById('plota-flow').textContent);
  var vb=svg.viewBox.baseVal,W=parseFloat(svg.getAttribute('width'))||vb.width||800,H=parseFloat(svg.getAttribute('height'))||vb.height||600;
  var sx=W/(vb.width||W),sy=H/(vb.height||H);
  var reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  var store={get:function(k){try{return localStorage.getItem(k);}catch(e){return null;}},set:function(k,v){try{localStorage.setItem(k,v);}catch(e){}}};
  var $=function(id){return document.getElementById(id);};
  var embed=document.body.dataset.embed||'';

  // ── camera ────────────────────────────────────────────────────────────
  var v={x:0,y:0,z:1},tween=0;
  function apply(){paper.style.transform='translate('+v.x+'px,'+v.y+'px) scale('+v.z+')';$('zoom').textContent=Math.round(v.z*100)+'%';mini();}
  function stop(){if(tween){cancelAnimationFrame(tween);tween=0;}}
  function fly(t,ms){stop();if(reduce||document.hidden||!ms){v=t;apply();return;}
    var a={x:v.x,y:v.y,z:v.z},t0=performance.now();
    (function step(now){var k=Math.min(1,(now-t0)/ms),e=1-Math.pow(1-k,3);
      v={x:a.x+(t.x-a.x)*e,y:a.y+(t.y-a.y)*e,z:a.z+(t.z-a.z)*e};apply();tween=k<1?requestAnimationFrame(step):0;})(t0);}
  // hold: once zoomed past the page's edge, stay on the page (a tour never shows what is beside it)
  function frame(b,ms,maxZ,hold){var r=stage.getBoundingClientRect(),top=64,pad=56,bottom=reserve();
    var z=Math.min((r.width-pad*2)/b.w,(r.height-top-bottom-pad)/b.h,maxZ||2.2);
    var x=(r.width-b.w*z)/2-b.x*z,y=top+(r.height-top-bottom-b.h*z)/2-b.y*z;
    if(hold){x=W*z>r.width?Math.min(0,Math.max(r.width-W*z,x)):(r.width-W*z)/2;if(H*z>r.height-top-bottom)y=Math.min(top,Math.max(r.height-bottom-H*z,y));}
    fly({z:z,x:x,y:y},ms);}
  function reserve(){return $('caption').classList.contains('on')?70:20;}
  function fit(ms){frame({x:0,y:0,w:W,h:H},ms===undefined?420:ms,1.6);}
  function zoomAt(f,cx,cy,ms){var z=Math.max(.1,Math.min(8,v.z*f));fly({z:z,x:cx-(cx-v.x)*z/v.z,y:cy-(cy-v.y)*z/v.z},ms);}
  function centre(f){var r=stage.getBoundingClientRect();zoomAt(f,r.width/2,r.height/2,260);}
  stage.addEventListener('wheel',function(e){e.preventDefault();stop();
    if(e.ctrlKey||e.metaKey||(Math.abs(e.deltaY)>=40&&!e.deltaX))zoomAt(Math.exp(-e.deltaY*(e.ctrlKey?.01:.0015)),e.clientX,e.clientY);
    else{v.x-=e.deltaX;v.y-=e.deltaY;apply();}},{passive:false});
  var pts=new Map(),moved=0;
  stage.addEventListener('pointerdown',function(e){if(e.target.closest('#mini'))return;stop();stage.setPointerCapture(e.pointerId);pts.set(e.pointerId,[e.clientX,e.clientY]);moved=0;stage.classList.add('drag');});
  stage.addEventListener('pointermove',function(e){if(!pts.has(e.pointerId))return;var p=pts.get(e.pointerId);
    if(pts.size===2){var a=[...pts.values()],d=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);pts.set(e.pointerId,[e.clientX,e.clientY]);a=[...pts.values()];
      var d2=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);if(d)zoomAt(d2/d,(a[0][0]+a[1][0])/2,(a[0][1]+a[1][1])/2);moved=99;return;}
    moved+=Math.abs(e.clientX-p[0])+Math.abs(e.clientY-p[1]);v.x+=e.clientX-p[0];v.y+=e.clientY-p[1];pts.set(e.pointerId,[e.clientX,e.clientY]);apply();});
  function up(e){var was=pts.has(e.pointerId);pts.delete(e.pointerId);if(!pts.size)stage.classList.remove('drag');
    if(was&&moved<5&&e.type==='pointerup'){var g=document.elementFromPoint(e.clientX,e.clientY);var n=g&&g.closest&&g.closest('[data-node-id]');
      if(n&&!/^(group|lane|plane)$/.test(n.getAttribute('data-kind')||''))focus(n.getAttribute('data-node-id'),true);else if(!e.target.closest('header'))unfocus(true);}}
  stage.addEventListener('pointerup',up);stage.addEventListener('pointercancel',up);
  stage.addEventListener('dblclick',function(e){if(!e.target.closest('[data-node-id]'))fit();});

  // ── geometry helpers ──────────────────────────────────────────────────
  var nodeEl={},edgeEl={},labelEl={};
  svg.querySelectorAll('[data-node-id]').forEach(function(g){nodeEl[g.getAttribute('data-node-id')]=g;});
  svg.querySelectorAll('[data-edge-id]').forEach(function(g){edgeEl[g.getAttribute('data-edge-id')]=g;});
  svg.querySelectorAll('[data-edge-label]').forEach(function(g){labelEl[g.getAttribute('data-edge-label')]=g;});
  function box(ids,eids){var x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;function add(g){if(!g)return;var b=g.getBBox();
    x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.width);y1=Math.max(y1,b.y+b.height);}
    ids.forEach(function(id){add(nodeEl[id]);});(eids||[]).forEach(function(id){add(edgeEl[id]);add(labelEl[id]);});
    if(x0>x1)return null;return {x:(x0-vb.x)*sx-24,y:(y0-vb.y)*sy-24,w:(x1-x0)*sx+48,h:(y1-y0)*sy+48};}
  var edges=flow.edges.filter(function(e){return edgeEl[e.id]&&(nodeEl[e.from]||nodeEl[e.to]);});

  // ── focus ─────────────────────────────────────────────────────────────
  function mark(nodes,edgeIds){paper.querySelectorAll('.on').forEach(function(el){el.classList.remove('on');});
    nodes.forEach(function(id){var g=nodeEl[id];while(g&&g!==svg){if(g.hasAttribute&&g.hasAttribute('data-node-id'))g.classList.add('on');g=g.parentNode;}});
    // containers that hold a focused shape stay legible
    edges.forEach(function(e){if(edgeIds.indexOf(e.id)>=0){edgeEl[e.id].classList.add('on');if(labelEl[e.id])labelEl[e.id].classList.add('on');}});
    svg.querySelectorAll('[data-node-id]').forEach(function(g){var b=g.getBBox();var k=g.getAttribute('data-kind');if(!/^(group|lane|plane)$/.test(k||''))return;
      nodes.forEach(function(id){var n=nodeEl[id];if(!n)return;var c=n.getBBox();if(c.x>=b.x&&c.y>=b.y&&c.x+c.width<=b.x+b.width&&c.y+c.height<=b.y+b.height)g.classList.add('on');});});
    paper.classList.add('focusing');}
  function focus(id,move){var ns=[id],es=[];edges.forEach(function(e){if(e.from===id&&ns.indexOf(e.to)<0)ns.push(e.to);if(e.to===id&&ns.indexOf(e.from)<0)ns.push(e.from);if(e.from===id||e.to===id)es.push(e.id);});
    mark(ns,es);if(move){var b=box(ns);if(b)frame(b,460,2.1);}}
  function unfocus(move){paper.classList.remove('focusing','slide');paper.querySelectorAll('.on').forEach(function(el){el.classList.remove('on');});if(move&&tour.on&&!embed)endTour();}

  // ── flow: relay of comets in request order ────────────────────────────
  var SPEED=280,HANDOFF=.1,LAND=.9,REST=1.4,EASE='cubic-bezier(.45,.05,.35,1)';
  var plan=[],arrive={},cycle=0,anims=[];
  (function planRelay(){
    edges.forEach(function(e){var p=edgeEl[e.id].querySelector('path');e.path=p;e.len=p&&p.getTotalLength?p.getTotalLength():0;e.travel=Math.max(.42,Math.min(1.5,e.len/SPEED));});
    var live=edges.filter(function(e){return e.len>4;});
    var staged=live.some(function(e){return e.stage!=null;});
    if(staged){// a step starts when the slowest comet of the step before it has landed
      var steps=[];live.forEach(function(e){var k=e.stage==null?0:e.stage;steps[k]=Math.max(steps[k]||0,e.travel);});
      var t0=[],acc=0;for(var k=0;k<steps.length;k++){t0[k]=acc;if(steps[k])acc+=steps[k]+HANDOFF+.18;}
      live.forEach(function(e){e.start=t0[e.stage==null?0:e.stage];});}
    else{var indeg={};live.forEach(function(e){indeg[e.to]=(indeg[e.to]||0)+1;});
      live.forEach(function(e){if(!indeg[e.from])arrive[e.from]=0;});
      for(var pass=0;pass<3;pass++){
        for(var i=0;i<live.length+2;i++){var changed=false;live.forEach(function(e){if(arrive[e.from]==null)return;var s=arrive[e.from]+(arrive[e.from]?HANDOFF:0),t=s+e.travel;
          if(e.start==null||s<e.start){e.start=s;changed=true;}if(arrive[e.to]==null||t<arrive[e.to]){arrive[e.to]=t;changed=true;}});if(!changed)break;}
        var orphan=live.filter(function(e){return e.start==null;});if(!orphan.length)break;arrive[orphan[0].from]=0;}}
    live.forEach(function(e){if(e.start==null)e.start=0;arrive[e.to]=Math.min(arrive[e.to]==null?1e9:arrive[e.to],e.start+e.travel);if(arrive[e.from]==null)arrive[e.from]=e.start;});
    var span=0;live.forEach(function(e){span=Math.max(span,e.start+e.travel);});
    cycle=Math.max(3.6,span+LAND+REST);plan=live.sort(function(a,b){return a.start-b.start;});
    // a step is a distinct start time; each step gets the next spectrum colour
    var starts=[];plan.forEach(function(e){var k=Math.round(e.start*100);if(starts.indexOf(k)<0)starts.push(k);});
    plan.forEach(function(e){e.step=starts.indexOf(Math.round(e.start*100));});})();

  function colorOf(p){var c=getComputedStyle(p).stroke;return c&&c!=='none'?c:getComputedStyle(document.documentElement).getPropertyValue('--glow');}
  function hueOf(e){return flow.palette==='edge'?colorOf(e.path):flow.spectrum[(e.step||0)%flow.spectrum.length];}
  var arriveHue={};
  function overlay(e){var g=document.createElementNS(NS,'g');g.setAttribute('class','pf');var d=e.path.getAttribute('d'),c=hueOf(e),w=parseFloat(getComputedStyle(e.path).strokeWidth)||1.5;
    var seg=Math.max(14,Math.min(54,e.len*.32));
    function mk(cls,width,op){var p=document.createElementNS(NS,'path');p.setAttribute('d',d);p.setAttribute('class',cls);p.style.stroke=c;p.style.strokeWidth=width;p.style.opacity=0;
      p.style.strokeDasharray=seg+' '+(e.len+seg*2);p.dataset.op=op;g.appendChild(p);return p;}
    e.glow=mk('pf-glow',w+6,.55);e.head=mk('pf-head',w+1.8,1);e.core=mk('pf-head',Math.max(1,w*.55),.95);e.core.style.stroke='#fff';e.seg=seg;
    if(arriveHue[e.to]==null||e.start+e.travel<=arrive[e.to]+.001)arriveHue[e.to]=c;
    var end=e.path.getPointAtLength(e.len);var r=document.createElementNS(NS,'circle');r.setAttribute('cx',end.x);r.setAttribute('cy',end.y);r.setAttribute('r',2);r.setAttribute('class','pf-ripple');r.style.stroke=c;r.style.opacity=0;g.appendChild(r);e.ripple=r;
    var sp=document.createElementNS(NS,'circle');sp.setAttribute('cx',end.x);sp.setAttribute('cy',end.y);sp.setAttribute('r',0);sp.setAttribute('class','pf-spark');sp.style.fill=c;sp.style.opacity=0;g.appendChild(sp);e.spark=sp;
    edgeEl[e.id].appendChild(g);}
  function at(t){return Math.max(0,Math.min(1,t/cycle));}
  function play(){stopFlow();if(!plan.length)return;var ms=cycle*1000;
    plan.forEach(function(e){if(!e.head)overlay(e);var a=at(e.start),b=at(e.start+e.travel),f=Math.min(1,b+.06);
      [e.glow,e.head,e.core].forEach(function(p){var op=+p.dataset.op;anims.push(p.animate([
        {offset:0,strokeDashoffset:e.seg,opacity:0},{offset:a,strokeDashoffset:e.seg,opacity:0,easing:EASE},
        {offset:Math.min(b,a+.0001),strokeDashoffset:e.seg,opacity:op,easing:EASE},{offset:b,strokeDashoffset:-e.len,opacity:op},
        {offset:f,strokeDashoffset:-e.len,opacity:0},{offset:1,strokeDashoffset:-e.len,opacity:0}],{duration:ms,iterations:Infinity}));});
      anims.push(e.ripple.animate([{offset:0,r:2,opacity:0},{offset:b,r:2,opacity:0},{offset:Math.min(1,b+.0001),r:2,opacity:.7},{offset:Math.min(1,b+.12),r:18,opacity:0},{offset:1,r:18,opacity:0}],{duration:ms,iterations:Infinity}));
      anims.push(e.spark.animate([{offset:0,r:0,opacity:0},{offset:b,r:0,opacity:0},{offset:Math.min(1,b+.0001),r:5,opacity:1},{offset:Math.min(1,b+.07),r:1,opacity:0},{offset:1,r:0,opacity:0}],{duration:ms,iterations:Infinity}));});
    Object.keys(arrive).forEach(function(id){var g=nodeEl[id];if(!g)return;var a=at(arrive[id]),b=Math.min(1,a+.08),c=Math.min(1,b+.14),col=arriveHue[id]||getComputedStyle(document.documentElement).getPropertyValue('--glow').trim()||'#2474c8';
      anims.push(g.animate([{offset:0,filter:'drop-shadow(0 0 0 transparent)'},{offset:a,filter:'drop-shadow(0 0 0 transparent)'},{offset:b,filter:'drop-shadow(0 0 12px '+col+') drop-shadow(0 0 3px '+col+')'},{offset:c,filter:'drop-shadow(0 0 0 transparent)'},{offset:1,filter:'drop-shadow(0 0 0 transparent)'}],{duration:ms,iterations:Infinity}));});}
  function stopFlow(){anims.forEach(function(a){a.cancel();});anims=[];}
  var liveOn=!reduce&&store.get('plota-motion')!=='still';
  function setLive(on){liveOn=on&&!reduce;$('live').setAttribute('aria-pressed',String(liveOn));$('live').textContent=liveOn?'❚❚ Flow':'▶ Flow';if(liveOn)play();else stopFlow();if(!embed)store.set('plota-motion',liveOn?'live':'still');}
  $('live').onclick=function(){setLive(!liveOn);};
  if(!plan.length||reduce){$('live').disabled=true;$('live').title=reduce?'Animation is off because your system asks for reduced motion':'This diagram has no connectors to animate';}
  document.addEventListener('visibilitychange',function(){anims.forEach(function(a){document.hidden?a.pause():a.play();});});

  // ── tour: the flow one step at a time, by hand (‹ › ← →) or on Auto ──
  // A step is one flow step: its connectors, the shapes they join, its comets
  // replayed. Shapes and icons no connector reaches get their own steps after
  // the story, so the tour covers the whole drawing.
  var CONTAINER=/^(group|lane|plane|lifeline|activation|frame)$/;
  var steps=[];(function(){var by={},keys=[];edges.forEach(function(e){var k=e.stage==null?0:e.stage;if(!by[k]){by[k]=[];keys.push(k);}by[k].push(e);});
    keys.sort(function(a,b){return a-b;}).forEach(function(k){var es=by[k],ns=[],to=[];
      es.forEach(function(e){[e.from,e.to].forEach(function(id){if(id&&nodeEl[id]&&ns.indexOf(id)<0)ns.push(id);});if(e.to&&nodeEl[e.to]&&to.indexOf(e.to)<0)to.push(e.to);});
      steps.push({edges:es,nodes:ns,names:(to.length?to:ns)});});
    var seen={};steps.forEach(function(st){st.nodes.forEach(function(id){seen[id]=1;});});
    var rest=Object.keys(nodeEl).filter(function(id){return !seen[id]&&!CONTAINER.test(nodeEl[id].getAttribute('data-kind')||'')&&flow.names[id];});
    var bb={};rest.forEach(function(id){bb[id]=nodeEl[id].getBBox();});
    rest.sort(function(a,b){return Math.abs(bb[a].y-bb[b].y)>24?bb[a].y-bb[b].y:bb[a].x-bb[b].x;});
    var per=rest.length>12?4:1;for(var i=0;i<rest.length;i+=per){var ids=rest.slice(i,i+per);steps.push({edges:[],nodes:ids,names:ids});}})();
  var tour={on:false,auto:false,i:-1,timer:0};
  function tell(msg){if(embed&&parent!==window)parent.postMessage({plota:msg},'*');}
  function caption(text,step){var c=$('caption');if(!text){c.classList.remove('on');return;}c.querySelector('b').textContent=step;c.querySelector('span').textContent=text;c.classList.add('on');}
  function burst(st){st.edges.forEach(function(e){if(!e.path||e.len<=4)return;if(!e.head)overlay(e);var ms=Math.max(500,e.travel*1000);
    [e.glow,e.head,e.core].forEach(function(p){p.animate([{strokeDashoffset:e.seg,opacity:+p.dataset.op},{offset:.92,strokeDashoffset:-e.len,opacity:+p.dataset.op},{strokeDashoffset:-e.len,opacity:0}],{duration:ms,easing:EASE});});
    e.spark.animate([{r:0,opacity:0},{offset:.85,r:0,opacity:0},{offset:.93,r:5,opacity:1},{r:1,opacity:0}],{duration:ms+260});
    e.ripple.animate([{r:2,opacity:0},{offset:.8,r:2,opacity:.75},{r:20,opacity:0}],{duration:ms+520});});}
  function showStep(){var st=steps[tour.i];if(!st)return;mark(st.nodes,st.edges.map(function(e){return e.id;}));
    var lbl=st.edges.map(function(e){return e.label;}).filter(Boolean)[0];
    var nm=function(id){return flow.names[id]||id;},src=[];st.edges.forEach(function(e){if(e.from&&nodeEl[e.from]&&src.indexOf(e.from)<0)src.push(e.from);});
    var text=st.names.map(nm).join('  ·  ');if(src.length===1&&st.edges.length)text=nm(src[0])+'  →  '+text;
    caption(text+(lbl?'  —  '+lbl:''),(tour.i+1)+' / '+steps.length);
    $('step-n').textContent=(tour.i+1)+'/'+steps.length;var rows=st.edges.filter(function(e){return e.row;}),b=rows.length?box([],rows.map(function(e){return e.id;})):box(st.nodes);if(b)frame(b,520,1.9);if(!reduce)setTimeout(function(){burst(st);},st.edges.length?260:0);}
  function setAuto(on){tour.auto=on;clearTimeout(tour.timer);$('tour').setAttribute('aria-pressed',String(on));$('tour').textContent=on?'❚❚ Auto':'▶ Auto';if(on)schedule();}
  function schedule(){clearTimeout(tour.timer);if(!tour.auto)return;tour.timer=setTimeout(function(){step(1);},reduce?2600:2200);}
  function begin(){if(tour.on)return;tour.on=true;stopFlow();document.body.classList.add('touring');}
  function step(d){if(!steps.length)return;begin();var n=tour.i+d;
    if(n>=steps.length){if(embed){tell('tour-end');return;}endTour();fit();return;}
    if(n<0){if(embed){tell('tour-start');return;}n=0;}
    tour.i=n;showStep();schedule();}
  function startTour(auto){begin();tour.i=-1;setAuto(!!auto);step(1);}
  function endTour(){tour.on=false;tour.i=-1;setAuto(false);document.body.classList.remove('touring');$('step-n').textContent='';caption('');unfocus(false);if(liveOn)play();}
  $('tour').onclick=function(){if(!tour.on)startTour(true);else setAuto(!tour.auto);};
  $('prev').onclick=function(){setAuto(false);step(-1);};
  $('next').onclick=function(){setAuto(false);step(1);};
  if(!steps.length){['tour','prev','next'].forEach(function(id){$(id).disabled=true;});}
  if(embed==='present'&&steps.length){liveOn=false;setTimeout(function(){startTour(false);},120);}

  // ── guided tour: the diagram read region by region (present/motion/tour.ts) ──
  var guide=JSON.parse(document.getElementById('plota-tour').textContent||'{"steps":[]}'),gt={on:false,i:-1,auto:true,timer:0,beats:[]};
  var byEdge={};edges.forEach(function(e){byEdge[e.id]=e;});
  guide.steps.forEach(function(s){s.nodes=s.nodes.filter(function(id){return nodeEl[id];});});
  function dots(){var d=document.createElement('div');d.className='dots';guide.steps.forEach(function(_,i){var x=document.createElement('i');if(i===gt.i)x.className='on';d.appendChild(x);});return d;}
  function guideCaption(s){var c=$('caption');c.classList.add('guide');c.querySelector('b').textContent=s.title||'';c.querySelector('span').textContent=s.caption||'';
    var old=c.querySelector('.dots');if(old)old.remove();c.appendChild(dots());c.classList.add('on');}
  function clearBeats(){gt.beats.forEach(clearTimeout);gt.beats=[];}
  function showGuide(){var s=guide.steps[gt.i];if(!s)return;clearBeats();clearTimeout(gt.timer);stopFlow();
    guideCaption(s);$('step-n').textContent=(gt.i+1)+'/'+guide.steps.length;
    if(!s.nodes.length){unfocus(false);fit(560);}
    else{mark(s.nodes,s.edges);(s.keep||[]).forEach(function(id){if(nodeEl[id])nodeEl[id].classList.add('on');});paper.classList.toggle('slide',!!s.keep);
      var b=box(s.nodes,s.edges);if(b)frame(b,620,s.keep||s.kind==='region'?1.6:1.9,true);}
    // the stop's flow, one step after another, once the camera has arrived
    if(!reduce&&s.edges.length){var by={},ks=[];s.edges.forEach(function(id,j){var k=s.stages[j]||0;if(!by[k]){by[k]=[];ks.push(k);}if(byEdge[id])by[k].push(byEdge[id]);});
      ks.sort(function(a,b){return a-b;}).forEach(function(k,j){gt.beats.push(setTimeout(function(){burst({edges:by[k]});},640+j*720));});}
    if(gt.auto)gt.timer=setTimeout(function(){guideStep(1);},s.ms||3200);}
  function guideStep(d){var n=gt.i+d;if(n>=guide.steps.length){if(embed){tell('tour-end');return;}endGuide();return;}if(n<0){if(embed){tell('tour-start');return;}n=0;}gt.i=n;showGuide();}
  function startGuide(auto){if(!guide.steps.length)return;if(tour.on)endTour();gt.on=true;gt.auto=auto!==false;gt.i=-1;document.body.classList.add('touring');$('guide').setAttribute('aria-pressed','true');guideStep(1);}
  function endGuide(){gt.on=false;clearBeats();clearTimeout(gt.timer);document.body.classList.remove('touring');$('guide').setAttribute('aria-pressed','false');
    var c=$('caption');c.classList.remove('guide');var d=c.querySelector('.dots');if(d)d.remove();caption('');$('step-n').textContent='';unfocus(false);fit();if(liveOn)play();}
  $('guide').onclick=function(){if(gt.on)endGuide();else startGuide(true);};
  if(!guide.steps.length)$('guide').disabled=true;
  addEventListener('keydown',function(e){if(e.metaKey||e.ctrlKey||e.altKey)return;var k=e.key;
    if(k==='g'||k==='G'){e.preventDefault();e.stopImmediatePropagation();$('guide').click();return;}
    if(!gt.on)return;
    if(k==='ArrowRight'||k==='ArrowDown'||k==='PageDown'||k==='Enter'){e.preventDefault();e.stopImmediatePropagation();gt.auto=false;guideStep(1);}
    else if(k==='ArrowLeft'||k==='ArrowUp'||k==='PageUp'||k==='Backspace'){e.preventDefault();e.stopImmediatePropagation();gt.auto=false;guideStep(-1);}
    else if(k===' '){e.preventDefault();e.stopImmediatePropagation();gt.auto=!gt.auto;clearTimeout(gt.timer);if(gt.auto)gt.timer=setTimeout(function(){guideStep(1);},1200);}
    else if(k==='Escape'){e.preventDefault();e.stopImmediatePropagation();if(embed){tell('close');return;}endGuide();}},true);
  if(guide.steps.length&&(embed==='tour'||(guide.autoplay&&!embed))){liveOn=false;setTimeout(function(){startGuide(true);},embed?150:700);}

  // ── minimap ───────────────────────────────────────────────────────────
  var mm=$('mini'),mw=mm.querySelector('.wrap'),vpEl=mm.querySelector('.vp');
  (function(){var c=svg.cloneNode(true);c.removeAttribute('id');c.querySelectorAll('metadata,.pf').forEach(function(n){n.remove();});
    c.querySelectorAll('[data-node-id],[data-edge-id],[data-edge-label]').forEach(function(n){n.removeAttribute('data-node-id');n.removeAttribute('data-edge-id');n.removeAttribute('data-edge-label');});mw.insertBefore(c,vpEl);})();
  function mini(){var r=stage.getBoundingClientRect(),k=mw.clientWidth/W;if(!k)return;
    var x=-v.x/v.z,y=-v.y/v.z,w=r.width/v.z,h=r.height/v.z,x0=Math.max(0,x),y0=Math.max(0,y),x1=Math.min(W,x+w),y1=Math.min(H,y+h);
    vpEl.style.display=x1>x0&&y1>y0?'block':'none';vpEl.style.left=x0*k+'px';vpEl.style.top=y0*k+'px';vpEl.style.width=(x1-x0)*k+'px';vpEl.style.height=(y1-y0)*k+'px';}
  function jump(e){var b=mw.getBoundingClientRect(),k=mw.clientWidth/W,px=(e.clientX-b.left)/k,py=(e.clientY-b.top)/k,r=stage.getBoundingClientRect();
    fly({z:v.z,x:r.width/2-px*v.z,y:r.height/2-py*v.z},e.type==='pointerdown'?320:0);}
  mm.addEventListener('pointerdown',function(e){e.stopPropagation();mm.setPointerCapture(e.pointerId);jump(e);});
  mm.addEventListener('pointermove',function(e){if(e.buttons)jump(e);});

  // ── chrome ────────────────────────────────────────────────────────────
  $('in').onclick=function(){centre(1.25);};$('out').onclick=function(){centre(.8);};$('fit').onclick=function(){unfocus(false);fit();};
  $('theme').onclick=function(){var r=document.documentElement,dark=r.dataset.theme?r.dataset.theme==='dark':matchMedia('(prefers-color-scheme: dark)').matches;r.dataset.theme=dark?'light':'dark';if(liveOn)play();};
  addEventListener('keydown',function(e){if(e.metaKey||e.ctrlKey||e.altKey)return;var k=e.key;
    if(k==='+'||k==='=')centre(1.25);else if(k==='-')centre(.8);else if(k==='0'||k==='f'){unfocus(false);fit();}
    else if(k===' '&&!e.target.closest('button,a')){e.preventDefault();if(embed==='present'){setAuto(false);step(1);}else if(!$('live').disabled)setLive(!liveOn);}
    else if(k==='t'||k==='a'){$('tour').click();}
    else if(k==='Escape'){if(embed){tell('close');return;}if(tour.on)endTour();unfocus(false);fit();}
    else if(k==='ArrowRight'||k==='ArrowDown'||k==='PageDown'||k==='Enter'){e.preventDefault();setAuto(false);step(1);}
    else if(k==='ArrowLeft'||k==='ArrowUp'||k==='PageUp'||k==='Backspace'){e.preventDefault();setAuto(false);step(-1);}
    else if(k==='Home'&&steps.length){setAuto(false);begin();tour.i=0;showStep();}
    else if(k==='End'&&steps.length){setAuto(false);begin();tour.i=steps.length-1;showStep();}});
  addEventListener('resize',function(){fit(0);});
  function save(name,blob){var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},500);}
  function clean(){var c=svg.cloneNode(true);c.querySelectorAll('.pf').forEach(function(n){n.remove();});c.querySelectorAll('.on').forEach(function(n){n.classList.remove('on');});c.removeAttribute('style');return new XMLSerializer().serializeToString(c);}
  var stem=document.body.dataset.stem;
  $('dl-svg').onclick=function(){save(stem+'.svg',new Blob([clean()],{type:'image/svg+xml'}));};
  $('dl-json').onclick=function(){save(stem+'.plota.json',new Blob([document.getElementById('plota-source').textContent],{type:'application/json'}));};
  $('dl-png').onclick=function(){var img=new Image(),url=URL.createObjectURL(new Blob([clean()],{type:'image/svg+xml'}));img.onload=function(){var c=document.createElement('canvas');c.width=W*2;c.height=H*2;var g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(url);c.toBlob(function(b){save(stem+'.png',b);},'image/png');};img.src=url;};

  fit(0);setLive(liveOn);
})();
`;

export function docToHtml(doc: Doc, svg: string, opts: HtmlViewerOpts = {}): string {
  const metaTitle = typeof doc.meta?.title === 'string' ? doc.meta.title : '';
  const title = (opts.title || metaTitle || 'Diagram').trim();
  const editorHref = opts.shareHash ? (opts.editorUrl ?? 'https://editor.plota.live/') + opts.shareHash : '';
  // an XML prolog / doctype is invalid inside HTML; the <svg> element is what we want
  const inlineSvg = svg.replace(/^[\s\S]*?(?=<svg[\s>])/, '');
  const tips = chartTips(doc);
  const charts = Object.keys(tips).length > 0 || Object.values(doc.nodes ?? {}).some((n) => n.kind === 'chart');
  const fileStem = title.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'diagram';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="plota">
<title>${esc(title)}</title>
<style>${CSS}${charts ? CHART_CSS : ''}</style>${charts ? `
<script>document.documentElement.classList.add('js')</script>` : ''}
</head>
<body data-stem="${esc(fileStem)}"${opts.embed ? ` data-embed="${esc(opts.embed)}"` : ''}>
<div id="stage" aria-label="Diagram canvas: drag to pan, wheel or pinch to zoom, click a shape to focus it"><div id="paper">${inlineSvg}</div></div>
<header>
  <div class="bar"><h1 title="${esc(title)}">${esc(title)}</h1></div>
  <div class="bar" role="toolbar" aria-label="Flow">
    <button id="live" aria-pressed="false" title="Animate the request flow (Space)">▶ Flow</button>
    <button id="prev" title="Previous step (←)" aria-label="Previous step">‹</button>
    <button id="tour" aria-pressed="false" title="Play the steps on their own (A); ← → step by hand">▶ Auto</button>
    <button id="next" title="Next step (→)" aria-label="Next step">›</button>
    <button id="guide" aria-pressed="false" title="Guided tour: region by region, then the key path (G); ← → by hand, Space pauses">Tour</button>
    <span id="step-n" aria-live="polite"></span>
  </div>
  <div class="sp"></div>
  <div class="bar" role="toolbar" aria-label="View">
    <button id="out" title="Zoom out (-)" aria-label="Zoom out">−</button>
    <span id="zoom" aria-live="polite">100%</span>
    <button id="in" title="Zoom in (+)" aria-label="Zoom in">+</button>
    <button id="fit" title="Fit to window (0)">Fit</button>
    <button id="theme" class="hide-sm" title="Toggle backdrop" aria-label="Toggle light or dark backdrop">◐</button>
  </div>
  <div class="bar" role="toolbar" aria-label="Export">
    <button id="dl-svg" title="Download SVG">SVG</button>
    <button id="dl-png" class="hide-sm" title="Download PNG (2×)">PNG</button>
    <button id="dl-json" class="hide-sm" title="Download the editable Plota file">.plota.json</button>
    ${editorHref ? `<a class="btn hide-sm" id="edit" href="${esc(editorHref)}" target="_blank" rel="noopener noreferrer" title="Open an editable copy in the Plota editor">Edit ↗</a>` : ''}
  </div>
</header>
<div id="mini" aria-label="Minimap: click or drag to move the view"><div class="wrap"><div class="vp"></div></div></div>
<div id="caption" role="status" aria-live="polite"><b></b><span></span></div>
<script type="application/json" id="plota-source">${scriptJson(doc)}</script>
<script type="application/json" id="plota-flow">${scriptJson(flowGraph(doc))}</script>
<script type="application/json" id="plota-tour">${scriptJson(tourOf(doc, title))}</script>
<script>${RUNTIME}</script>${charts ? `
<div id="tip" role="tooltip"></div>
<script type="application/json" id="plota-charts">${scriptJson(tips)}</script>
<script>${CHART_RUNTIME}</script>
<script>${CHART_MOTION}</script>` : ''}
</body>
</html>
`;
}
