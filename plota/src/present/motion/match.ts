/**
 * Which shapes two slides share, for a morph (PowerPoint Morph's matching, done
 * the way a person reads two slides):
 *
 *   1. the same explicit `meta.morphId` (an author's promise: always a pair;
 *      two different ids never pair);
 *   2. the same words: a card titled "Gateway" on both slides, wherever it is;
 *   3. the same id when ids mean something (a Mermaid `api` on both pages;
 *      a deck's positional `n12` does not count);
 *   4. otherwise the best match by kind, place and size: a title in the same
 *      spot with new words, an unlabelled frame that moved a little.
 *
 * Every shape pairs at most once (best score first). Connectors pair when both
 * their ends did (ends read as the flow reads them, so a deck arrow pinned to
 * invisible anchors pairs by the cards it joins).
 *
 * Pure and DOM-free: the presenter, the HTML deck and the .pptx writer (which
 * names each pair `!!…` so PowerPoint's own Morph pairs them) share it.
 */
import type { DNode, Doc, ID } from '../../engine/types';
import { flowEnds, isAnchorNode, shapeLabel } from '../../style/edgeFlow.ts';
import type { MotionPairs } from './runtime.ts';

export type { MotionPairs };

type Slide = Pick<Doc, 'nodes' | 'edges' | 'order'> & { width?: number; height?: number };

