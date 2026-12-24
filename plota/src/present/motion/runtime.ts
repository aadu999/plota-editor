/**
 * Slide transitions as one small, dependency-free browser runtime: the HTML
 * deck embeds it as a script and the editor's presenter runs the same text
 * (`installMotion`), so a morph looks the same in both.
 *
 *   PlotaMotion.run(stage, fromSvg, toSvg, {type, pairs, ms, back})
 *     → { done: Promise<void>, finish(): void }
 *
 * The two slides are cloned into `stage` (an absolutely positioned box over
 * the real slide), the clone of the outgoing slide under the incoming one,
 * each at the screen box the caller gives; the real slides are never touched.
 *
 * - `fade`: the new slide fades in over the old one.
 * - `push`: the new slide pushes the old one out to the left (right going back).
 * - `morph` (PowerPoint Morph): shapes the two slides share (`pairs`, from
 *   `match.ts`) move and resize to their new place; a rounded box's outline,
 *   corner radius, fill, line and opacity interpolate (same path commands:
 *   the numbers tween, in every browser); its text moves with it and
 *   cross-fades when it changed; connectors re-route by resampling both lines
 *   and tweening point by point; shapes only on the new slide fade and grow
 *   in, shapes only on the old one fade out.
 * - reduced motion: no animation at all.
 */
