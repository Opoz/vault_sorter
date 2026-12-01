import {
  DndContext, DragOverlay, KeyboardSensor, MeasuringStrategy, PointerSensor, pointerWithin, useDroppable, useSensor,
  useSensors, type CollisionDetection, type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { depthOptions } from './engine/depth'
import { towerDimensions } from './engine/dimensions'
import { filamentEstimate } from './engine/filament'
import { withPaint } from './engine/paintLines'
import { paintedCounts } from './ui/paintTargets'
import { hardwareForTower } from './engine/hardware'
import { partsForTower, UnavailableError } from './engine/parts'
import {
  addTower, moveUnit, placeUnit, removeUnit, toEngineTower, type DropTarget, type EditorLayout, type EditorTower, type UnitSpec,
} from './editor/layoutOps'
import { HEIGHTS, WIDTHS, type Depth, type Unit } from './engine/model'
import { catalog, printerLabel, printers, printerSource } from './ui/data'
import { belowBaseMm, HANDLE_MM, PULL_OUT, TALL_HANDLE_MM, towerHeightMm, TYRE_WIDTH_MM, WIDTH_MM } from './ui/dims'
import { Inspector, type TowerInfo } from './ui/Inspector'
import { Palette, PALETTE_SCALE } from './ui/Palette'
import { TowerView } from './ui/TowerView'
import { UnitBlock } from './ui/UnitBlock'
import { specKey } from './ui/text'
import { pickInScene, useEditor, withoutPart, type Editor } from './ui/useEditor'
import { paintedColour, paintPart, type PaintTarget } from './editor/paint'
import { PaintBar, type PaintSettings } from './ui/PaintBar'
import { rememberColour } from './ui/colour'
import { PaintContext, type PaintContextValue } from './ui/paintContext'

// three.js is large: only fetched when the 3D view is first opened.
const TowerScene = lazy(() => import('./ui/TowerScene'))
const VIEW_KEY = 'vault-planner:view'
function readView(): '2d' | '3d' {
  try { return window.localStorage.getItem(VIEW_KEY) === '3d' ? '3d' : '2d' } catch { return '2d' }
}

/**
 * Pixels per mm for the canvas: the tallest tower fills about three quarters of its height and every tower
 * fits across, within sensible limits.
 */
function useCanvasScale(layout: EditorLayout) {
  const [size, setSize] = useState({ width: 800, height: 600 })
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    if (!el) return
    observer.current = new ResizeObserver(([entry]) =>
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.current.observe(el)
  }, [])
  const tallest = Math.max(400, ...layout.towers.map((t) =>
    towerHeightMm(t.rows, t.roof, t.bottom !== 'none') + belowBaseMm(t.bottom) +
      (t.pullOutHandle ? PULL_OUT.extendedMm : t.roof === 'grid' && t.topHandles !== 0 ? (t.tallTopHandle ? TALL_HANDLE_MM : HANDLE_MM).height : 0)))
  // Each tower's width, plus the wheels standing beside it; the extra 250 mm is the "Add a tower" spot.
  const across = layout.towers.reduce((sum, t) =>
    sum + (t.width ? WIDTH_MM[t.width] : 250) + (t.bottom === 'wheels' ? 2 * (TYRE_WIDTH_MM + 4) : 0), 0) + 250
  const gaps = (layout.towers.length + 1) * 80
  // Leave room for the drop gaps that open between rows during a drag, so the canvas never has to scroll then.
  const mostRows = Math.max(0, ...layout.towers.map((t) => t.rows.length))
  const fitHeight = Math.min(((size.height - 120 - 48 - mostRows * 14) * 0.85) / tallest, 1.4)
  const fitWidth = (size.width - gaps) / across
  // Shrink to fit every tower across, but not below a readable size (an S drawer still about 65 px wide): past
  // that, the canvas scrolls sideways.
  return { ref, scale: Math.max(0.3, Math.min(fitHeight, Math.max(fitWidth, 0.4))) }
}

/**
 * Drop on whatever is under the pointer, most specific first: a gap, slot or button, then a tower's
 * column (adds on top), and the bare canvas (new tower) only when nothing else is there.
 */