/** A deck's or a generator's positional id says nothing about what the shape is. */
const POSITIONAL = /^(?:n|e|t_n|t_e|node|edge|shape)?_?\d+$/i;
const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * What a shape is called, for pairing: its own words, else the first line laid
 * over it (a deck card's title, not its subtitle, which may change), else the
 * tag sitting on its top edge (a deck zone's name chip).
 */
function nameOf(d: Slide, n: DNode, all: DNode[]): string {
  const own = shapeLabel(d, n.id).split(' · ')[0];
  if (own) return own;
  const tag = all.find((t) => t !== n && (t.text ?? '').trim() && t.h <= 40 && t.w < n.w
    && t.x >= n.x - 4 && t.x + t.w <= n.x + n.w + 4 && Math.abs(t.y + t.h / 2 - n.y) <= 24);
  return tag ? shapeLabel(d, tag.id) : '';
}

/**
 * A slide as the matcher reads it, small enough to travel in the HTML deck
 * (which pairs any two slides when the presenter jumps):
 * `s`: [id, key (its words, normalised), morph id or 0, kind, x, y, w, h,
 * holds text 0/1, positional id 0/1] per shape; `e`: [id, from, to] per
 * connector (ends as the flow reads them); `g`: the slide's ground (its frame,
 * scrim, full-page picture), painted once under a morph rather than tweened.
 */
export interface SlideDesc {
  w: number; h: number;
  s: [string, string, string | 0, string, number, number, number, number, 0 | 1, 0 | 1][];
  e: [string, string, string][];
  g: string[];
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

export function slideDesc(d: Slide): SlideDesc {
  const all = Object.values(d.nodes).filter((n) => !n.hidden);
  const s: SlideDesc['s'] = [];
  const g: string[] = [];
  const W = d.width ?? 1400, H = d.height ?? 840;
  for (const n of all) {
    const role = (n.meta as { role?: unknown } | undefined)?.role;
    if (role === 'slide-frame' || role === 'slide-scrim' || (n.locked && n.kind === 'image' && n.w * n.h >= W * H * 0.8)) g.push(n.id);
    if (isAnchorNode(n) || n.kind === 'lifeline' || n.kind === 'activation') continue;
    const morph = (n.meta as { morphId?: unknown } | undefined)?.morphId;
    s.push([n.id, norm(nameOf(d, n, all)), typeof morph === 'string' && morph ? morph : 0, n.kind,
      r1(n.x), r1(n.y), r1(n.w), r1(n.h), (n.text ?? '').trim() ? 1 : 0, POSITIONAL.test(n.id) ? 1 : 0]);
  }
  const e: SlideDesc['e'] = [];
  for (const x of Object.values(d.edges)) {
    if (x.hidden) continue;
    const f = flowEnds(d, x);
    e.push([x.id, f.from ?? '', f.to ?? '']);
  }
  return { w: W, h: H, s, e, g };
}

/**
 * The pairing itself, as plain browser JavaScript, so the HTML deck runs the
 * very same rules (on any two slides) as the presenter and the .pptx writer.
 *
 *   plotaPair(descA, descB) → {nodes:[[a,b]…], edges:[[a,b]…], ends:{edgeOnB:[from,to]}, groundA, groundB}
 */
export const PAIR_JS = String.raw`
function plotaPair(a,b){
var diag=Math.hypot(b.w||1400,b.h||840)||1;
function words(s){var o={},n=0;s.split(' ').forEach(function(w){if(w.length>1&&!o[w]){o[w]=1;n++;}});return {o:o,n:n};}
function sh(r){return {id:r[0],key:r[1],morph:r[2]||'',kind:r[3],x:r[4],y:r[5],w:r[6],h:r[7],text:!!r[8],pos:!!r[9],cx:r[4]+r[6]/2,cy:r[5]+r[7]/2,area:Math.max(1,r[6]*r[7])};}
function overlap(p,q){var x=Math.max(0,Math.min(p.x+p.w,q.x+q.w)-Math.max(p.x,q.x)),y=Math.max(0,Math.min(p.y+p.h,q.y+q.h)-Math.max(p.y,q.y)),i=x*y;return i/Math.max(1,p.w*p.h+q.w*q.h-i);}
function jac(p,q){var P=words(p),Q=words(q);if(!P.n||!Q.n)return 0;var n=0;for(var w in P.o)if(Q.o[w])n++;return n/(P.n+Q.n-n);}
function score(p,q){
  if(p.morph&&q.morph)return p.morph===q.morph?1000:-1;
  if(p.text!==q.text)return -1;
  var same=p.kind===q.kind,dist=Math.hypot(p.cx-q.cx,p.cy-q.cy)/diag,size=Math.abs(Math.log(p.area/q.area)),s;
  if(p.key&&p.key===q.key)s=100;
  else if(p.id===q.id&&same&&!p.pos)s=60;
  else if(p.key&&q.key){var j=jac(p.key,q.key);if(j>=.5)s=30+30*j;else if(same&&overlap(p,q)>.55)s=18;else return -1;}
  else if(!p.key&&!q.key){if(!same)return -1;var iou=overlap(p,q);if(iou>.3)s=16+10*iou;else if(dist<.12&&size<.5)s=12;else return -1;}
  else return -1;
  if(!same)s-=8;
  return s-dist*20-size*3;}
var A=a.s.map(sh),B=b.s.map(sh),c=[],i,j;
function keys(x){var k=[];if(x.morph)k.push('m:'+x.morph);if(x.key)k.push('k:'+x.key);if(!x.pos)k.push('i:'+x.id);return k;}
if(A.length*B.length>160000){var by={};
  B.forEach(function(x,j){keys(x).forEach(function(k){(by[k]=by[k]||[]).push(j);});});
  A.forEach(function(x,i){keys(x).forEach(function(k){(by[k]||[]).forEach(function(j){var v=score(x,B[j]);if(v>10)c.push([v,i,j]);});});});}
else for(i=0;i<A.length;i++)for(j=0;j<B.length;j++){var v=score(A[i],B[j]);if(v>10)c.push([v,i,j]);}
c.sort(function(x,y){return y[0]-x[0]||x[1]-y[1]||x[2]-y[2];});
var ua={},ub={},nodes=[],toB={};
c.forEach(function(x){if(ua[x[1]]||ub[x[2]])return;ua[x[1]]=1;ub[x[2]]=1;nodes.push([A[x[1]].id,B[x[2]].id]);toB[A[x[1]].id]=B[x[2]].id;});
var bBy={},ends={};
b.e.forEach(function(e){ends[e[0]]=[e[1],e[2]];if(!e[1]||!e[2])return;var k=e[1]+'>'+e[2];(bBy[k]=bBy[k]||[]).push(e[0]);});
var used={},edges=[];
a.e.forEach(function(e){var bf=e[1]&&toB[e[1]],bt=e[2]&&toB[e[2]];if(!bf||!bt)return;
  var list=(bBy[bf+'>'+bt]||[]).filter(function(id){return !used[id];});var pick=list.indexOf(e[0])>=0?e[0]:list[0];
  if(pick){used[pick]=1;edges.push([e[0],pick]);}});
return {nodes:nodes,edges:edges,ends:ends,groundA:a.g||[],groundB:b.g||[]};
}`;

type PairFn = (a: SlideDesc, b: SlideDesc) => MotionPairs;
let pairFn: PairFn | null = null;

/** Pair two slide descriptions with the shared rules (`PAIR_JS`). */
export function pairDescs(a: SlideDesc, b: SlideDesc): MotionPairs {
  pairFn ??= new Function(`${PAIR_JS}\nreturn plotaPair;`)() as PairFn;
  return pairFn(a, b);
}

/** The shapes and connectors slide `a` and slide `b` share, as `[idOnA, idOnB]` pairs (and what the runtime needs besides). */
export function matchSlides(a: Slide, b: Slide): MotionPairs {
  return pairDescs(slideDesc(a), slideDesc(b));
}

/**
 * PowerPoint names for the shapes each morph slide shares with the slide
 * before: both ends of a pair get the same `!!name` (PowerPoint Morph pairs
 * `!!` names first), a chain across several slides keeps one name.
 */
export function morphNames(slides: Slide[], morphInto: boolean[]): Map<ID, string>[] {
  const names = slides.map(() => new Map<ID, string>());
  let k = 0;
  for (let i = 1; i < slides.length; i++) {
    if (!morphInto[i]) continue;
    const m = matchSlides(slides[i - 1], slides[i]);
    for (const [a, b] of m.nodes) {
      let name = names[i - 1].get(a);
      if (!name) {
        const prev = slides[i - 1];
        const label = nameOf(prev, prev.nodes[a], Object.values(prev.nodes)).replace(/[^\p{L}\p{N} ]+/gu, '').trim().slice(0, 28) || 'shape';
        name = `!!${label} ${++k}`;
        names[i - 1].set(a, name);
      }
      if (!names[i].has(b)) names[i].set(b, name);
    }
    for (const [a, b] of m.edges) {
      let name = names[i - 1].get(a);
      if (!name) { name = `!!link ${++k}`; names[i - 1].set(a, name); }
      if (!names[i].has(b)) names[i].set(b, name);
    }
  }
  return names;
}
