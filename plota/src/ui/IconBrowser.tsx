/**
 * Left panel — icon library.
 *
 * Bundled icons come from `src/assets/icons/catalog.ts` (Lucide ISC, Tabler MIT,
 * Simple Icons CC0). Clicking or dragging one creates an ordinary `icon` node,
 * so it carries ports, connects and morphs like any other shape.
 *
 * AWS, Azure and Google Cloud words are answered by the bundled cloud tier
 * (`src/assets/icons/cloudMarks.ts`), not by the network. That panel used to
 * push the user at Iconify for them — "Search the live Iconify catalog for
 * current AWS service icons" — which is how one click turned into ~80 CORS and
 * 429 errors on a network that blocks the API. The cloud tier now carries the
 * *real* Iconify marks, baked in at build time from the CC0/MIT `logos` and
 * `devicon` packages, so the grid shows the actual service artwork offline.
 *
 * The caption under a cloud tile is the entry's `short` name, not its full one.
 * Measured at the real panel width (228 px): the full names clipped 48 of 59
 * captions and the AWS group read "Amazon …" thirteen times; the short names
 * clip none. The full name is in the tooltip.
 *
 * A second tier still queries the public Iconify API when manually enabled or
 * when no bundled icon matches. Nothing from Iconify is bundled; a single
 * icon's SVG is fetched only when the user picks it, and the tier switches
 * itself off for the session after the first refusal.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useEditor } from '../engine/store';
import { useUI } from './uiState';
import { Icon } from './icons';
import { Empty } from './bits';
import { SHAPE_DND_TYPE, ICON_DND_TYPE } from './ShapePalette';
import {
  ICON_COUNT, groupBySet, iconNodeInit, placeIconNode, searchIcons, setLabel,
} from '../assets/icons';
import { AWS_ICON_COUNTS, CLOUD_COVERAGE } from '../assets/icons/cloudMarks';
import { awsArtLoaded, loadAwsArt, onAwsArt } from '../assets/icons/awsArtStore';
import { AWS_PACKAGE_VERSION } from '../assets/icons/awsIndex';
import { replaceableIconIds, replaceIconOnNodes } from '../assets/icons/replace';
import type { IconEntry } from '../assets/icons';
import { viewCentre } from '../assets/images';
import {
  browserOnline, cachedIconifySVG, iconifyDecision, iconifySearch, iconifySVG,
  shouldAutoSearchIconify, iconifyFailureReason, iconifyHost, setIconifyHost,
  resetIconifyGuard, DEFAULT_ICONIFY_HOST,
} from './iconifyFallback';
import type { IconifyHit } from './iconifyFallback';

// ───────────────────────────────────────────────── tile
function IconTile({ entry, svg, onPlace, replacing = false }: {
  entry: { id: string; name: string; short?: string; set: string; licence?: string };
  svg?: string;
  onPlace: () => void;
  /** click swaps the picture on the selection instead of adding a node */
  replacing?: boolean;
}): JSX.Element {
  const armNodeInit = useEditor((s) => s.armNodeInit);
  return (
    <button
      type="button"
      // AWS's general resource icons are dark ink drawn for a light page; on the
      // dark panel they would vanish, so they get a light plate to sit on
      className={'icon-btn' + (entry.set === 'aws:General-Icons' ? ' icon-plate' : '')}
      title={`${entry.name} — ${entry.licence ?? setLabel(entry.set)}\n${
        replacing ? 'Click to replace the icon on the selection, or drag onto the canvas to place a new one'
          : 'Click to place, or drag onto the canvas'}`}
      draggable={!!svg}
      onDragStart={(e) => {
        if (!svg) { e.preventDefault(); return; }
        // Same convention as the shape palette: the canvas reads x-shape and
        // calls addNode('icon', …); the armed init supplies the picture.
        e.dataTransfer.setData(SHAPE_DND_TYPE, 'icon');
        e.dataTransfer.setData(ICON_DND_TYPE, entry.id);
        e.dataTransfer.setData('text/plain', entry.name);
        e.dataTransfer.effectAllowed = 'copy';
        armNodeInit({ ...iconNodeInit({ id: entry.id, name: entry.name, svg }), silent: true });
      }}
      onDragEnd={() => armNodeInit(null)}
      onClick={onPlace}
    >
      {svg
        ? <span className="icon-glyph" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
        : <span className="icon-glyph loading" aria-hidden="true" />}
      <span className="icon-l">{entry.short ?? entry.name}</span>
    </button>
  );
}

