/**
 * Image import + background removal.
 *
 * Three pieces live here:
 *   `ImageTools`      — the left-panel tab (drop zone, file picker, URL fetch)
 *   `ImageIntake`     — an invisible, always-mounted listener for paste and for
 *                       files dropped straight onto the canvas
 *   `BackgroundTools` — the Inspector block shown for a selected image node
 *
 * Nothing here touches the canvas component: drop coordinates are derived from
 * the rendered SVG's box plus the store's viewport, and every document change
 * goes through `store.mutate`, so imports and mattes are single undo steps.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { DNode, ID, Vec } from '../engine/types';
import { useEditor } from '../engine/store';
import { useUI } from './uiState';
import { Icon } from './icons';
import { Button, Empty, Progress, SelectInput } from './bits';
import {
  fitBox, importBlob, importURL, imageSrc, originalSrc, placeImageNode,
  replaceNodeImage, restoreOriginal, MAX_EDGE,
} from '../assets/images';
import type { LoadedImage } from '../assets/images';
import { DEFAULT_TOLERANCE, aiAvailable, aiMatte, floodRemove } from '../assets/bgremove';
import { importFilesUI } from './exporters';
import { pickLogoForCanvas, adoptNodeAsSessionLogo } from '../branding/canvasLogo';

const ACCEPT = 'image/png,image/jpeg,image/svg+xml,image/webp,image/gif';
// e2e smoke-test hook, mirroring the `__editor` handle the store exposes.
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__imageTest = {
    async place(src: string) {
      const res = await fetch(src);
      const id = placeImageNode(await importBlob(await res.blob(), 'test.png'));
      return { id, node: useEditor.getState().doc.nodes[id] };
    },
    async removeBg(id: ID, tolerance = DEFAULT_TOLERANCE) {
      const st = useEditor.getState();
      const n = st.doc.nodes[id];
      const src = imageSrc(st.doc, n);
      if (!src) throw new Error('no image');
      const r = await floodRemove(src, { tolerance });
      replaceNodeImage(id, r.src, r.w, r.h, 'Remove background', src);
      return { removed: r.removed, w: r.w, h: r.h };
    },
    restore: restoreOriginal,
  };
}
const OK_TYPE = /^image\/(png|jpeg|jpg|svg\+xml|webp|gif|avif)$/i;

// ───────────────────────────────────────────────── shared intake
/** Document-space point under a pointer event, read off the live SVG box. */
function pointerToDoc(e: { clientX: number; clientY: number }): Vec | undefined {
  const svg = document.querySelector('.dg-svg');
  if (!svg) return undefined;
  const r = svg.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return undefined;
  const { view } = useEditor.getState();
  return { x: (e.clientX - r.left - view.x) / view.zoom, y: (e.clientY - r.top - view.y) / view.zoom };
}

async function importFiles(files: File[], at?: Vec): Promise<{ ok: number; bad: string[] }> {
  const notify = useUI.getState().notify;
  const select = useEditor.getState().select;
  const bad: string[] = [];
  const ids: ID[] = [];
  let i = 0;
  for (const f of files) {
    if (!OK_TYPE.test(f.type)) { bad.push(f.name || 'file'); continue; }
    try {
      const img = await importBlob(f, f.name || 'image');
      ids.push(placeImageNode(img, { at, index: i++ }));
    } catch (err) {
      bad.push(`${f.name}: ${(err as Error).message}`);
    }
  }
  if (ids.length) {
    select({ nodes: ids, edges: [] });
    notify(ids.length === 1 ? 'Image added.' : `${ids.length} images added.`);
  }
  return { ok: ids.length, bad };
}

/**
 * Always-mounted: Ctrl/⌘-V of an image anywhere, and files dropped straight on
 * the canvas. The canvas's own drop handler ignores file payloads, so this
 * listens on the document and only acts when there are files.
 */
export function ImageIntake(): null {
  const notify = useUI((s) => s.notify);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const it of items) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f && OK_TYPE.test(f.type)) files.push(f);
        }
      }
      if (!files.length) return;
      e.preventDefault();
      void importFiles(files).then(({ bad }) => {
        if (bad.length) notify('Could not paste: ' + bad.join(', '));
      });
    };

    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes('Files');

    // affordance: the canvas grows a dashed "drop to import" plate while a
    // file is over the window
    const marker = (on: boolean) => document.body.classList.toggle('file-drag', on);

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      marker(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) marker(false);
    };

    /**
     * Drops carry anything the Import button accepts, not just images:
     * `importFilesUI` places bitmaps and routes diagram files (draw.io, SVG,
     * Mermaid, PlantUML, Lucid HTML, Plota JSON) through the paste readers.
     */
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const files = Array.from(e.dataTransfer!.files);
      marker(false);
      if (!files.length) return;
      e.preventDefault();
      void importFilesUI(files, pointerToDoc(e));
    };

    document.addEventListener('paste', onPaste);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      marker(false);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, [notify]);

  return null;
}