const dropRank = (id: string | number) => {
  const key = String(id)
  if (key === 'canvas') return 3
  if (key.startsWith('tower:')) return 2
  // Stacking on a column beats starting a new row on the same seam.
  if (key.startsWith('col:') || key.startsWith('colslot:')) return 0
  return 1
}
/** How close the pointer must come to the bin for it to pull the dragged unit in. */
const TRASH_PULL_PX = 100

const dropUnderPointer: CollisionDetection = (args) => {
  // The bin pulls a unit in from a little way off, so removing doesn't need precise aim.
  const bin = args.droppableRects.get('trash')
  const p = args.pointerCoordinates
  if (bin && p) {
    const dx = Math.max(bin.left - p.x, 0, p.x - (bin.left + bin.width))
    const dy = Math.max(bin.top - p.y, 0, p.y - (bin.top + bin.height))
    const container = args.droppableContainers.find((c) => c.id === 'trash')
    if (container && Math.hypot(dx, dy) <= TRASH_PULL_PX) return [{ id: 'trash', data: { droppableContainer: container, value: 0 } }]
  }
  const hits = pointerWithin(args)
  if (hits.length === 0) return hits
  const best = Math.min(...hits.map((h) => dropRank(h.id)))
  return hits.filter((h) => dropRank(h.id) === best)
}

// Gaps open up between rows once a drag starts, so drop zones must be re-measured as the layout shifts.
const MEASURING = { droppable: { strategy: MeasuringStrategy.Always, frequency: 100 } }

interface DropNotice { x: number; y: number; text: string }

type DragData =
  | { type: 'palette'; spec: UnitSpec }
  | { type: 'unit'; towerId: string; unitId: string; spec: UnitSpec }
type DropData =
  | { type: 'gap'; towerId: string; index: number }
  | { type: 'slot'; towerId: string; rowId: string; side?: 'left' | 'right'; floor?: number }
  | { type: 'column'; towerId: string; rowId: string; columnId: string; index?: number; floor?: number }
  | { type: 'newTower'; useEmptyTower?: boolean }
  | { type: 'trash' }

