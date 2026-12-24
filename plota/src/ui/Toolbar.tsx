/** Top chrome: identity + document title, tools, view controls, view toggles. */
import { useEffect, useMemo, useReducer, useRef, useState } from "react"
import { useSettledView } from "../view/useCanvasRect"
import type { JSX } from "react"
import type { Doc, EdgeFlow, ShapeKind, Tool } from "../engine/types"
import { computeFlowStages } from "../style/edgeFlow"
import { useEditor } from "../engine/store"
import { SHAPES, SHAPE_GROUPS } from "../engine/shapes"
import { Icon } from "./icons"
import type { IconName } from "./icons"
import { IconButton } from "./bits"
import { ShapeThumb } from "./ShapePalette"
import { useUI } from "./uiState"
import { useMenuBodyClass, useModalBodyClass } from "./modalChrome"
import {
  EXPORT_FORMATS,
  exportDoc,
  saveToLibrary,
  scopeChoices,
} from "./exporters"
import type { ExportFormat, ExportScope } from "./exporters"
import { ImportButton } from "./ImportDialog"
import { canvasSize, mod, zoomFitViewport } from "./util"
import { initViewFeatures, ViewAppearance, ViewLayer, ViewToggles, ViewZoom } from "../view"
import { useToolbarFit } from "./toolbarFit"
import type { ReactNode } from "react"
import { initAssetFeatures } from "./assetsFeature"
import { initAIFeatures } from "./aiFeature"
import {
  ASSET_RECENTS_EVENT,
  coreShapeAssets,
  readRecents,
  stencilAssets,
} from "./assetLibrary"
import { ICON_COUNT } from "../assets/icons"
import { FIGURE_INDEX } from "../figures"
import { SAVED_DIAGRAMS_EVENT } from "../io/savedDiagrams"
import { librarySnapshot } from "../io/savedLibrary"
import { placeAsset } from "./AssetsPanel"
import { PRODUCT } from "../product"
import { toggleConnectorsInFront } from "../view/edgeLayerActions"
import { openInteractiveStage } from "../view/InteractiveStage"
import { edgesOnTop } from "../view/edgeLayers"
import { currentOrientation, setOrientation } from "../interact/actions"
import * as TF from "../engine/transform"
import { runMenuAction } from "./menuActions"
import { useDevice } from "./responsive"
import { pickAndImport } from "./exporters"
import { useExportDialog } from "./ExportDialog"
import { buildShareUrl, shareBase } from "../io/shareLink"

// View & navigation features (minimap, rulers, presentation, find, zoom, dark
// canvas) register their commands and overlays once, at module load. The
// unified Assets library registers its panel the same way.
initViewFeatures()
initAssetFeatures()
initAIFeatures()

/**
 * Group and ungroup, on the toolbar.
 *
 * Both actions existed — the context menu, the command palette and ⌘G/⌘⇧G all
 * reached them — but nothing on the chrome did, and the report was simply "no
 * option to group/ungroup". A shortcut you have to already know about is not
 * an option. These two buttons say what the selection can do right now, and
 * run the same `menuActions` entries the context menu runs, so there is one
 * implementation and one undo label.
 */
function GroupButtons(): JSX.Element {
  const nodes = useEditor((s) => s.doc.nodes)
  const sel = useEditor((s) => s.sel.nodes)
  const canGroup = TF.topLevelSelection(nodes, sel).length > 1
  const canUngroup = sel.some((id) => TF.isContainer(nodes[id]))
  return (
    <>
      <IconButton
        icon="group"
        title={`Group selection (${mod()}G) — select two or more shapes`}
        disabled={!canGroup}
        onClick={() => runMenuAction("group", { nodes: sel, edges: [] })}
      />
      <IconButton
        icon="ungroup"
        title={`Ungroup (${mod()}⇧G) — select a container`}
        disabled={!canUngroup}
        onClick={() => runMenuAction("ungroup", { nodes: sel, edges: [] })}
      />
    </>
  )
}

const TOOLS: { tool: Tool; icon: IconName; label: string; key: string }[] = [
  { tool: "select", icon: "select", label: "Select", key: "V" },
  { tool: "pan", icon: "pan", label: "Pan", key: "H" },
  { tool: "connect", icon: "connect", label: "Connect", key: "C" },
  { tool: "text", icon: "text", label: "Text", key: "T" },
]

const EXPORT_HINTS: Record<string, string> = {
  // 'dialog' has no extension, and falling through to `.${ext}` rendered a
  // bare '.' next to the label — the "Export…." the user reported.
  dialog: "Metadata, options and preview",
  svg: "Vector, keeps live text",
  png: "Raster at 3×",
  pdf: "One page per document page",
  drawio: "Editable in diagrams.net",
  mermaid: "Text form for docs and PRs",
  json: "Round-trips into this editor",
}