// ───────────────────────────────────────────────── left panel
export default function ImageTools(): JSX.Element {
  const notify = useUI((s) => s.notify);
  const sel = useEditor((s) => s.sel.nodes);
  const doc = useEditor((s) => s.doc);
  const fileRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const imageNode = useMemo(() => {
    const n = sel.length === 1 ? doc.nodes[sel[0]] : undefined;
    return n?.image ? n : undefined;
  }, [sel, doc.nodes]);

  const pick = async (files: FileList | null, at?: Vec) => {
    if (!files?.length) return;
    setErr(null);
    setBusy(true);
    const { bad } = await importFiles(Array.from(files), at);
    setBusy(false);
    if (bad.length) setErr('Skipped: ' + bad.join(', '));
  };

  const fetchURL = async () => {
    const u = url.trim();
    if (!u) return;
    setErr(null);
    setBusy(true);
    try {
      const img: LoadedImage = await importURL(u);
      const id = placeImageNode(img);
      useEditor.getState().select({ nodes: [id], edges: [] });
      notify('Image added from URL.');
      setUrl('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="palette">
      <div className="panel-scroll img-tools">
        <section className="sect" style={{ padding: '8px 10px' }}>
          <div className="sect-h" style={{ marginBottom: 6 }}>
            <span className="sect-t" style={{ cursor: 'default' }}>Add an image</span>
          </div>
          <div
            className={'dropzone' + (over ? ' over' : '')}
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault(); e.stopPropagation(); setOver(false);
              void pick(e.dataTransfer.files);
            }}
            onClick={() => fileRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileRef.current?.click(); }}
          >
            <Icon name="upload" size={20} />
            <strong>Drop images here</strong>
            <span>or click to browse — PNG, JPG, SVG, WebP</span>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPT}
              multiple
              hidden
              onChange={(e) => { void pick(e.target.files); e.target.value = ''; }}
            />
          </div>
          <p className="hint">
            You can also drop files straight onto the canvas, or paste one with {'⌘'}/Ctrl+V.
            Anything wider than {MAX_EDGE} px is downscaled so the document stays small.
          </p>
        </section>

        <section className="sect" style={{ padding: '8px 10px' }}>
          <div className="sect-h" style={{ marginBottom: 4 }}>
            <span className="sect-t" style={{ cursor: 'default' }}>Logos</span>
          </div>
          <p className="hint">
            A logo is just an image node — drop it above, paste it, or drag the file onto
            the canvas. These two shortcuts say so out loud.
          </p>
          <div className="row-btns">
            <Button
              small
              onClick={() => {
                void pickLogoForCanvas()
                  .then((id) => { if (id) notify('Logo placed on the canvas.'); })
                  .catch((e) => setErr((e as Error).message));
              }}
              title="Pick an SVG or PNG and drop it on the canvas"
            >
              Place a logo…
            </Button>
            <Button
              small
              disabled={!imageNode}
              title={imageNode
                ? 'Use this picture as the session branding logo, on every diagram'
                : 'Select an image node first'}
              onClick={() => {
                if (!imageNode) return;
                notify(adoptNodeAsSessionLogo(doc, imageNode)
                  ? 'Session logo set — see the Branding panel.'
                  : 'That node has no picture attached.');
              }}
            >
              Use as session logo
            </Button>
          </div>
        </section>

        <section className="sect" style={{ padding: '8px 10px' }}>
          <div className="sect-h" style={{ marginBottom: 6 }}>
            <span className="sect-t" style={{ cursor: 'default' }}>From the web</span>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <div className="panel-search inline" style={{ flex: 1, margin: 0 }}>
              <Icon name="download" size={13} />
              <input
                className="inp"
                placeholder="https://…/logo.png"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') void fetchURL(); }}
              />
            </div>
            <Button kind="primary" small disabled={!url.trim() || busy} onClick={() => void fetchURL()}>
              Fetch
            </Button>
          </div>
        </section>

        {err ? <p className="warn-note">{err}</p> : null}
        {busy ? <Progress value={0.6} label="Importing…" /> : null}

        <section className="sect" style={{ padding: '8px 10px' }}>
          <div className="sect-h" style={{ marginBottom: 4 }}>
            <span className="sect-t" style={{ cursor: 'default' }}>Background removal</span>
          </div>
          {imageNode
            ? <BackgroundTools node={imageNode} />
            : <Empty>Select an image or icon node to cut out its background.</Empty>}
        </section>
      </div>

      <footer className="panel-foot">
        Images become normal nodes: they connect, resize and export like any shape.
      </footer>
    </div>
  );
}