export default function App() {
  const editor = useEditor()
  const { layout, printer } = editor
  const [dragging, setDragging] = useState<DragData | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  )

  // Keyed on what the towers' info reads, not the whole layout, so renaming the layout doesn't recompute it (each
  // tower's depth options, parts and plates) on every keystroke.
  const { towers, splitParts, colours } = layout
  const info = useMemo(() => towerInfo(towers, splitParts, printer, colours), [towers, splitParts, printer, colours])
  // Incomplete towers: whether the units placed so far fit, so a misfit shows before the last gap is filled.
  const partial = useMemo(() => new Map(towers.filter((t) => !info.get(t.id)?.choice)
    .flatMap((t) => { const why = partialFit(t, printer, splitParts); return why ? [[t.id, why] as const] : [] })), [towers, splitParts, printer, info])
  const paletteFit = useMemo(() => unitFitByPrinter(printer, layout.splitParts), [printer, layout.splitParts])
  const { ref: canvasRef, scale } = useCanvasScale(layout)
  const [dropNotice, setDropNotice] = useState<DropNotice | null>(null)
  const [overTrash, setOverTrash] = useState(false)
  // The canvas element, for placing the bin over it.
  const [canvasElement, setCanvasElement] = useState<HTMLElement | null>(null)
  const trackCanvas = useCallback((el: HTMLElement | null) => { setCanvasElement(el); canvasRef(el) }, [canvasRef])
  const [view, setViewState] = useState(readView)
  const setView = (v: '2d' | '3d') => {
    setViewState(v)
    try { window.localStorage.setItem(VIEW_KEY, v) } catch { /* a convenience only */ }
  }
  const sceneTowers = useMemo(() => towers.map((tower) => ({ tower, depth: info.get(tower.id)?.depth ?? tower.depth ?? 4 })), [towers, info])
  // Painting parts (issue #7): a click paints the part instead of selecting it.
  const [painting, setPainting] = useState(false)
  const [paintSettings, setPaintSettings] = useState<PaintSettings>({ colour: '#c0392b', scope: 'one' })
  const onPaint = useCallback((towerId: string, target: PaintTarget) => {
    // Remembered as a recent colour once it's used, not at every step of dragging through the picker.
    const result = paintPart(editor.layout, towerId, target, paintSettings.colour, paintSettings.scope)
    if (result.ok && paintSettings.colour) rememberColour(paintSettings.colour)
    editor.apply(result)
  }, [editor, paintSettings])
  const paintContext = useMemo((): PaintContextValue => ({
    painting,
    colourOf: (towerId, target) => { const t = towers.find((x) => x.id === towerId); return t ? paintedColour(t, target) : undefined },
    onPaint,
    depthOf: (towerId) => info.get(towerId)?.depth ?? towers.find((t) => t.id === towerId)?.depth ?? undefined,
  }), [painting, towers, onPaint, info])
  const paintBar = <PaintBar painting={painting} settings={paintSettings} onToggle={setPainting} onChange={setPaintSettings} />

  // Opening a share link (#share=…), on load or pasted into a tab already open: import it once, then take it out
  // of the address so a reload doesn't import it again.
  const openShared = useRef(editor.openShared)
  useEffect(() => { openShared.current = editor.openShared })
  useEffect(() => {
    const check = () => {
      const match = window.location.hash.match(/^#share=(.+)$/)
      if (!match) return
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      openShared.current(match[1])
    }
    check()
    window.addEventListener('hashchange', check)
    return () => window.removeEventListener('hashchange', check)
  }, [])

  useEffect(() => {
    if (!dropNotice) return
    const timer = setTimeout(() => setDropNotice(null), 4500)
    return () => clearTimeout(timer)
  }, [dropNotice])

  function onDragStart(e: DragStartEvent) {
    setDragging((e.active.data.current as DragData) ?? null)
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null)
    setOverTrash(false)
    const drag = e.active.data.current as DragData | undefined
    const drop = e.over?.data.current as DropData | undefined
    if (!drag || !drop) return
    if (drop.type === 'trash') {
      if (drag.type === 'unit') editor.apply(removeUnit(layout, drag.towerId, drag.unitId))
      return
    }
    let base: EditorLayout = layout
    let towerId: string
    let target: DropTarget
    const emptyTower = layout.towers.find((t) => t.rows.length === 0)
    if (drop.type === 'newTower' && drop.useEmptyTower && emptyTower) {
      // Dropping on the bare canvas fills an empty tower before starting another one.
      towerId = emptyTower.id
      target = { kind: 'newRow', index: 0 }
    } else if (drop.type === 'newTower') {
      const created = addTower(layout)
      if (!created.ok) return
      base = created.layout
      towerId = base.towers[base.towers.length - 1].id
      target = { kind: 'newRow', index: 0 }
    } else {
      towerId = drop.towerId
      target = drop.type === 'gap' ? { kind: 'newRow', index: drop.index }
        : drop.type === 'column' ? { kind: 'onColumn', rowId: drop.rowId, columnId: drop.columnId, index: drop.index, floor: drop.floor }
        : { kind: 'beside', rowId: drop.rowId, side: drop.side, floor: drop.floor }
    }
    const result = drag.type === 'palette'
      ? placeUnit(base, towerId, target, drag.spec)
      : moveUnit(base, drag.towerId, drag.unitId, towerId, target)
    const pointer = e.activatorEvent as PointerEvent
    if (!result.ok && typeof pointer.clientX === 'number') {
      // Explain a refused drop right where it happened, not in a corner of the screen.
      setDropNotice({ x: pointer.clientX + e.delta.x, y: pointer.clientY + e.delta.y, text: result.reason })
      return
    }
    setDropNotice(null)
    if (editor.apply(result) && drag.type === 'palette') editor.setSelection({ type: 'tower', towerId })
  }

  function addFromPalette(spec: UnitSpec) {
    let base = layout
    let tower = editor.selection ? base.towers.find((t) => t.id === editor.selection!.towerId) : base.towers.at(-1)
    if (!tower) {
      const created = addTower(base)
      if (!created.ok) return
      base = created.layout
      tower = base.towers.at(-1)!
    }
    editor.apply(placeUnit(base, tower.id, { kind: 'newRow', index: tower.rows.length }, spec))
  }

  return (
    <div className="app">
      <TopBar editor={editor} />
      {!editor.persistent && (
        <p className="banner">This browser isn't letting the page save, so layouts last only until you close the tab.</p>
      )}
      {editor.unreadable.length > 0 && (
        <p className="banner">{editor.unreadable.length} saved layout(s) couldn't be read and were skipped.</p>
      )}
      <PaintContext.Provider value={paintContext}>
      <DndContext sensors={sensors} collisionDetection={dropUnderPointer} measuring={MEASURING} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}
        onDragOver={(e) => setOverTrash(e.over?.id === 'trash')}>
        <div className="workbench">
          <Palette colours={layout.colours} onAdd={addFromPalette} fit={paletteFit} printerName={printerLabel(printer)} />
          {view === '3d' ? (
            <main className="canvas canvas-3d" aria-label="Towers in 3D">
              <ViewToggle view={view} onChange={setView} />
              {paintBar}
              <Suspense fallback={<p className="scene3d-loading">Loading the 3D view…</p>}>
                <TowerScene
                  towers={sceneTowers}
                  colours={layout.colours}
                  printer={printer}
                  splitParts={layout.splitParts}
                  focusUnitId={editor.selection?.type === 'unit' ? editor.selection.unitId : undefined}
                  picked={editor.selection?.part ? { towerId: editor.selection.towerId, path: editor.selection.part } : undefined}
                  onPick={(towerId, unitId, path) => editor.setSelection(pickInScene(editor.selection, towerId, unitId, path))}
                  onClear={() => editor.setSelection(null)}
                  onUnpick={() => editor.setSelection(withoutPart(editor.selection))}
                  painting={painting}
                  onPaint={onPaint}
                />
              </Suspense>
            </main>
          ) : (
          <Canvas
            canvasRef={trackCanvas}
            active={dragging !== null}
            hint={(() => {
              const empty = layout.towers.findIndex((t) => t.rows.length === 0)
              return empty >= 0 ? `Drop to start tower ${empty + 1}` : 'Drop to start a new tower'
            })()}
            onClickEmpty={() => editor.setSelection(null)}>
            <ViewToggle view={view} onChange={setView} />
            {paintBar}
            <div className="towers">
              {layout.towers.map((tower, i) => {
                const t = info.get(tower.id)
                return (
                  <TowerView
                    key={tower.id}
                    tower={tower}
                    index={i}
                    colours={layout.colours}
                    scale={scale}
                    depth={t?.depth}
                    heightMm={t?.dimensions?.heightMm}
                    fitState={fitState(t) === 'incomplete' && partial.get(tower.id) ? 'none' : fitState(t)}
                    fitWhy={fitState(t) === 'none' ? fitWhy(tower, t, printer, layout.splitParts) : partial.get(tower.id)}
                    selection={editor.selection}
                    dragging={dragging !== null}
                    onSelect={editor.setSelection}
                    onDuplicate={editor.duplicateUnit}
                    onCopyColumn={editor.duplicateColumn}
                    onCopyOnto={editor.copyUnitOnto}
                    dragWidth={dragging && 'spec' in dragging ? dragging.spec.width : undefined}
                  />
                )
              })}
              <NewTowerDrop
                active={dragging !== null}
                onAdd={() => {
                  const r = addTower(layout)
                  if (editor.apply(r) && r.ok) editor.setSelection({ type: 'tower', towerId: r.layout.towers.at(-1)!.id })
                }}
              />
            </div>
            <div className="floor" aria-hidden="true" />
            {dragging?.type === 'unit' && <Trash canvas={canvasElement} />}
          </Canvas>
          )}
          <aside className="inspector">
            {editor.notice && (
              <p className="notice" role="status">
                {editor.notice}
                <button type="button" className="link" onClick={() => editor.setNotice(null)}>Dismiss</button>
              </p>
            )}
            <Inspector editor={editor} info={info} />
          </aside>
        </div>
        {/* Rendered at the top of the page, outside the scrolling canvas, so moving it repaints cleanly. */}
        {createPortal(
          <DragOverlay dropAnimation={null} className={`drag-preview${overTrash ? ' is-binned' : ''}`}>
            {dragging && (
              <UnitBlock {...dragging.spec} colours={layout.colours} scale={dragging.type === 'palette' ? Math.max(PALETTE_SCALE, scale) : scale} />
            )}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
      </PaintContext.Provider>
      {dropNotice && (
        <p className="drop-notice" role="alert" style={{ left: dropNotice.x, top: dropNotice.y }}>
          {dropNotice.text}
        </p>
      )}
      <footer className="footer">
        An unofficial planner for USSA's Vault. You need your own copy of the Vault files to print anything.
        Printer sizes from Bambu Studio ({printerSource.split('@')[1]?.slice(0, 7)}).
      </footer>
    </div>
  )
}

