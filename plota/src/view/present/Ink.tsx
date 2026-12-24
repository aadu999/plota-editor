/**
 * Pointing at a slide: a laser dot with a short fading trail (L), and a
 * highlighter whose strokes stay until the slide changes or E is pressed (H).
 * One full-screen canvas over the slide; it takes the pointer only while a
 * tool is on, so the slide is never edited.
 */
import { useEffect, useRef } from 'react';
import type { JSX } from 'react';

export type InkMode = 'off' | 'laser' | 'pen';

export default function Ink({ mode, clear }: { mode: InkMode; clear: number }): JSX.Element | null {
  const ref = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<{ x: number; y: number }[][]>([]);
  const trail = useRef<{ x: number; y: number; t: number }[]>([]);

  useEffect(() => { strokes.current = []; trail.current = []; }, [clear]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;
    let raf = 0;
    let drawing: { x: number; y: number }[] | null = null;
    const size = () => {
      const dpr = window.devicePixelRatio || 1;
      c.width = innerWidth * dpr; c.height = innerHeight * dpr;
      c.style.width = `${innerWidth}px`; c.style.height = `${innerHeight}px`;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const paint = () => {
      g.clearRect(0, 0, c.width, c.height);
      g.lineCap = 'round'; g.lineJoin = 'round';
      for (const s of strokes.current) {
        if (s.length < 2) continue;
        g.strokeStyle = 'rgba(250, 204, 21, 0.42)'; g.lineWidth = 16;
        g.beginPath(); g.moveTo(s[0].x, s[0].y);
        for (const p of s.slice(1)) g.lineTo(p.x, p.y);
        g.stroke();
      }
      const now = performance.now();
      trail.current = trail.current.filter((p) => now - p.t < 260);
      if (mode === 'laser' && trail.current.length) {
        const pts = trail.current;
        for (let i = 1; i < pts.length; i++) {
          const k = 1 - (now - pts[i].t) / 260;
          g.strokeStyle = `rgba(239, 68, 68, ${(0.55 * k).toFixed(3)})`; g.lineWidth = 2 + 6 * k;
          g.beginPath(); g.moveTo(pts[i - 1].x, pts[i - 1].y); g.lineTo(pts[i].x, pts[i].y); g.stroke();
        }
        const p = pts[pts.length - 1];
        const glow = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, 16);
        glow.addColorStop(0, 'rgba(255, 90, 90, 0.95)'); glow.addColorStop(0.35, 'rgba(239, 68, 68, 0.55)'); glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
        g.fillStyle = glow; g.beginPath(); g.arc(p.x, p.y, 16, 0, Math.PI * 2); g.fill();
      }
      raf = requestAnimationFrame(paint);
    };
    raf = requestAnimationFrame(paint);
    const move = (e: PointerEvent) => {
      if (mode === 'laser') trail.current.push({ x: e.clientX, y: e.clientY, t: performance.now() });
      if (drawing) drawing.push({ x: e.clientX, y: e.clientY });
    };
    const down = (e: PointerEvent) => {
      if (mode !== 'pen') return;
      drawing = [{ x: e.clientX, y: e.clientY }];
      strokes.current.push(drawing);
      c.setPointerCapture(e.pointerId);
    };
    const up = () => { drawing = null; };
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointerup', up);
    window.addEventListener('resize', size);
    return () => {
      cancelAnimationFrame(raf);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointerup', up);
      window.removeEventListener('resize', size);
    };
  }, [mode]);

  return <canvas ref={ref} className={'pres-ink' + (mode !== 'off' ? ` on ${mode}` : '')} aria-hidden="true" />;
}