// ───────────────────────────────────────────────── background removal
const FITS = [
  { value: 'contain', label: 'Contain' },
  { value: 'cover', label: 'Cover' },
  { value: 'fill', label: 'Stretch' },
];

export function BackgroundTools({ node }: { node: DNode }): JSX.Element {
  const doc = useEditor((s) => s.doc);
  const notify = useUI((s) => s.notify);
  const [tol, setTol] = useState(DEFAULT_TOLERANCE);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [ai, setAI] = useState<{ phase: string; ratio: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const runId = useRef(0);

  const src = imageSrc(doc, node);
  const original = originalSrc(doc, node);
  const nodeId = node.id;

  // live preview, recomputed as the tolerance slider moves
  useEffect(() => {
    if (!src) { setPreview(null); return; }
    const mine = ++runId.current;
    setPending(true);
    const t = setTimeout(() => {
      floodRemove(src, { tolerance: tol })
        .then((r) => { if (runId.current === mine) { setPreview(r.src); setPending(false); } })
        .catch(() => { if (runId.current === mine) { setPreview(null); setPending(false); } });
    }, 140);
    return () => { clearTimeout(t); };
  }, [src, tol]);

  const applyFlood = useCallback(async () => {
    if (!src) return;
    setMsg(null);
    try {
      const r = await floodRemove(src, { tolerance: tol });
      replaceNodeImage(nodeId, r.src, r.w, r.h, 'Remove background', src);
      notify(`Background removed (${Math.round(r.removed * 100)}% of pixels).`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  }, [src, tol, nodeId, notify]);

  const applyAI = useCallback(async () => {
    if (!src) return;
    setMsg(null);
    setAI({ phase: 'Starting', ratio: 0 });
    try {
      const r = await aiMatte(src, (phase, ratio) => setAI({ phase, ratio }));
      replaceNodeImage(nodeId, r.src, r.w, r.h, 'AI background removal', src);
      notify('Subject cut out.');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setAI(null);
    }
  }, [src, nodeId, notify]);

  const setFit = (v: string) => {
    useEditor.getState().mutate('Image fit', (d) => {
      const n = d.nodes[nodeId];
      if (n?.image) n.image.fit = v as 'contain' | 'cover' | 'fill';
    });
  };

  const resetAspect = () => {
    const w = node.image?.naturalW ?? node.w;
    const h = node.image?.naturalH ?? node.h;
    const box = fitBox(w, h, Math.max(node.w, node.h));
    useEditor.getState().updateNode(nodeId, { w: box.w, h: box.h }, 'Fit aspect');
  };

  if (!src) return <Empty>This node has no picture attached.</Empty>;

  return (
    <div className="bgtools">
      <div className="bg-previews">
        <figure><img src={src} alt="before" /><figcaption>Original</figcaption></figure>
        <figure className="checker">
          {preview ? <img src={preview} alt="after" /> : <span className="ph" />}
          <figcaption>{pending ? 'Working…' : 'Preview'}</figcaption>
        </figure>
      </div>

      <label className="slider-row">
        <span>Tolerance</span>
        <input
          type="range" min={0} max={120} step={1} value={tol}
          onChange={(e) => setTol(Number(e.target.value))}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <output>{tol}</output>
      </label>
      <p className="hint">
        Flood-fills inwards from the four corners and feathers the cut by one pixel.
        Instant, offline, best on flat backgrounds.
      </p>

      <div className="row-btns">
        <Button kind="primary" small onClick={() => void applyFlood()} disabled={!preview}>
          Remove background
        </Button>
        <Button small onClick={() => void applyAI()} disabled={!!ai}
                title={aiAvailable()
                  ? 'Downloads a matting model the first time you use it'
                  : 'Needs a connection — instant removal still works'}>
          AI cut-out
        </Button>
        <Button small disabled={!original} onClick={() => restoreOriginal(nodeId)}>
          Restore original
        </Button>
      </div>

      {ai ? <Progress value={ai.ratio} label={`${ai.phase}…`} /> : null}
      {msg ? <p className="warn-note">{msg}</p> : null}

      <div className="row-btns">
        <SelectInput
          value={node.image?.fit ?? 'contain'}
          options={FITS}
          onChange={setFit}
        />
        <Button small onClick={resetAspect} title="Resize the node to the picture's aspect ratio">
          Fit aspect
        </Button>
      </div>
    </div>
  );
}