/** Switch between the 2D drawing and the 3D view. */
function ViewToggle({ view, onChange }: { view: '2d' | '3d'; onChange: (v: '2d' | '3d') => void }) {
  return (
    <div className="view-toggle" role="group" aria-label="View">
      <button type="button" aria-pressed={view === '2d'} onClick={() => onChange('2d')}>2D</button>
      <button type="button" aria-pressed={view === '3d'} onClick={() => onChange('3d')}>3D</button>
    </div>
  )
}

function TopBar({ editor }: { editor: Editor }) {
  const { layout, layouts } = editor
  return (
    <header className="topbar">
      <h1 className="brand">Vault Planner</h1>
      <div className="layout-picker">
        <label className="sr-only" htmlFor="layout-select">Layout</label>
        <select id="layout-select" value={layout.id} onChange={(e) => editor.open(e.target.value)}>
          {layouts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <button type="button" onClick={editor.create}>New layout</button>
        <button type="button" onClick={() => editor.duplicate(layout.id)}>Duplicate</button>
        <ShareButton editor={editor} />
        <button
          type="button"
          className="danger"
          onClick={() => { if (window.confirm(`Delete "${layout.name}"? This can't be undone.`)) editor.remove(layout.id) }}
        >
          Delete
        </button>
      </div>
      <label className="printer-picker">
        <span>Printer</span>
        <select value={editor.printer.id} onChange={(e) => editor.setPrinterId(e.target.value)}>
          {printers.map((p) => (
            <option key={p.id} value={p.id}>{printerLabel(p)} ({p.bed.width} × {p.bed.depth} × {p.height} mm)</option>
          ))}
        </select>
      </label>
    </header>
  )
}

/**
 * Copies a link to the current layout; if the browser won't allow copying, shows the link to copy by hand. The
 * button itself says the link was copied: the notice in the side panel can be out of sight (scrolled away, or
 * below the drawing on a phone).
 */
function ShareButton({ editor }: { editor: Editor }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2500)
    return () => clearTimeout(t)
  }, [copied])
  async function share() {
    const link = editor.shareLink()
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      editor.setNotice(`Link to "${editor.layout.name}" copied. Anyone with it can open their own copy of this layout.`)
    } catch {
      window.prompt('Copy this link to share the layout:', link)
    }
  }
  return (
    <button type="button" className={copied ? 'is-copied' : undefined} onClick={share} aria-live="polite">
      {copied ? 'Link copied ✓' : 'Share'}
    </button>
  )
}