export const MOTION_RUNTIME = String.raw`
(function(){
if(window.PlotaMotion)return;
var NS='http://www.w3.org/2000/svg';
function reduced(){try{return matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){return false;}}
function ease(t){return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;}
function easeOut(t){return 1-Math.pow(1-t,3);}
function clamp(v){return v<0?0:v>1?1:v;}
function seg(t,a,b){return clamp((t-a)/(b-a));}
function lerp(a,b,t){return a+(b-a)*t;}
function ctm(el){return DOMMatrix.fromMatrix(el.getScreenCTM());}
function sel(id){return '"'+String(id).replace(/["\\]/g,'\\$&')+'"';}
function nums(d){return (d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)||[]).map(Number);}
function sig(d){return d.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi,'#').replace(/[\s,]+/g,' ').trim();}
function fill(sigStr,ns){var i=0;return sigStr.replace(/#/g,function(){var v=ns[i++];return (Math.round(v*100)/100).toString();});}
function rgb(c){var m=/rgba?\(([^)]+)\)/.exec(c||'');if(!m)return null;var p=m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);return [p[0],p[1],p[2],p.length>3?p[3]:1];}
function mixc(a,b,t){return 'rgba('+Math.round(lerp(a[0],b[0],t))+','+Math.round(lerp(a[1],b[1],t))+','+Math.round(lerp(a[2],b[2],t))+','+lerp(a[3],b[3],t).toFixed(3)+')';}
// a box in the coordinates of svg root 'root' (user units)
function boxIn(el,root){try{var b=el.getBBox();var m=ctm(root).inverse().multiply(ctm(el));
  var ps=[[b.x,b.y],[b.x+b.width,b.y],[b.x,b.y+b.height],[b.x+b.width,b.y+b.height]].map(function(p){var q=new DOMPoint(p[0],p[1]).matrixTransform(m);return q;});
  var x0=Math.min.apply(0,ps.map(function(p){return p.x;})),y0=Math.min.apply(0,ps.map(function(p){return p.y;}));
  var x1=Math.max.apply(0,ps.map(function(p){return p.x;})),y1=Math.max.apply(0,ps.map(function(p){return p.y;}));
  return {x:x0,y:y0,w:Math.max(.01,x1-x0),h:Math.max(.01,y1-y0)};}catch(e){return null;}}
// the matrix that takes box 'a' onto box 'b' (same coordinates)
function fit(a,b){return new DOMMatrix().translate(b.x,b.y).scale(b.w/a.w,b.h/a.h).translate(-a.x,-a.y);}
function lerpBox(a,b,t){return {x:lerp(a.x,b.x,t),y:lerp(a.y,b.y,t),w:lerp(a.w,b.w,t),h:lerp(a.h,b.h,t)};}
// a mover: el keeps its own transform; M (in root coords) is put in front of it, in its parent's coords
function mover(el,root){var base=el.getAttribute('transform')||'';var par=el.parentNode;
  var P=ctm(root).inverse().multiply(ctm(par)),Pi=P.inverse();
  return function(M){var X=Pi.multiply(M).multiply(P);el.setAttribute('transform','matrix('+[X.a,X.b,X.c,X.d,X.e,X.f].map(function(v){return +v.toFixed(4);}).join(' ')+') '+base);};}
function op(el,v){if(el.__o==null){var c=parseFloat(getComputedStyle(el).opacity);el.__o=isNaN(c)?1:c;}el.style.opacity=String(+(v*el.__o).toFixed(3));}
function bodyOf(g){var c=g.firstElementChild;while(c&&!/^(path|rect|ellipse|circle|polygon|polyline)$/.test(c.tagName))c=c.nextElementSibling;return c;}
function pathPts(p,n){var L=0;try{L=p.getTotalLength();}catch(e){}if(!L)return null;var out=[];for(var i=0;i<=n;i++){var q=p.getPointAtLength(L*i/n);out.push([q.x,q.y]);}return out;}
function ptsD(ps){return 'M'+ps.map(function(p){return p[0].toFixed(1)+' '+p[1].toFixed(1);}).join(' L');}
function index(svg,attr){var m={};[].forEach.call(svg.querySelectorAll('['+attr+']'),function(g){m[g.getAttribute(attr)]=g;});return m;}
function clone(svg,box,stage,bare){var bg=bare?'':svg.style.background;var c=svg.cloneNode(true);c.removeAttribute('id');
  c.style.cssText='position:absolute;left:'+box.left+'px;top:'+box.top+'px;width:'+box.width+'px;height:'+box.height+'px;max-width:none;max-height:none;margin:0;overflow:visible;'+(bg?'background:'+bg:'');
  c.classList.add('pm-clone');stage.appendChild(c);return c;}
function q(id){return '[data-node-id='+sel(id)+'],[data-edge-id='+sel(id)+'],[data-edge-label='+sel(id)+']';}
// what a build has not shown yet is not on the slide
function drop(c,ids){[].forEach.call(c.querySelectorAll('.pb-hide'),function(e){e.remove();});(ids||[]).forEach(function(id){[].forEach.call(c.querySelectorAll(q(id)),function(e){e.remove();});});}
// a ground layer: only the slide's ground (its page, frame, full-page picture), painted once
function groundOnly(c,ids){var keep={};ids.forEach(function(id){keep[id]=1;});
  [].forEach.call(c.querySelectorAll('[data-node-id]'),function(e){if(!keep[e.getAttribute('data-node-id')]&&!e.querySelector('[data-node-id]'))e.remove();});
  [].forEach.call(c.querySelectorAll('[data-edge-id],[data-edge-label]'),function(e){e.remove();});
  [].forEach.call(c.querySelectorAll('svg > g > *:not([data-node-id]):not(rect.bg):not(defs):not(style)'),function(e){e.remove();});}
function noGround(c,ids){[].forEach.call(c.querySelectorAll('rect.bg'),function(e){e.remove();});ids.forEach(function(id){[].forEach.call(c.querySelectorAll('[data-node-id='+sel(id)+']'),function(e){e.remove();});});}
// do the two slides stand on the same ground (the same frame in the same place, the same paint)?
function sameGround(A,B,ga,gb){var pa=ga.map(function(id){return A.querySelector('[data-node-id='+sel(id)+']');}).filter(Boolean),pb=gb.map(function(id){return B.querySelector('[data-node-id='+sel(id)+']');}).filter(Boolean);
  var ra=A.querySelector('rect.bg'),rb=B.querySelector('rect.bg');if(!!ra!==!!rb||(ra&&getComputedStyle(ra).fill!==getComputedStyle(rb).fill))return false;
  if(pa.length!==pb.length)return false;
  for(var i=0;i<pa.length;i++){var x=boxIn(pa[i],B),y=boxIn(pb[i],B);if(!x||!y||Math.abs(x.x-y.x)>1||Math.abs(x.y-y.y)>1||Math.abs(x.w-y.w)>1||Math.abs(x.h-y.h)>1)return false;
    var bx=bodyOf(pa[i]),by=bodyOf(pb[i]);if(bx&&by&&getComputedStyle(bx).fill!==getComputedStyle(by).fill)return false;}
  return true;}
var css=document.createElement('style');css.textContent='.pm-clone{will-change:transform,opacity}.pm-clone [class*="dg-flow"],.pm-clone .pf,.pm-clone [class*="dg-step"],.pm-clone .pstep{display:none!important}.pm-clone *{animation-play-state:paused!important}';
(document.head||document.documentElement).appendChild(css);

function run(stage,from,to,o){
  o=o||{};var type=o.type||'fade',ms=o.ms||(type==='morph'?900:type==='push'?520:420);
  var res,done=new Promise(function(r){res=r;}),raf=0,ended=false,steps=[],cleanup=[],layers=[];
  // a morph keeps the old slide on top: what leaves fades out over the new one, what the two share moves underneath.
  // Layers, each composited on its own: the new slide's ground (painted once), the old ground when it differs
  // (fading as a whole), then the two slides' content without their ground (repainted each frame, but light).
  var A,B,fb=o.fromBox||o.box,tb=o.toBox||o.box;
  if(type==='morph'){var pr=o.pairs||{},ga=pr.groundA||[],gb=pr.groundB||[];
    var GB=clone(to,tb,stage);groundOnly(GB,gb);layers.push(GB);
    B=clone(to,tb,stage,true);A=clone(from,fb,stage,true);drop(B,o.hide);drop(A,o.hideA);
    if((from.style.background||'')!==(to.style.background||'')||!sameGround(A,B,ga,gb)){var GA=clone(from,fb,stage);groundOnly(GA,ga);stage.insertBefore(GA,B);layers.push(GA);
      steps.push(function(t){GA.style.opacity=String(+(1-easeOut(seg(t,0,.55))).toFixed(3));});}
    noGround(A,ga);noGround(B,gb);}
  else{A=clone(from,fb,stage);B=clone(to,tb,stage);drop(B,o.hide);drop(A,o.hideA);}
  layers.push(A,B);
  function end(){if(ended)return;ended=true;cancelAnimationFrame(raf);layers.forEach(function(l){l.remove();});cleanup.forEach(function(f){f();});res();}
  if(reduced()||type==='none'||!ms){end();return {done:done,finish:end};}
  if(type==='fade'){B.style.opacity='0';steps.push(function(t){B.style.opacity=String(+easeOut(t).toFixed(3));});}
  else if(type==='push'){var dir=o.back?-1:1,w=stage.getBoundingClientRect().width||innerWidth;
    steps.push(function(t){var k=ease(t);A.style.transform='translateX('+(-dir*w*k)+'px)';B.style.transform='translateX('+(dir*w*(1-k))+'px)';});}
  else morph(A,B,o,steps);
  var t0=performance.now();
  (function frame(now){var t=Math.min(1,(now-t0)/ms);for(var i=0;i<steps.length;i++)steps[i](t);if(t<1)raf=requestAnimationFrame(frame);else end();})(t0);
  return {done:done,finish:end};
}

function morph(A,B,o,steps){
  var pairs=o.pairs||{nodes:[],edges:[]};if(o.back)pairs={nodes:pairs.nodes.map(function(p){return [p[1],p[0]];}),edges:pairs.edges.map(function(p){return [p[1],p[0]];})};
  var nA=index(A,'data-node-id'),nB=index(B,'data-node-id'),eA=index(A,'data-edge-id'),eB=index(B,'data-edge-id'),lA=index(A,'data-edge-label'),lB=index(B,'data-edge-label');
  var usedA=new Set(),usedB=new Set(),moved=[],movedBy={};
  var dur=function(t){return ease(t);};
  function crossIn(el){op(el,0);steps.push(function(t){op(el,easeOut(seg(t,.25,.85)));});}
  function crossOut(el){steps.push(function(t){op(el,1-easeOut(seg(t,0,.55)));});}
  // the new slide sits underneath with its ground; the old one's ground and chrome fade off the top
  var chrome='svg > g > *:not([data-node-id]):not([data-edge-id]):not([data-edge-label]):not(rect.bg)';
  [].forEach.call(A.querySelectorAll(chrome),function(el){crossOut(el);});
  [].forEach.call(B.querySelectorAll(chrome),function(el){crossIn(el);});
  // ── shapes both slides have
  pairs.nodes.forEach(function(p){var ga=nA[p[0]],gb=nB[p[1]];if(!ga||!gb)return;usedA.add(p[0]);usedB.add(p[1]);
    var ba=boxIn(ga,B),bb=boxIn(gb,B);if(!ba||!bb)return;moved.push({to:bb,from:ba});movedBy[p[1]]={to:bb,from:ba};
    var pa=bodyOf(ga),pb=bodyOf(gb),okBody=false;
    if(pa&&pb&&pa.tagName==='path'&&pb.tagName==='path'){var da=pa.getAttribute('d')||'',db=pb.getAttribute('d')||'';
      var ma=ctm(A).inverse().multiply(ctm(pa)),mb=ctm(B).inverse().multiply(ctm(pb));
      if(sig(da)===sig(db)&&Math.abs(ma.a-mb.a)<1e-3&&Math.abs(ma.d-mb.d)<1e-3&&!ma.b&&!mb.b&&!ma.c&&!mb.c){
        // same outline commands: tween the numbers (position, size, corner radius), and the paint
        var xa=nums(da),xb=nums(db),s=sig(db),sa=getComputedStyle(pa),sb=getComputedStyle(pb);
        var dx=ma.e-mb.e,dy=ma.f-mb.f;
        var fa=rgb(sa.fill),fb=rgb(sb.fill),ka=rgb(sa.stroke),kb=rgb(sb.stroke),wa=parseFloat(sa.strokeWidth)||0,wb=parseFloat(sb.strokeWidth)||0,oa=+sa.opacity,ob=+sb.opacity;
        // a number is an x or a y by its place in the command; an arc's radii and flags never move
        var role=[],first=true;s.replace(/([MLHVACSQTZ])([^MLHVACSQTZ]*)/gi,function(_,c,args){var n=(args.match(/#/g)||[]).length;var C=c.toUpperCase(),rel=c!==C&&!first;first=false;
          for(var i=0;i<n;i++){var r=rel?'k':C==='H'?'x':C==='V'?'y':C==='A'?(i%7===5?'x':i%7===6?'y':'k'):(i%2?'y':'x');role.push(r);}return _;});
        var xa2=xa.map(function(v,i){return role[i]==='x'?v+dx:role[i]==='y'?v+dy:v;});
        ga.style.visibility='hidden';
        steps.push(function(t){var k=dur(t);pb.setAttribute('d',fill(s,xb.map(function(v,i){return lerp(xa2[i],v,k);})));
          if(fa&&fb)pb.style.fill=mixc(fa,fb,k);if(ka&&kb)pb.style.stroke=mixc(ka,kb,k);if(wa!==wb)pb.style.strokeWidth=lerp(wa,wb,k);if(oa!==ob)pb.style.opacity=String(lerp(oa,ob,k));
          if(t>=1)pb.setAttribute('d',db);});
        okBody=true;}}
    if(!okBody&&pb){// different outlines: each moves onto the other's box and they cross-fade
      var mb2=mover(pb,B),bpb=boxIn(pb,B)||bb,bpa=pa?boxIn(pa,B):ba;
      op(pb,0);steps.push(function(t){var k=dur(t),cur=lerpBox(bpa||ba,bpb,k);mb2(fit(bpb,cur));op(pb,easeOut(seg(t,.1,.7)));});
      if(pa){var ma2=mover(pa,A),bpa2=bpa;var Am=ctm(A).inverse().multiply(ctm(B));
        // pa lives in A; its boxes are in B's coordinates: carry the matrix back into A
        steps.push(function(t){var k=dur(t),cur=lerpBox(bpa2,bpb,k);ma2(Am.multiply(fit(bpa2,cur)).multiply(Am.inverse()));op(pa,1-easeOut(seg(t,.3,.9)));});}}
    // what the shape holds (text, icons): moves with it; text that changed cross-fades
    var kidsA=[].filter.call(ga.children,function(c){return c!==pa;}),kidsB=[].filter.call(gb.children,function(c){return c!==pb;});
    if(!okBody&&!pa)kidsA=[].slice.call(ga.children);
    var Am2=ctm(A).inverse().multiply(ctm(B));
    kidsB.forEach(function(cb,i){var ca=kidsA.filter(function(x){return x.tagName===cb.tagName;})[0];
      var boxB=boxIn(cb,B);if(!boxB)return;
      if(ca){kidsA.splice(kidsA.indexOf(ca),1);}
      var boxA=ca?boxIn(ca,B):null;
      if(!boxA){// nothing like it on the old shape: ride along from the old box
        var rel={x:ba.x+(boxB.x-bb.x)*ba.w/bb.w,y:ba.y+(boxB.y-bb.y)*ba.h/bb.h,w:boxB.w*ba.w/bb.w,h:boxB.h*ba.h/bb.h};boxA=rel;}
      var same=ca&&cb.tagName==='text'&&ca.textContent===cb.textContent;
      var text=cb.tagName==='text';
      // text keeps its size unless the font changed: it moves by its anchor, and scales by height
      var a0=text?{x:boxA.x,y:boxA.y,w:boxA.w,h:boxA.h}:boxA;
      var mvB=mover(cb,B);
      var target=function(k){if(!text)return lerpBox(a0,boxB,k);var h=lerp(a0.h,boxB.h,k),sc=h/boxB.h;return {x:lerp(a0.x,boxB.x,k),y:lerp(a0.y,boxB.y,k),w:boxB.w*sc,h:h};};
      if(!same)op(cb,0);
      steps.push(function(t){var k=dur(t);mvB(fit(boxB,target(k)));if(!same)op(cb,easeOut(seg(t,.35,.9)));if(t>=1&&cb.getAttribute)cb.removeAttribute('transform');});
      if(ca&&!same){ga.style.visibility='visible';var mvA=mover(ca,A),boxA2=boxA;
        var tgtA=function(k){if(!text)return lerpBox(boxA2,boxB,k);var h=lerp(boxA2.h,boxB.h,k),sc=h/boxA2.h;return {x:lerp(boxA2.x,boxB.x,k),y:lerp(boxA2.y,boxB.y,k),w:boxA2.w*sc,h:h};};
        steps.push(function(t){var k=dur(t);mvA(Am2.multiply(fit(boxA2,tgtA(k))).multiply(Am2.inverse()));op(ca,1-easeOut(seg(t,0,.45)));});}
      else if(ca)op(ca,0);
    });
    kidsA.forEach(function(ca){crossOut(ca);});
    if(okBody&&kidsA.length)ga.style.visibility='visible';
    if(okBody&&pa)op(pa,0);
    if(!okBody&&!pa)ga.style.visibility='visible';
  });
  // ── connectors both slides have: the line re-routes
  pairs.edges.forEach(function(p){var ea=eA[p[0]],eb=eB[p[1]];if(!ea||!eb)return;usedA.add('e:'+p[0]);usedB.add('e:'+p[1]);
    var la=ea.querySelector('path'),lb=eb.querySelector('path');if(!la||!lb)return;
    var Ma=ctm(B).inverse().multiply(ctm(la)),Mb=ctm(B).inverse().multiply(ctm(lb));
    var pa=pathPts(la,48),pb=pathPts(lb,48),db=lb.getAttribute('d');if(!pa||!pb)return;
    pa=pa.map(function(q){var r=new DOMPoint(q[0],q[1]).matrixTransform(Ma);return [r.x,r.y];});
    var Mi=Mb.inverse();pa=pa.map(function(q){var r=new DOMPoint(q[0],q[1]).matrixTransform(Mi);return [r.x,r.y];});
    ea.style.visibility='hidden';
    steps.push(function(t){var k=dur(t);if(t>=1){lb.setAttribute('d',db);return;}lb.setAttribute('d',ptsD(pb.map(function(q,i){return [lerp(pa[i][0],q[0],k),lerp(pa[i][1],q[1],k)];})));});
    var xa=lA[p[0]],xb=lB[p[1]];if(xa&&xb){usedA.add('l:'+p[0]);usedB.add('l:'+p[1]);var ba=boxIn(xa,B),bb=boxIn(xb,B);
      if(ba&&bb){var same=xa.textContent===xb.textContent,mv=mover(xb,B);if(!same)op(xb,0);
        steps.push(function(t){var k=dur(t);mv(fit(bb,{x:lerp(ba.x,bb.x,k),y:lerp(ba.y,bb.y,k),w:bb.w,h:bb.h}));if(!same)op(xb,easeOut(seg(t,.4,.9)));if(t>=1)xb.removeAttribute('transform');});
        if(same)xa.style.visibility='hidden';else crossOut(xa);}}
  });
  // ── shapes and connectors only one slide has
  Object.keys(nB).forEach(function(id){if(usedB.has(id))return;var g=nB[id];if(g.parentNode.closest&&g.parentNode.closest('[data-node-id]')&&usedB.has(g.parentNode.closest('[data-node-id]').getAttribute('data-node-id')))return;
    var b=boxIn(g,B);var mv=b?mover(g,B):null;op(g,0);
    // new words on a shape that moves (a card's new subtitle) ride along with it
    var host=null;if(b)moved.forEach(function(m){if(b.x>=m.to.x-2&&b.y>=m.to.y-2&&b.x+b.w<=m.to.x+m.to.w+2&&b.y+b.h<=m.to.y+m.to.h+2&&(!host||m.to.w*m.to.h<host.to.w*host.to.h))host=m;});
    steps.push(function(t){var k=easeOut(seg(t,host?.45:.3,1));op(g,k);
      if(mv&&host){var cur=lerpBox(host.from,host.to,dur(t));mv(new DOMMatrix().translate(cur.x-host.to.x+(b.x-host.to.x)*(cur.w/host.to.w-1),cur.y-host.to.y+(b.y-host.to.y)*(cur.h/host.to.h-1)));}
      else if(mv){var s=.92+.08*k,cx=b.x+b.w/2,cy=b.y+b.h/2;mv(new DOMMatrix().translate(cx,cy).scale(s,s).translate(-cx,-cy));}
      if(t>=1&&mv)g.removeAttribute('transform');});});
  Object.keys(nA).forEach(function(id){if(!usedA.has(id))crossOut(nA[id]);});
  // a connector only the new slide has: it rides with the shapes it joins (each end follows its shape's
  // move and resize) and draws itself on from its source once they are nearly there; its arrowhead
  // appears when the line arrives
  var ends=pairs.ends||{},BM=ctm(B).inverse();
  function endMove(m,P,k){if(!m)return [0,0];var cur=lerpBox(m.from,m.to,k),X=fit(m.to,cur),r=new DOMPoint(P[0],P[1]).matrixTransform(X);return [r.x-P[0],r.y-P[1]];}
  Object.keys(eB).forEach(function(id){if(usedB.has('e:'+id))return;var eb=eB[id],lb=eb.querySelector('path'),en=ends[id];
    if(!lb||!en){crossIn(eb);return;}
    var M=BM.multiply(ctm(lb)),Mi=M.inverse(),N=40,raw=pathPts(lb,N);if(!raw){crossIn(eb);return;}
    var P=raw.map(function(p){var r=new DOMPoint(p[0],p[1]).matrixTransform(M);return [r.x,r.y];});
    var mf=movedBy[en[0]],mt=movedBy[en[1]],moving=!!(mf||mt),d0=lb.getAttribute('d'),cs=getComputedStyle(lb);
    var dashed=cs.strokeDasharray&&cs.strokeDasharray!=='none',me=lb.style.markerEnd,ms0=lb.style.markerStart;
    var t0=moving?.32:.45,t1=moving?.92:1,lbl=lB[id];if(lbl)usedB.add('l:'+id);
    var mvL=lbl?mover(lbl,B):null;if(lbl)op(lbl,0);
    op(eb,0);if(!dashed){lb.setAttribute('pathLength','1');lb.style.strokeDasharray='1 1';lb.style.strokeDashoffset='1';lb.style.markerEnd='none';lb.style.markerStart='none';}
    steps.push(function(t){var k=dur(t),dF=endMove(mf,P[0],k),dT=endMove(mt,P[N],k);
      if(t>=1){lb.setAttribute('d',d0);lb.removeAttribute('pathLength');lb.style.strokeDasharray='';lb.style.strokeDashoffset='';lb.style.markerEnd=me;lb.style.markerStart=ms0;op(eb,1);if(lbl){op(lbl,1);lbl.removeAttribute('transform');}return;}
      if(moving)lb.setAttribute('d',ptsD(P.map(function(p,i){var s=i/N,w=s*s*(3-2*s),x=p[0]+(1-w)*dF[0]+w*dT[0],y=p[1]+(1-w)*dF[1]+w*dT[1];var r=new DOMPoint(x,y).matrixTransform(Mi);return [r.x,r.y];})));
      var g=easeOut(seg(t,t0,t1));op(eb,seg(t,t0,t0+.06));
      if(!dashed){lb.style.strokeDashoffset=String(+(1-g).toFixed(4));if(g>.97){lb.style.markerEnd=me;lb.style.markerStart=ms0;}}
      if(lbl){op(lbl,easeOut(seg(t,Math.max(t0,.7),1)));if(moving)mvL(new DOMMatrix().translate((dF[0]+dT[0])/2,(dF[1]+dT[1])/2));}});});
  // what only the old slide joined leaves at once: its shapes are already on their way
  Object.keys(eA).forEach(function(id){if(!usedA.has('e:'+id)){var el=eA[id];steps.push(function(t){op(el,1-easeOut(seg(t,0,.28)));});}});
  Object.keys(lB).forEach(function(id){if(!usedB.has('l:'+id))crossIn(lB[id]);});
  Object.keys(lA).forEach(function(id){if(!usedA.has('l:'+id)){var el=lA[id];steps.push(function(t){op(el,1-easeOut(seg(t,0,.28)));});}});
}
window.PlotaMotion={run:run,reduced:reduced};
})();
`;