function TitleField(): JSX.Element {
  const title = useEditor((s) => s.doc.title)
  const setTitle = useEditor((s) => s.setTitle)
  const dirty = useEditor((s) => s.dirty)
  const [local, setLocal] = useState(title)
  const editing = useRef(false)
  useEffect(() => {
    if (!editing.current) setLocal(title)
  }, [title])
  return (
    <span className="doc-title">
      <input
        className="title-inp"
        value={local}
        title="Document title — click to rename"
        aria-label="Document title"
        onFocus={() => {
          editing.current = true
        }}
        onChange={(e) => setLocal(e.target.value)}
        onBlur={() => {
          editing.current = false
          if (local.trim() && local !== title) setTitle(local.trim())
          else setLocal(title)
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur()
          if (e.key === "Escape") {
            setLocal(title)
            ;(e.target as HTMLInputElement).blur()
          }
          e.stopPropagation()
        }}
      />
      <span
        className={"dot" + (dirty ? " on" : "")}
        title={
          dirty
            ? // say where the work actually is: the recovery snapshot is what
              // survives a crash, and it is not the same thing as having saved
              "Unsaved changes — kept in this browser for recovery, but not saved. Ctrl/⌘S to save."
            : "No changes since load"
        }
      />
    </span>
  )
}

function NewDiagramButton(): JSX.Element {
  const dirty = useEditor((s) => s.dirty)
  const newDocument = useEditor((s) => s.newDocument)
  const notify = useUI((s) => s.notify)
  const create = () =>
    void (async () => {
      if (
        dirty &&
        !(await useUI
          .getState()
          .confirm(
            "New diagram",
            "Discard the current unsaved diagram and create a new one?",
            "Discard and create",
          ))
      )
        return
      const title = await useUI
        .getState()
        .prompt(
          "New diagram",
          "Choose a title for the new diagram.",
          "Untitled diagram",
        )
      if (title === null) return
      newDocument(title.trim() || "Untitled diagram")
      notify("New diagram created")
    })()
  return (
    <IconButton
      icon="plus"
      title={`New diagram (${mod()}N)`}
      onClick={create}
      label="New"
    />
  )
}