// ───────────────────────────────────────────────── panel
export default function IconBrowser(): JSX.Element {
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState<IconifyHit[]>([]);
  const [remoteState, setRemoteState] = useState<'idle' | 'loading' | 'off' | 'done'>('idle');
  const [remoteSVG, setRemoteSVG] = useState<Record<string, string>>({});
  const [useIconify, setUseIconify] = useState(false);
  // why the last attempt failed, in words the user can act on
  const [remoteWhy, setRemoteWhy] = useState('');
  // a reachable mirror, for a network that blocks the public API
  const [mirror, setMirror] = useState(() => (iconifyHost() === DEFAULT_ICONIFY_HOST ? '' : iconifyHost()));
  const [retry, setRetry] = useState(0);
  const notify = useUI((s) => s.notify);
  const select = useEditor((s) => s.select);
  const abort = useRef<AbortController | null>(null);

  // Most AWS artwork is a separate chunk (`awsArtStore.ts`). Opening the panel
  // fetches it if the idle prefetch has not already; until then its tiles
  // draw as loading placeholders, and this redraws them when it lands.
  const [, setArtTick] = useState(awsArtLoaded() ? 1 : 0);
  useEffect(() => {
    void loadAwsArt();
    return onAwsArt(() => setArtTick((n) => n + 1));
  }, []);

  // ── replace mode
  // Picking a tile normally adds a node. When the selection already carries
  // pictures, the same click swaps them instead, keeping position, size,
  // style, group and every connector - which is the whole point, since
  // delete-and-redraw loses all five.
  const doc = useEditor((s) => s.doc);
  const selNodes = useEditor((s) => s.sel.nodes);
  const targets = useMemo(() => replaceableIconIds(doc, selNodes), [doc, selNodes]);
  const canReplace = targets.length > 0;
  // `null` = follow the selection; a boolean is the user's own last choice,
  // which is forgotten as soon as the selection changes under it
  const [replacePref, setReplacePref] = useState<boolean | null>(null);
  useEffect(() => { setReplacePref(null); }, [selNodes]);
  const replacing = canReplace && (replacePref ?? true);

  const local = useMemo(() => searchIcons(q), [q]);
  const groups = useMemo(() => groupBySet(local), [local]);
  const autoIconify = shouldAutoSearchIconify(q, local.length);
  const iconifyEnabled = useIconify || autoIconify;
  const decision = iconifyDecision({
    query: q, bundledCount: local.length, enabled: useIconify, online: browserOnline(),
  });

  // Iconify: manual or automatic fallback, debounced and honest on failure.
  useEffect(() => {
    if (!decision.search) {
      setRemote([]);
      if (decision.reason === 'offline' || decision.reason === 'blocked') {
        setRemoteState('off');
        setRemoteWhy(decision.message);
      } else {
        setRemoteState('idle');
      }
      return;
    }
    const ctl = new AbortController();
    abort.current?.abort();
    abort.current = ctl;
    setRemoteState('loading');
    const t = setTimeout(() => {
      iconifySearch(q, { signal: ctl.signal })
        .then((hits) => { setRemote(hits); setRemoteState('done'); setRemoteWhy(''); })
        .catch((err) => {
          if ((err as Error).name === 'AbortError') return;
          setRemote([]);
          setRemoteState('off');
          setRemoteWhy(iconifyFailureReason(err));
        });
    }, 320);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q, decision.search, decision.reason, decision.message, retry]);

  // fetch the glyphs for whatever the remote search returned
  useEffect(() => {
    let live = true;
    remote.slice(0, 48).forEach((h) => {
      const full = h.full;
      if (remoteSVG[full]) return;
      // a glyph fetched in an earlier session is already in hand
      const cached = cachedIconifySVG(full);
      if (cached) { setRemoteSVG((m) => ({ ...m, [full]: cached })); return; }
      iconifySVG(full)
        .then((svg) => { if (live) setRemoteSVG((m) => ({ ...m, [full]: svg })); })
        .catch(() => undefined);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote]);

  const place = useCallback((e: { id: string; name: string; svg: string }) => {
    if (replacing) {
      const n = replaceIconOnNodes(targets, e);
      if (n) { notify(`Replaced the icon on ${n} shape${n === 1 ? '' : 's'} with ${e.name}`); return; }
    }
    const id = placeIconNode(e, viewCentre());
    select({ nodes: [id], edges: [] });
  }, [select, replacing, targets, notify]);

  const placeRemote = useCallback(async (h: IconifyHit) => {
    const full = h.full;
    try {
      const svg = remoteSVG[full] ?? (await iconifySVG(full));
      place({ id: h.id, name: h.name, svg });
    } catch {
      notify('Could not fetch that icon from Iconify — the bundled sets still work offline.');
    }
  }, [remoteSVG, place, notify]);

  return (
    <div className="palette">
      <div className="panel-search">
        <Icon name="search" size={13} />
        <input
          className="inp"
          placeholder={`Search ${ICON_COUNT} icons`}
          aria-label="Search bundled and Iconify icons"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        {q ? (
          <button type="button" className="mini" onClick={() => setQ('')} title="Clear">
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>

      {canReplace ? (
        <div className={'icon-replace-bar' + (replacing ? ' on' : '')}>
          <span className="irb-t">
            {replacing
              ? `Replacing the icon on ${targets.length} selected shape${targets.length === 1 ? '' : 's'} — pick one below.`
              : `${targets.length} selected shape${targets.length === 1 ? ' has' : 's have'} an icon.`}
          </span>
          <button
            type="button"
            className={'chipbtn' + (replacing ? ' on' : '')}
            aria-pressed={replacing}
            onClick={() => setReplacePref(!replacing)}
            title={replacing
              ? 'Switch back to placing a new icon on the canvas'
              : 'Swap the picture on the selected shapes instead of adding a new one'}
          >
            {replacing ? 'Replace' : 'Place new'}
          </button>
        </div>
      ) : null}

      <div className="panel-scroll">
        <section className="sect" style={{ padding: '8px 10px' }}>
          <div className="sect-h" style={{ marginBottom: 6 }}>
            <span className="sect-t" style={{ cursor: 'default' }}>Cloud marks</span>
            <span
              className="group-n"
              style={{ fontSize: 10.5, color: 'var(--c-text-mute)' }}
              title={`AWS official Architecture Icons (${AWS_PACKAGE_VERSION}): ${AWS_ICON_COUNTS.service} services, ${AWS_ICON_COUNTS.resource} resources, ${AWS_ICON_COUNTS.group} groups. Azure & GCP marks (${CLOUD_COVERAGE.tile} tiles). All bundled offline.`}
            >
              AWS · Azure · GCP
            </span>
          </div>
          <div className="row" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 5 }}>
            {([['aws', 'AWS'], ['aws group', 'Groups'], ['azure', 'Azure'], ['gcp', 'GCP']] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                className={'chipbtn' + (q.toLowerCase() === v ? ' on' : '')}
                onClick={() => setQ(v)}
              >
                {label}
              </button>
            ))}
          </div>
        </section>
        {groups.map(([set, list]) => (
          <section key={set} className="shape-group">
            <h3 className="group-t">
              {setLabel(set)}
              <span className="group-n">{list.length}</span>
            </h3>
            <div className="icon-grid">
              {list.map((e: IconEntry) => (
                <IconTile
                  key={e.id}
                  entry={e}
                  svg={e.svg || undefined}
                  replacing={replacing}
                  onPlace={() => place({ id: e.id, name: e.name, svg: e.svg })}
                />
              ))}
            </div>
          </section>
        ))}
        {!groups.length ? (
          <Empty>
            {autoIconify ? `No bundled icon matches “${q}” — searching Iconify automatically.` : `No bundled icon matches “${q}”.`}
          </Empty>
        ) : null}

        <section className="shape-group" aria-live="polite" aria-busy={remoteState === 'loading'}>
          <h3 className="group-t">
            Iconify
            <button
              type="button"
              className={'chipbtn' + (iconifyEnabled ? ' on' : '')}
              onClick={() => setUseIconify((v) => !v)}
              title="Search 200 000+ icons from the public Iconify API. Requires a connection; the bundled sets keep working offline."
              aria-label="Search the online Iconify catalog"
              aria-pressed={iconifyEnabled}
            >
              {autoIconify && !useIconify ? 'Auto' : useIconify ? 'On' : 'Off'}
            </button>
          </h3>
          {!iconifyEnabled ? (
            <p className="hint">
              Turn on to search the online Iconify index. Icons are fetched one at a time and
              inlined into the document.
            </p>
          ) : q.trim().length < 2 ? (
            <p className="hint">Type at least two characters.</p>
          ) : remoteState === 'loading' ? (
            <p className="hint">Searching Iconify…</p>
          ) : remoteState === 'off' ? (
            <>
              <p className="hint">{remoteWhy || 'Iconify could not be reached — using the bundled sets only.'}</p>
              <div className="ico-mirror">
                <input
                  className="inp"
                  value={mirror}
                  placeholder={DEFAULT_ICONIFY_HOST}
                  aria-label="Iconify mirror URL"
                  onChange={(e) => setMirror(e.target.value)}
                  onKeyDown={(e) => e.stopPropagation()}
                />
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setIconifyHost(mirror.trim() || null);
                    resetIconifyGuard();
                    setRetry((n) => n + 1);
                  }}
                >
                  Retry
                </button>
              </div>
            </>
          ) : !decision.search ? (
            <p className="hint">{decision.message}</p>
          ) : !remote.length ? (
            <p className="hint">Nothing on Iconify for “{q}”.</p>
          ) : (
            <div className="icon-grid">
              {remote.map((h) => (
                <IconTile
                  key={h.id}
                  entry={h}
                  svg={remoteSVG[h.full]}
                  replacing={replacing}
                  onPlace={() => void placeRemote(h)}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      <footer className="panel-foot">
        Drag an icon onto the canvas, or click to drop it in the middle. Icons are normal
        nodes — hover one to connect it.
      </footer>
    </div>
  );
}