function Canvas({ canvasRef, active, hint, onClickEmpty, children }: {
  canvasRef: (el: HTMLElement | null) => void
  active: boolean
  hint: string
  onClickEmpty: () => void
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: 'canvas', data: { type: 'newTower', useEmptyTower: true } })
  const ref = useCallback((el: HTMLElement | null) => { setNodeRef(el); canvasRef(el) }, [setNodeRef, canvasRef])
  return (
    <main
      ref={ref}
      className={`canvas${active ? ' is-dragging' : ''}${active && isOver ? ' is-over' : ''}`}
      aria-label="Towers"
      onClick={(e) => {
        // Empty space deselects, including the empty part of a tower's column; a tower's name selects it.
        const el = e.target as HTMLElement
        if (el === e.currentTarget || el.classList.contains('towers')) onClickEmpty()
      }}
    >
      {children}
      {active && isOver && <p className="canvas-hint">{hint}</p>}
    </main>
  )
}

function NewTowerDrop({ active, onAdd }: { active: boolean; onAdd: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'new-tower', data: { type: 'newTower' } })
  return (
    <button ref={setNodeRef} type="button" className={`new-tower${active ? ' is-active' : ''}${isOver ? ' is-over' : ''}`} onClick={onAdd}>
      {active ? 'Drop to start a new tower' : 'Add a tower'}
    </button>
  )
}