function ShapeDrop(): JSX.Element {
  const pending = useEditor((s) => s.pendingShape)
  const tool = useEditor((s) => s.tool)
  const setPendingShape = useEditor((s) => s.setPendingShape)
  const [open, setOpen] = useState(false)
  useMenuBodyClass(open)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node))
        setOpen(false)
    }
    // Capture phase, not bubble: the canvas stops propagation on its own
    // pointerdown, so a bubble-phase listener on `window` never saw a click on
    // the drawing — the menu stayed open behind whatever the user did next.
    window.addEventListener("pointerdown", onDown, true)
    return () => window.removeEventListener("pointerdown", onDown, true)
  }, [open])

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={"ibtn shape-drop" + (tool === "shape" ? " active" : "")}
        title={`Shape tool — ${SHAPES[pending].label} (S)`}
        onClick={() => setPendingShape(pending)}
      >
        <ShapeThumb kind={pending} w={22} h={16} />
      </button>
      <button
        type="button"
        className="ibtn caret"
        title="Choose shape"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="chevronDown" size={12} />
      </button>
      {open ? (
        <div className="drop-menu shape-menu">
          {Object.entries(SHAPE_GROUPS).map(([group, kinds]) => (
            <div key={group} className="drop-group">
              <div className="drop-gt">{group}</div>
              <div className="drop-grid">
                {kinds.map((k: ShapeKind) => (
                  <button
                    key={k}
                    type="button"
                    className={
                      "shape-btn sm" + (k === pending ? " active" : "")
                    }
                    title={SHAPES[k].label}
                    onClick={() => {
                      setPendingShape(k)
                      setOpen(false)
                    }}
                  >
                    <ShapeThumb kind={k} w={38} h={24} />
                    <span className="shape-l">{SHAPES[k].label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Quick Export menu.
 *
 * The page scope used to live only in the Export dialog, so nobody driving the
 * quick menu ever discovered that a multi-page document could be exported
 * whole. Every format now offers the choice right here — and says which of the
 * two things it will do, because "all pages" means one PDF but three SVGs.
 * A single-page document shows no choice at all.
 */
function ExportMenu(): JSX.Element {
  const [open, setOpen] = useState(false)
  useMenuBodyClass(open)
  const pageCount = useEditor((s) => s.pages.length)
  const wrap = useRef<HTMLDivElement>(null)
  // the open menu overflows the toolbar and the body-level code launcher used
  // to sit on top of it, stealing clicks off its left edge — see modalChrome
  useModalBodyClass(open)
  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node))
        setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    // capture, so the canvas's own `stopPropagation` cannot keep this open
    window.addEventListener("pointerdown", onDown, true)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("keydown", onKey)
    }
  }, [open])

  const run = (id: ExportFormat, scope: ExportScope) => {
    setOpen(false)
    void exportDoc(id, { scope })
  }

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={"ibtn has-label" + (open ? " active" : "")}
        title={`Export the diagram (${mod()}⇧E)`}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="upload" />
        <span className="ibtn-l">Export</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open ? (
        <div className="drop-menu export-menu" role="menu" aria-label="Export">
          {EXPORT_FORMATS.map((e) => {
            const choices =
              e.id === "dialog" || e.id === "json"
                ? []
                : scopeChoices(e.id, pageCount)
            return (
              <div
                key={e.id}
                className={"exp-row" + (choices.length ? " scoped" : "")}
              >
                <button
                  type="button"
                  className="drop-item"
                  role="menuitem"
                  data-format={e.id}
                  onClick={() => run(e.id, "page")}
                >
                  <span className="drop-l">{e.label}</span>
                  <span className="drop-h">
                    {e.id === "json" && pageCount > 1
                      ? `All ${pageCount} pages — one file`
                      : (EXPORT_HINTS[e.id] ?? `.${e.ext}`)}
                  </span>
                </button>
                {choices.length ? (
                  <div
                    className="exp-scope"
                    role="group"
                    aria-label={`${e.label} — how many pages`}
                  >
                    {choices.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        className="exp-scope-btn"
                        role="menuitem"
                        data-format={e.id}
                        data-scope={c.value}
                        title={`${e.label} · ${c.label}`}
                        onClick={() => run(e.id, c.value)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Assets — the entry point to every library, not a tab switcher.
 *
 * Each row says how much is behind it and opens the panel that owns it; the
 * first row opens the unified search over all of them; the last block replays
 * whatever you dropped most recently, straight onto the canvas.
 */
export function AssetsMenu(): JSX.Element {
  const [open, setOpen] = useState(false)
  useMenuBodyClass(open)
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const wrap = useRef<HTMLDivElement>(null)
  const setLeftTab = useUI((s) => s.setLeftTab)
  const leftOpen = useUI((s) => s.leftOpen)
  const toggleLeft = useUI((s) => s.toggleLeft)
  const docAssets = useEditor(
    (s) => Object.keys((s.doc.meta?.assets ?? {}) as object).length,
  )
  const namedStyles = useEditor(
    (s) => ((s.doc.meta?.namedStyles ?? []) as unknown[]).length,
  )

  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node))
        setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    const refresh = () => bump()
    // capture, so the canvas's own `stopPropagation` cannot keep this open
    window.addEventListener("pointerdown", onDown, true)
    window.addEventListener("keydown", onKey)
    globalThis.addEventListener(ASSET_RECENTS_EVENT, refresh)
    globalThis.addEventListener(SAVED_DIAGRAMS_EVENT, refresh)
    return () => {
      window.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("keydown", onKey)
      globalThis.removeEventListener(ASSET_RECENTS_EVENT, refresh)
      globalThis.removeEventListener(SAVED_DIAGRAMS_EVENT, refresh)
    }
  }, [open])

  const counts = useMemo(
    () => ({
      shapes: coreShapeAssets().length,
      stencils: stencilAssets().length,
      icons: ICON_COUNT,
      figures: FIGURE_INDEX.length,
      saved: (() => {
        try {
          return librarySnapshot().length
        } catch {
          return 0
        }
      })(),
    }),
    [open],
  )

  const recents = useMemo(() => (open ? readRecents().slice(0, 6) : []), [open])

  const go = (tab: string) => {
    if (!leftOpen) toggleLeft()
    setLeftTab(tab as never)
    setOpen(false)
  }

  const ROWS: {
    tab: string
    label: string
    hint: string
    count: number | string
  }[] = [
    {
      tab: "shapes",
      label: "Shapes",
      hint: "Flowchart and architecture nodes",
      count: counts.shapes,
    },
    {
      tab: "stencils",
      label: "Stencils",
      hint: "BPMN, UML, ERD and network libraries",
      count: counts.stencils,
    },
    {
      tab: "icons",
      label: "Icons",
      hint: "Lucide, Tabler, Simple Icons + Iconify online",
      count: counts.icons,
    },
    {
      tab: "images",
      label: "Images",
      hint: "Upload, fetch, background removal",
      count: docAssets,
    },
    {
      tab: "figures",
      label: "Figures and saved diagrams",
      hint: PRODUCT.figureLibraryHint,
      count: counts.figures + counts.saved,
    },
  ]

  return (
    <div className="drop" ref={wrap}>
      <button
        type="button"
        className={"ibtn has-label" + (open ? " active" : "")}
        title="Assets — search shapes, stencils, icons, images, figures and named styles"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="shape" />
        <span className="ibtn-l">Assets</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open ? (
        <div
          className="drop-menu assets-menu"
          role="menu"
          aria-label="Asset libraries"
        >
          <button
            type="button"
            className="drop-item feature"
            role="menuitem"
            onClick={() => go("assets")}
          >
            <span className="drop-l">
              <Icon name="search" size={13} /> Search every library
            </span>
            <span className="drop-h">
              One place for shapes, stencils, icons, images, styles and figures
            </span>
          </button>
          <div className="drop-sep" role="separator" />
          {ROWS.map((r) => (
            <button
              key={r.tab}
              type="button"
              className="drop-item"
              role="menuitem"
              onClick={() => go(r.tab)}
            >
              <span className="drop-l">{r.label}</span>
              <span className="drop-c">{r.count}</span>
              <span className="drop-h">{r.hint}</span>
            </button>
          ))}
          <div className="drop-sep" role="separator" />
          <button
            type="button"
            className="drop-item"
            role="menuitem"
            onClick={() => go("data")}
          >
            <span className="drop-l">Named styles and shape data</span>
            <span className="drop-c">{namedStyles}</span>
            <span className="drop-h">
              Reusable styles, custom fields, conditional formatting
            </span>
          </button>
          {recents.length ? (
            <>
              <div className="drop-sep" role="separator" />
              <div className="drop-gt">Recently used</div>
              {recents.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="drop-item compact"
                  role="menuitem"
                  onClick={() => {
                    placeAsset({
                      id: r.id,
                      kind: r.kind,
                      label: r.label,
                      group: "Recent",
                      ref: r.ref,
                    })
                    setOpen(false)
                  }}
                >
                  <span className="drop-l">{r.label}</span>
                  <span className="drop-h">{r.kind}</span>
                </button>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * `currentOrientation` reads the whole document; as a store selector it ran on
 * every store change — every pointer move and wheel step — so it is
 * remembered per document.
 */
const orientations = new WeakMap<Doc, ReturnType<typeof currentOrientation>>()
function orientationOf(doc: Doc): ReturnType<typeof currentOrientation> {
  let o = orientations.get(doc)
  if (o === undefined) {
    o = currentOrientation(doc)
    orientations.set(doc, o)
  }
  return o
}

/**
 * The zoom buttons and readout. Their own component, so a zoom step
 * re-renders this group instead of the whole toolbar.
 */
function ZoomGroup(): JSX.Element {
  // follows the view once it settles — see `useSettledView`
  const zoom = useSettledView().zoom
  void zoom
  const zoomTo = useEditor((s) => s.zoomTo)
  return (
    <div className="tb-group">
      <IconButton
        icon="zoomOut"
        title={`Zoom out (${mod()}−)`}
        onClick={() => {
          const { w, h } = canvasSize()
          const live = useEditor.getState().view.zoom
          zoomTo(live / 1.2, { x: w / 2, y: h / 2 })
        }}
      />
      <ViewZoom />
      <IconButton
        icon="zoomIn"
        title={`Zoom in (${mod()}+)`}
        onClick={() => {
          const { w, h } = canvasSize()
          const live = useEditor.getState().view.zoom
          zoomTo(live * 1.2, { x: w / 2, y: h / 2 })
        }}
      />
      <IconButton
        icon="fit"
        title={`Zoom to fit (${mod()}⇧F)`}
        onClick={zoomFitViewport}
      />
    </div>
  )
}

/** The optional toolbar groups, in the order they sit on the bar. */
type SegId = "group" | "zoom" | "canvas" | "routing" | "orient" | "view" | "appearance"
const SEG_ORDER: readonly SegId[] = ["group", "orient", "view", "routing", "canvas", "zoom", "appearance"]
const SEG_LABEL: Record<SegId, string> = {
  group: "Group",
  zoom: "Zoom",
  canvas: "Grid",
  routing: "Connectors",
  orient: "Layout direction",
  view: "View",
  appearance: "Appearance",
}
/**
 * Which groups leave the bar first when it runs out of room. The zoom buttons
 * go first because the zoom readout (with its presets) stays; the view toggles
 * next, because every one of them also has a shortcut and a palette command.
 */
const COLLAPSE_ORDER: readonly SegId[] = ["zoom", "view", "orient", "group", "canvas", "appearance", "routing"]

/**
 * On a phone the bar keeps only the title, undo/redo and the zoom readout, so
 * the file actions and the pages travel into "More" as its first two rows.
 */
function PhoneFileRows({ close }: { close: () => void }): JSX.Element {
  const pages = useEditor((s) => s.pages)
  const active = useEditor((s) => s.activePageId)
  const switchPage = useEditor((s) => s.switchPage)
  const addPage = useEditor((s) => s.addPage)
  const notify = useUI((s) => s.notify)
  const act = (run: () => void) => () => { close(); run() }
  return (
    <>
      <div className="tb-more-row" data-tb-more-row="file">
        <div className="drop-gt">File</div>
        <div className="tb-group m-file">
          <NewDiagramButton />
          <IconButton icon="save" title={`Save to Figures › My diagrams (${mod()}S)`} label="Save" onClick={act(saveToLibrary)} />
          <IconButton icon="download" title="Import a diagram or an image" label="Import" onClick={act(() => { void pickAndImport() })} />
          <IconButton icon="upload" title="Export — SVG, PNG, PDF and more" label="Export" onClick={act(() => useExportDialog.getState().setOpen(true))} />
        </div>
      </div>
      <div className="tb-more-row" data-tb-more-row="pages">
        <div className="drop-gt">Pages</div>
        <div className="tb-group m-pages">
          {pages.map((p, i) => (
            <button key={p.id} type="button" className={"ibtn has-label m-page" + (p.id === active ? " active" : "")}
                    aria-pressed={p.id === active} onClick={act(() => switchPage(p.id))}>
              <span className="m-page-i">{i + 1}</span>
              <span className="ibtn-l">{p.name}</span>
            </button>
          ))}
          <IconButton icon="plus" title="Add a new page to this document" label="Page"
                      onClick={act(() => { addPage(); notify("New page added") })} />
        </div>
      </div>
    </>
  )
}

const PHONE_HIDDEN: ReadonlySet<string> = new Set<string>(SEG_ORDER)

/** The groups that did not fit, one labelled row each. */
function MoreMenu({ ids, render, phone }: { ids: SegId[]; render: (id: SegId) => ReactNode; phone?: boolean }): JSX.Element {
  const [open, setOpen] = useState(false)
  useMenuBodyClass(open)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    // capture, so the canvas's own `stopPropagation` cannot keep this open
    window.addEventListener("pointerdown", onDown, true)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("pointerdown", onDown, true)
      window.removeEventListener("keydown", onKey)
    }
  }, [open])
  return (
    <div className="drop tb-more" ref={wrap} data-tb-more="">
      <span className="tb-sep" />
      <button
        type="button"
        className={"ibtn" + (open ? " active" : "")}
        title="More tools"
        aria-label="More tools"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="dots" />
      </button>
      {open ? (
        <div className="drop-menu tb-more-menu" aria-label="More tools">
          {phone ? <PhoneFileRows close={() => setOpen(false)} /> : null}
          {ids.map((id) => (
            <div key={id} className="tb-more-row" data-tb-more-row={id}>
              <div className="drop-gt">{SEG_LABEL[id]}</div>
              {render(id)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export default function Toolbar(): JSX.Element {
  const tool = useEditor((s) => s.tool)
  const setTool = useEditor((s) => s.setTool)
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const undo = useEditor((s) => s.undo)
  const redo = useEditor((s) => s.redo)
  const showGrid = useEditor((s) => s.showGrid)
  const snap = useEditor((s) => s.snap)
  const avoid = useEditor((s) => s.avoidObstacles)
  const jumps = useEditor((s) => s.edgeJumps)
  const edgesFront = useEditor((s) => edgesOnTop(s.doc))
  const docFlow = useEditor((s) => s.doc.flow)
  const flowMode = useEditor((s) => s.doc.flowMode ?? 'sequential')
  const flowPaused = useUI((s) => s.flowPaused)
  const doc = useEditor((s) => s.doc)
  const flowOn = !!docFlow
  const [flowOpen, setFlowOpen] = useState(false)
  useMenuBodyClass(flowOpen)
  const flowWrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!flowOpen) return
    const onDown = (e: Event) => {
      if (flowWrap.current && !flowWrap.current.contains(e.target as Node)) setFlowOpen(false)
    }
    window.addEventListener("pointerdown", onDown, true)
    return () => window.removeEventListener("pointerdown", onDown, true)
  }, [flowOpen])
  const orientation = useEditor((s) => orientationOf(s.doc))
  const toggle = useEditor((s) => s.toggle)
  const bar = useRef<HTMLElement>(null)
  const fitted = useToolbarFit(bar, COLLAPSE_ORDER)
  // a phone or tablet has no room to fit anything into: every optional group,
  // and the file actions, are in More (the phone also moves the tools to its dock)
  const phone = useDevice((d) => d.ff === "phone")
  const compact = useDevice((d) => d.ff !== "desktop")
  const hidden: ReadonlySet<string> = compact ? PHONE_HIDDEN : fitted

  /**
   * One optional group: on the bar while it fits, in "More" when it does not.
   * Each group is built once per render and remembered here, so the More menu
   * (rendered last) shows exactly what the bar would have.
   */
  const segs = new Map<SegId, ReactNode>()
  const seg = (id: SegId, node: ReactNode, sep = true): ReactNode => {
    segs.set(id, node)
    return hidden.has(id) ? null : (
      <div className="tb-seg" data-tb-seg={id}>
        {sep ? <span className="tb-sep" /> : null}
        {node}
      </div>
    )
  }

  return (
    <header className="toolbar" ref={bar}>
      <div className="tb-left">
        <span className="brand">
          <svg
            className="brand-mark"
            width="20"
            height="20"
            viewBox="-23 0 222 222"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="plota-g1-tb" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(89,156,-136.646,77.958,49,4)">
                <stop offset="0" stopColor="#ca43f4" />
                <stop offset=".45" stopColor="#9144fc" />
                <stop offset="1" stopColor="#4466ff" />
              </linearGradient>
              <clipPath clipPathUnits="userSpaceOnUse" id="plota-cp1-tb">
                <path d="m42 49c-1-20 2-35 12-43 8-7 16-7 26-2l69 33c17 8 26 23 26 42v19c0 18-7 32-24 40l-77 34c-2 1-4 0-4-3v-35c0-16 10-21 25-28 9-4 15-8 15-13 0-8-10-12-22-18-13-6-26-8-39-11-6-2-8-7-7-15z" />
              </clipPath>
              <linearGradient id="plota-g2-tb" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(-35,77,-38.928,-17.695,110,94)">
                <stop offset="0" stopColor="#4344f5" />
                <stop offset="1" stopColor="#197aff" />
              </linearGradient>
              <linearGradient id="plota-g3-tb" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="matrix(-35.017,139.068,-58.914,-14.835,59.018,78.928)">
                <stop offset="0" stopColor="#a04cfb" />
                <stop offset=".38" stopColor="#426fff" />
                <stop offset="1" stopColor="#008eff" />
              </linearGradient>
            </defs>
            <path
              fill="url(#plota-g1-tb)"
              d="m41.88 48.88c-1.14-19.99 2.12-34.88 12.12-42.88 8-7 16-7 26-2l69 33c17 8 26 23 26 42v19c0 18-7 32-24 40l-77 34c-2 1-4 0-4-3v-35c0-16 10-21 25-28 9-4 15-8 15-13 0-8-10-12-22-18-13-6-26-8-39-11-6-2-6.68-7.33-7.12-15.12z"
            />
            <g clipPath="url(#plota-cp1-tb)">
              <path fill="url(#plota-g2-tb)" d="m108 90c9 15 11 31 6 49-3 12-8 18-16 22l-25 11q-3 1.5-3-3v-35c0-16 10-21 25-28 10-5 17-9 13-16z" />
            </g>
            <path
              fill="url(#plota-g3-tb)"
              d="m1 221v-80c0-16 5-24 19-31l40.18-19.15c-2-3-1.51-8.65 1.49-11.99 4.27-4.76 9.87-4.9 14.84-1.67 5.15 3.85 5.28 9.37 3.17 14.03-3.54 6.77-11.99 6.52-15.16 4.16-5 5-5.52 12.62-5.52 22.62v56c0 15-5 24-18 30l-38 17c-1 1-2 1-2 0z"
            />
          </svg>
          <span className="brand-t">
            {/*{PRODUCT.brandPrefix ? `${PRODUCT.brandPrefix} ` : ''} */}
            <b>{PRODUCT.brandName}</b>
          </span>
        </span>
        <span className="tb-sep" />
        <TitleField />
        <span className="tb-new">
          <NewDiagramButton />
        </span>
        {phone ? (
          <span className="tb-group m-history">
            <IconButton icon="undo" title={`Undo (${mod()}Z)`} disabled={!canUndo} onClick={undo} />
            <IconButton icon="redo" title={`Redo (${mod()}⇧Z)`} disabled={!canRedo} onClick={redo} />
          </span>
        ) : null}
      </div>

      <div className="tb-centre">
        <div className="tb-group tb-well">
          {TOOLS.map((t) => (
            <IconButton
              key={t.tool}
              icon={t.icon}
              title={`${t.label} (${t.key})`}
              active={tool === t.tool}
              onClick={() => setTool(t.tool)}
            />
          ))}
          <ShapeDrop />
        </div>

        <span className="tb-sep" />

        <div className="tb-group tb-well">
          <IconButton
            icon="undo"
            title={`Undo (${mod()}Z)`}
            disabled={!canUndo}
            onClick={undo}
          />
          <IconButton
            icon="redo"
            title={`Redo (${mod()}⇧Z)`}
            disabled={!canRedo}
            onClick={redo}
          />
        </div>

        {seg(
          "group",
          <div className="tb-group">
            <GroupButtons />
          </div>,
        )}
        {seg("zoom", <ZoomGroup />)}
      </div>

      <div className="tb-right">
        {void showGrid}
        {seg(
          "canvas",
          <div className="tb-group">
            <IconButton
              icon="magnet"
              title="Snap to grid & guides (⇧G)"
              active={snap}
              onClick={() => {
                const next = !snap
                toggle("snap")
                if (useUI.getState().snapGuides !== next) useUI.getState().toggleSnapGuides()
              }}
            />
          </div>,
          false,
        )}
        {seg(
          "routing",
          <div className="tb-group">
            <button
              type="button"
              className={"ibtn" + (avoid ? " active" : "")}
              title="Smart Route: keep connectors out of shapes and enable crossover hops (R)"
              aria-pressed={avoid}
              onClick={() => toggle("avoidObstacles")}
            >
              <Icon name="route" />
            </button>
            <button
              type="button"
              className={"ibtn" + (jumps ? " active" : "")}
              title="Crossovers: show hop-over bridges where connectors cross (J)"
              aria-pressed={jumps}
              onClick={() => toggle("edgeJumps")}
            >
              <Icon name="hop" />
            </button>
            {/* The reported defect: "there is no option to bring all connectors
                to front over the shape". A `group`/`lane`/`plane` has an opaque
                fill, so any connector crossing one is painted out; per-edge `z`
                could only rescue them one at a time. Off by default, so no
                existing document changes. Exports honour it too — the split is
                `view/edgeLayers.ts`, called by the canvas and the exporter. */}
            <button
              type="button"
              className={"ibtn" + (edgesFront ? " active" : "")}
              title="Connectors in front: paint every connector above every shape, on screen and in exports"
              aria-pressed={edgesFront}
              onClick={() => toggleConnectorsInFront()}
            >
              <Icon name="front" />
            </button>
            <div className="drop" ref={flowWrap}>
              <button
                type="button"
                className={"ibtn" + (flowOn && !flowPaused ? " active" : "")}
                title={flowOn ? (flowPaused ? "Flow paused — click to resume (F)" : "Flow active — click to pause (F)") : "Start animated flow (F)"}
                aria-pressed={flowOn && !flowPaused}
                onClick={() => {
                  if (!flowOn) {
                    useUI.getState().setFlowPaused(false)
                    useEditor.getState().setDocFlow('comet', 'sequential')
                  } else {
                    useUI.getState().toggleFlowPaused()
                  }
                }}
              >
                <Icon name="flow" />
              </button>
              <button
                type="button"
                className="ibtn caret"
                title="Flow controls — style, timing, scenario, stop"
                aria-expanded={flowOpen}
                onClick={() => setFlowOpen((o) => !o)}
              >
                <Icon name="chevronDown" size={12} />
              </button>
              {flowOpen ? (
                <div className="drop-menu" style={{ minWidth: 256, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span className="drop-gt" style={{ margin: 0 }}>Playback</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className={"ibtn has-label" + (flowOn && !flowPaused ? " active" : "")}
                        style={{ padding: '4px 8px', fontSize: 11 }}
                        onClick={() => {
                          if (!flowOn) {
                            useUI.getState().setFlowPaused(false)
                            useEditor.getState().setDocFlow('comet', flowMode)
                          } else {
                            useUI.getState().toggleFlowPaused()
                          }
                        }}
                      >
                        <span>{!flowOn ? "Start" : flowPaused ? "Resume" : "Pause"}</span>
                      </button>
                      <button
                        type="button"
                        className="ibtn has-label"
                        style={{ padding: '4px 8px', fontSize: 11 }}
                        disabled={!flowOn}
                        onClick={() => {
                          useUI.getState().setFlowPaused(false)
                          useEditor.getState().setDocFlow(undefined)
                        }}
                      >
                        <span>Stop</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="drop-gt" style={{ marginBottom: 4 }}>Style</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {([
                        ['comet', 'Comet'],
                        ['packets', 'Packets'],
                        ['dash', 'Dash'],
                        ['pulse', 'Pulse'],
                      ] as [Exclude<EdgeFlow, 'off'>, string][]).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={"ibtn has-label" + (docFlow === k ? " active" : "")}
                          style={{ flex: 1, justifyContent: 'center', padding: '5px 6px', fontSize: 11 }}
                          onClick={() => {
                            useUI.getState().setFlowPaused(false)
                            useEditor.getState().setDocFlow(k, flowMode)
                          }}
                        >
                          <span>{lbl}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="drop-gt" style={{ marginBottom: 4 }}>Colour</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {([
                        ['spectrum', 'Spectrum'],
                        ['edge', 'Connector colours'],
                      ] as const).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={"ibtn has-label" + ((doc.flowPalette ?? 'spectrum') === k ? " active" : "")}
                          style={{ flex: 1, justifyContent: 'center', padding: '5px 6px', fontSize: 11 }}
                          title={k === 'spectrum' ? 'A vivid colour per step (comet style)' : "Each comet takes its connector's own colour"}
                          onClick={() => {
                            useEditor.getState().setFlowPalette(k)
                            if (!flowOn) { useUI.getState().setFlowPaused(false); useEditor.getState().setDocFlow('comet', flowMode) }
                          }}
                        >
                          {k === 'spectrum' ? <span className="flow-swatch" aria-hidden="true" /> : null}
                          <span>{lbl}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="drop-gt" style={{ marginBottom: 4 }}>Timing</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className={"ibtn has-label" + (flowMode === 'sequential' ? " active" : "")}
                        style={{ flex: 1, justifyContent: 'center', padding: '5px 6px', fontSize: 11 }}
                        onClick={() => {
                          useEditor.getState().setFlowMode('sequential')
                          if (!flowOn) useEditor.getState().setDocFlow('comet', 'sequential')
                        }}
                      >
                        <span>Step-by-step</span>
                      </button>
                      <button
                        type="button"
                        className={"ibtn has-label" + (flowMode === 'simultaneous' ? " active" : "")}
                        style={{ flex: 1, justifyContent: 'center', padding: '5px 6px', fontSize: 11 }}
                        onClick={() => {
                          useEditor.getState().setFlowMode('simultaneous')
                          if (!flowOn) useEditor.getState().setDocFlow('comet', 'simultaneous')
                        }}
                      >
                        <span>All at once</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="drop-gt" style={{ marginBottom: 4 }}>Scenario (offline)</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {([
                        ['all', 'All paths'],
                        ['happy', 'Happy path'],
                        ['error', 'Errors'],
                      ] as const).map(([sc, lbl]) => (
                        <button
                          key={sc}
                          type="button"
                          className="ibtn has-label"
                          style={{ flex: 1, justifyContent: 'center', padding: '5px 6px', fontSize: 11 }}
                          onClick={() => {
                            useUI.getState().setFlowPaused(false)
                            useEditor.getState().applyFlowScenario(sc)
                          }}
                        >
                          <span>{lbl}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="ibtn has-label"
                      style={{ flex: 1, justifyContent: 'center', padding: '6px 6px', fontSize: 11 }}
                      title="Full-screen walkthrough of this page: animated flow, step-by-step tour, click to focus (Shift F5)"
                      onClick={() => { setFlowOpen(false); void openInteractiveStage() }}
                    >
                      <Icon name="play" size={12} />
                      <span>Walkthrough</span>
                    </button>
                    <button
                      type="button"
                      className="ibtn has-label"
                      style={{ flex: 1, justifyContent: 'center', padding: '6px 6px', fontSize: 11 }}
                      title="Download this page as one offline, animated HTML file"
                      onClick={() => { setFlowOpen(false); void exportDoc('html') }}
                    >
                      <Icon name="download" size={12} />
                      <span>Animated HTML</span>
                    </button>
                  </div>

                  {(() => {
                    const plan = computeFlowStages(doc)
                    const hasCustom = Object.values(doc.edges).some((e) => e.style?.flowStage !== undefined)
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, opacity: 0.78, paddingTop: 2, borderTop: '1px solid rgba(148,163,184,0.2)' }}>
                        <span>{plan.maxStage + 1} stages · {plan.cycleSec}s cycle</span>
                        {hasCustom ? (
                          <button
                            type="button"
                            className="ibtn has-label"
                            style={{ padding: '3px 6px', fontSize: 11 }}
                            onClick={() => useEditor.getState().resetFlowStages()}
                          >
                            <span>Auto-sequence</span>
                          </button>
                        ) : null}
                      </div>
                    )
                  })()}
                </div>
              ) : null}
            </div>
          </div>,
        )}
        {/* "The app is missing an option to put the diagram from horizontal
            to vertical, which is mandatory": the whole diagram re-laid in
            the chosen direction, the page fitted to it (`setOrientation`). */}
        {seg(
          "orient",
          <div className="tb-group">
            <button
              type="button"
              className={"ibtn" + (orientation === 'vertical' ? " active" : "")}
              title="Lay out top to bottom (vertical)"
              aria-pressed={orientation === 'vertical'}
              onClick={() => setOrientation('vertical')}
            >
              <Icon name="distV" />
            </button>
            <button
              type="button"
              className={"ibtn" + (orientation === 'horizontal' ? " active" : "")}
              title="Lay out left to right (horizontal)"
              aria-pressed={orientation === 'horizontal'}
              onClick={() => setOrientation('horizontal')}
            >
              <Icon name="distH" />
            </button>
          </div>,
        )}
        <span className="tb-sep" />
        {seg("view", <ViewToggles />)}
        {seg("appearance", <ViewAppearance />)}
        {hidden.size ? (
          <MoreMenu ids={SEG_ORDER.filter((id) => hidden.has(id))} render={(id) => segs.get(id)} phone={compact} />
        ) : null}

        <span className="tb-file">
          <span className="tb-sep" />
          <button
            type="button"
            className="ibtn"
            title={`Search all tools & commands (${mod()}K)`}
            onClick={() => useUI.getState().setCmd(true)}
            data-testid="tool-search-btn"
          >
            <Icon name="search" />
          </button>
          <span className="tb-sep" />

          <IconButton
            icon="save"
            title={`Save to Figures › My diagrams (${mod()}S)`}
            onClick={saveToLibrary}
            label="Save"
          />
          <IconButton
            icon="share"
            title="Copy a zero-backend shareable URL for this diagram"
            label="Share"
            onClick={() => {
              const st = useEditor.getState();
              const base = shareBase(window.location.href);
              const { meta: _, ...file } = st.diagramFile();
              const many = st.pages.length > 1;
              let what = many ? `, all ${st.pages.length} pages` : '';
              const url = many
                ? buildShareUrl(file, base).catch(() => { what = ' for this page only: all pages together are too long for a link. To share them all, export HTML'; return buildShareUrl(st.doc, base); })
                : buildShareUrl(st.doc, base);
              void url.then(async (link) => {
                window.history.replaceState(null, '', link.slice(link.indexOf('#')));
                try {
                  await navigator.clipboard.writeText(link);
                  useUI.getState().notify(`Share link copied${what}`);
                } catch {
                  useUI.getState().notify(`Share link ready in URL bar${what}`);
                }
              }).catch((err: unknown) => {
                useUI.getState().notify(err instanceof Error ? err.message : 'Could not build share link');
              });
            }}
          />
          <span className="tb-sep" />

          {/* AI lives in the right rail's Copilot tab and the libraries in the
              left rail (Assets searches them all), so the bar keeps to file
              actions. AssetsMenu stays exported for a surface that wants it. */}
          {/* bring in, then send out — the order (and arrows) people expect */}
          <ImportButton />
          <ExportMenu />
        </span>
      </div>
      <ViewLayer />
    </header>
  )
}