/** Install the runtime in this window (the editor's presenter); a no-op the second time. */
export function installMotion(): void {
  const w = window as unknown as { PlotaMotion?: unknown };
  if (w.PlotaMotion) return;
  // the same text the HTML deck embeds: one implementation, two places
  new Function(MOTION_RUNTIME)();
}

export interface MotionPairs {
  nodes: [string, string][]; edges: [string, string][];
  /** every connector of the incoming slide: its two ends (shape ids), so a new one tracks the shapes it joins */
  ends?: Record<string, [string, string]>;
  /** the two slides' ground (frame, scrim, full-page picture): painted once, under the morph */
  groundA?: string[]; groundB?: string[];
}
export interface MotionBox { left: number; top: number; width: number; height: number }
export interface MotionRun { done: Promise<void>; finish(): void }

/** Typed access to `window.PlotaMotion.run`. */
export function runMotion(stage: HTMLElement, from: SVGSVGElement, to: SVGSVGElement, o: {
  type: 'none' | 'fade' | 'push' | 'morph'; pairs?: MotionPairs; ms?: number; back?: boolean;
  box?: MotionBox; fromBox?: MotionBox; toBox?: MotionBox;
  /** shapes and connectors (ids) not on the slides yet: builds the slide has not told */
  hide?: string[]; hideA?: string[];
}): MotionRun {
  installMotion();
  const pm = (window as unknown as { PlotaMotion: { run(...a: unknown[]): MotionRun } }).PlotaMotion;
  return pm.run(stage, from, to, o);
}