/**
 * The bin, shown while a placed unit is dragged, in the canvas's top right corner, which towers (standing on the
 * floor) leave empty, so its pull never steals a drop meant for a tower. It's rendered outside the canvas (fixed):
 * inside the transformed, scrolling canvas its hit area didn't line up with where it was drawn.
 */
function Trash({ canvas }: { canvas: HTMLElement | null }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'trash', data: { type: 'trash' } })
  const box = canvas?.getBoundingClientRect()
  if (!box) return null
  return createPortal(
    <div
      ref={setNodeRef}
      className={`trash${isOver ? ' is-over' : ''}`}
      style={{ left: box.right - TRASH_SIZE_PX - 32, top: box.top + 32, width: TRASH_SIZE_PX, height: TRASH_SIZE_PX }}
    >
      <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
      </svg>
      <span>{isOver ? 'Let go to remove' : 'Drop to remove'}</span>
    </div>,
    document.body,
  )
}
const TRASH_SIZE_PX = 128

function towerInfo(towers: EditorLayout['towers'], splitParts: EditorLayout['splitParts'], printer: Editor['printer'], colours: EditorLayout['colours']): Map<string, TowerInfo> {
  const map = new Map<string, TowerInfo>()
  const options = { catalog, printer, splitParts }
  for (const tower of towers) {
    const probe = toEngineTower(tower, 3)
    if (!probe) {
      map.set(tower.id, {})
      continue
    }
    const { depth: _ignored, ...withoutDepth } = probe
    try {
      const choice = depthOptions(withoutDepth, options)
      const depth = tower.depth ?? choice.suggested
      const built = depth ? { ...probe, depth } : undefined
      const parts = built ? partsForTower(built, options) : undefined
      // Painted copies (issue #7), counted from the 3D layout, which names every copy.
      const painted = parts && depth && tower.paint ? paintedCounts(tower, depth, printer, splitParts) : undefined
      map.set(tower.id, {
        choice, depth, parts, painted,
        hardware: hardwareForTower(probe),
        grams: parts ? filamentEstimate(painted ? withPaint(parts, painted, colours) : parts, catalog) : undefined,
        dimensions: built ? towerDimensions(built, options) : undefined,
      })
    } catch (e) {
      map.set(tower.id, { error: e instanceof UnavailableError ? e.message : String(e) })
    }
  }
  return map
}

/**
 * For the palette: the largest depth at which each Unit's own parts fit the printer, or null if none does.
 * Roof and base are left out, since they depend on the tower, not the unit.
 */
function unitFitByPrinter(printer: Editor['printer'], splitParts: EditorLayout['splitParts']) {
  const fit = new Map<string, Depth | null>()
  for (const kind of ['drawer', 'sustainer'] as const) {
    for (const width of WIDTHS) {
      for (const height of HEIGHTS) {
        if (width === 'XL' && height !== '1F') continue
        const unit: Unit = kind === 'drawer'
          ? { kind, width, baseplate: 'none', gearedRails: false, key: 'normal' }
          : { kind, width, moduleType: 'flat' }
        const choice = depthOptions(
          { width, roof: 'none', bottom: 'none', backbone: 'none', rows: [{ height, units: [unit] }] },
          { catalog, printer, splitParts },
        )
        fit.set(specKey({ kind, width, height }), choice.suggested ?? null)
      }
    }
  }
  return fit
}


/**
 * Why a built tower doesn't fit the printer, for the drawing: which units have a part that's too big (each with
 * the reason), and a one-line summary of the worst part. Uses the chosen depth, or the shallowest if none fits.
 */
export interface FitWhy {
  readonly summary: string
  readonly units: ReadonlyMap<string, string>
}

function fitWhy(tower: EditorTower, t: TowerInfo | undefined, printer: Editor['printer'], splitParts: EditorLayout['splitParts']): FitWhy | undefined {
  const option = t?.choice && (t.choice.options.find((o) => o.depth === t.depth) ?? t.choice.options[0])
  if (!option || option.fits) return undefined
  if (option.unavailable) return { summary: option.unavailable, units: new Map() }
  const reason = (b: (typeof option.blockers)[number]) =>
    `${b.path.split('/').pop()!.replace(/\.stl$/i, '')}: ${b.fit.limitedBy === 'height' ? 'too tall' : 'too big'} by ${(-b.fit.spareMm).toFixed(1)} mm`
  const units = new Map<string, string>()
  for (const row of tower.rows) {
    for (const column of row.columns) {
      for (const unit of column.units) {
        // The unit's own parts, from a tower holding just this unit.
        const alone = { width: unit.width, depth: option.depth, roof: 'none' as const, bottom: 'none' as const, backbone: 'none' as const,
          rows: [{ height: unit.height, units: [unit] }] }
        let paths: Set<string>
        try { paths = new Set(partsForTower(alone, { catalog, printer, splitParts }).map((l) => l.path)) } catch { continue }
        const own = option.blockers.filter((b) => paths.has(b.path))
        if (own.length) units.set(unit.id, own.map(reason).join('; '))
      }
    }
  }
  const worst = option.blockers[0]
  const more = option.blockers.length - 1
  return { summary: `${reason(worst)}${more > 0 ? `, and ${more} more` : ''}`, units }
}

/**
 * For a Tower that isn't finished yet (a Row still has a gap): whether the Units already placed fit the printer,
 * each checked on its own. It doesn't fit when no depth fits them all, or the chosen depth doesn't. The roof and
 * base are only checked once the Tower is complete.
 */
function partialFit(tower: EditorTower, printer: Editor['printer'], splitParts: EditorLayout['splitParts']): FitWhy | undefined {
  const units = tower.rows.flatMap((r) => r.columns.flatMap((c) => c.units))
  if (!tower.width || units.length === 0) return undefined
  const options = { catalog, printer, splitParts }
  const perUnit = units.map((unit) => ({
    unit,
    choice: depthOptions({ width: unit.width, roof: 'none', bottom: 'none', backbone: 'none', rows: [{ height: unit.height, units: [unit] }] }, options),
  }))
  const depths = perUnit[0].choice.options.map((o) => o.depth)
  const fitsAll = (depth: Depth) => perUnit.every(({ choice }) => choice.options.find((o) => o.depth === depth)?.fits)
  if (tower.depth ? fitsAll(tower.depth) : depths.some(fitsAll)) return undefined
  // Explain at the chosen depth, or the shallowest one.
  const depth = tower.depth ?? depths[0]
  const blocked = new Map<string, string>()
  const all: string[] = []
  for (const { unit, choice } of perUnit) {
    const option = choice.options.find((o) => o.depth === depth)
    if (!option || option.fits) continue
    const reasons = option.unavailable ? [option.unavailable] : option.blockers.map((b) =>
      `${b.path.split('/').pop()!.replace(/\.stl$/i, '')}: ${b.fit.limitedBy === 'height' ? 'too tall' : 'too big'} by ${(-b.fit.spareMm).toFixed(1)} mm`)
    blocked.set(unit.id, reasons.join('; '))
    all.push(...reasons)
  }
  if (all.length === 0) {
    // Each unit fits at some depth, but no single depth fits them all.
    return { summary: 'No one depth fits all of these units', units: blocked }
  }
  return { summary: `${all[0]}${all.length > 1 ? `, and ${all.length - 1} more` : ''}`, units: blocked }
}

function fitState(t: TowerInfo | undefined): 'fits' | 'tight' | 'none' | 'incomplete' {
  if (!t?.choice) return 'incomplete'
  const chosen = t.choice.options.find((o) => o.depth === t.depth)
  if (!chosen) return 'none'
  if (!chosen.fits) return 'none'
  return chosen.tight.length ? 'tight' : 'fits'
}
