import { useEffect, useMemo, useRef, useState } from 'react'
import type { Tower } from '../engine/model'
import type { PaintedCounts } from '../engine/paintLines'
import type { PackedPlate } from '../engine/plates'
import { platesDone, type Printed } from '../engine/progress'
import { changePrinted } from '../editor/layoutOps'
import {
  canStreamToFile, estimateProjectBytes, hasTemplate, loadTemplate, platesFor, saveBambuProject, saveSingleStl, saveStlZip, wipeTowerFor, type ExportRequest,
} from '../export/exportTower'
import type { VaultFolder } from '../export/vaultFolder'
import { catalog, printerLabel, type Printer } from './data'
import type { Editor } from './useEditor'
import { useVaultFolder } from './useVaultFolder'

/** Building a file in memory (browsers that can't stream to disk) gets risky above this size. */
const MEMORY_WARNING_BYTES = 1.5e9

const sizeText = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`)
const cancelled = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/** Spools one AMS holds, and the most AMS units a Bambu printer takes. */
const AMS_SLOTS = 4
const MAX_AMS_SLOTS = 16

export function ExportPanel({ editor, tower, towerId, towerName, painted, reprint, onReprintDone }: {
  editor: Editor; tower: Tower; towerId: string; towerName: string
  /** Copies painted another colour, by part file (issue #7). */
  painted?: PaintedCounts
  /** A part chosen in the parts list to print on its own (its path), e.g. after one failed or broke. */
  reprint?: string
  onReprintDone: () => void
}) {
  const printer: Printer = editor.printer
  const vault = useVaultFolder()
  const { folder, remembers } = vault
  const [progress, setProgress] = useState<{ done: number; total: number; what: string } | null>(null)
  const [message, setMessage] = useState<{ kind: 'done' | 'error'; text: string } | null>(null)

  const req: ExportRequest = {
    tower, towerName, printer, catalog,
    splitParts: editor.layout.splitParts,
    allowColourMixing: editor.layout.allowColourMixing,
    plateEdgeMm: editor.layout.plateEdgeMm,
    plateDensity: editor.layout.plateDensity,
    colours: editor.layout.colours,
    painted,
  }
  // With colours mixing, the plates keep the wipe tower's corner clear, as the saved project does: that needs the
  // printer's Bambu Studio settings, loaded when needed.
  const mixing = editor.layout.allowColourMixing && hasTemplate(printer.id)
  const [template, setTemplate] = useState<{ id: string; settings: Record<string, unknown> } | null>(null)
  useEffect(() => {
    if (!mixing || template?.id === printer.id) return
    let live = true
    loadTemplate(printer.id).then((settings) => { if (live) setTemplate({ id: printer.id, settings }) }).catch(() => {})
    return () => { live = false }
  }, [mixing, printer.id, template?.id])
  const towerSettings = mixing && template?.id === printer.id ? template.settings : undefined
  const [plates, packError] = useMemo((): [PackedPlate[] | undefined, string | undefined] => {
    try { return [platesFor(req, towerSettings ? wipeTowerFor(towerSettings) : undefined), undefined] } catch (e) { return [undefined, e instanceof Error ? e.message : String(e)] }
  }, [towerSettings, tower, printer, painted, editor.layout.colours, editor.layout.splitParts, editor.layout.allowColourMixing, editor.layout.plateEdgeMm, editor.layout.plateDensity]) // eslint-disable-line react-hooks/exhaustive-deps
  // PLA colours the tower prints in: the Colour roles it uses and each painted colour.
  const plaColours = plates ? new Set(plates.flatMap((p) => p.items.filter((i) => i.material === 'PLA').map((i) => i.colour ?? i.role))).size : 0
  const templated = hasTemplate(printer.id)
  const printed = editor.layout.towers.find((t) => t.id === towerId)?.printed ?? {}
  const estimate = plates ? estimateProjectBytes(plates, catalog) : 0

  const fail = (e: unknown) => { if (!cancelled(e)) setMessage({ kind: 'error', text: e instanceof Error ? e.message : String(e) }) }

  async function pick() {
    setMessage(null)
    try { await vault.pick() } catch (e) { fail(e) }
  }

  async function allow(f: VaultFolder) {
    try { await vault.allow(f) } catch (e) { fail(e) }
  }

  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (reprint) box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [reprint])

  async function saveOne(path: string, kind: 'project' | 'stl') {
    if (folder.kind !== 'ready') return
    setMessage(null)
    const part = path.split('/').pop()!.replace(/\.stl$/i, '')
    try {
      if (kind === 'project') {
        const what = `Writing ${part}`
        await saveBambuProject({ ...req, only: path, towerName: `${towerName} - ${part}` }, folder.source, (done, total) => setProgress({ done, total, what }))
      } else {
        await saveSingleStl({ ...req, only: path }, folder.source)
      }
      setMessage({ kind: 'done', text: `Saved ${part}, one copy${kind === 'project' ? ' on one plate, ready to slice' : ''}.` })
      onReprintDone()
    } catch (e) {
      fail(e)
    } finally {
      setProgress(null)
    }
  }

  async function save(kind: 'project' | 'zip') {
    if (folder.kind !== 'ready') return
    setMessage(null)
    const what = kind === 'project' ? 'Writing the Bambu project' : 'Writing the STL zip'
    try {
      const onProgress = (done: number, total: number) => setProgress({ done, total, what })
      if (kind === 'project') await saveBambuProject(req, folder.source, onProgress)
      else await saveStlZip(req, folder.source, onProgress)
      setMessage({
        kind: 'done',
        text: kind === 'project'
          ? `Saved. Open it in Bambu Studio: ${plates?.length ?? ''} plates, ready to slice.`
          : 'Saved. Each folder in the zip is one plate.',
      })
    } catch (e) {
      fail(e)
    } finally {
      setProgress(null)
    }
  }

  const busy = progress !== null
  return (
    <div className="summary export">
      <h3>Print files</h3>
      {plates && <p className="size-line">{plates.length} plates{templated ? `, about ${sizeText(estimate)}` : ''}</p>}
      {plates && plates.filter((p) => p.edgeMm < editor.layout.plateEdgeMm - 0.01).map((p) => (
        <p key={p.index} className="small export-warning">
          Plate {p.index}: {p.items[0].path.split('/').pop()!.replace(/\.stl$/i, '')} only fits {p.edgeMm.toFixed(1)} mm
          from the edge (you chose {editor.layout.plateEdgeMm} mm), so it prints on a plate of its own.
        </p>
      ))}

      {plaColours > AMS_SLOTS && (
        <p className="small export-warning" role="note">
          This tower prints in {plaColours} colours of PLA. One AMS holds {AMS_SLOTS}
          {plaColours > MAX_AMS_SLOTS
            ? `, and even ${MAX_AMS_SLOTS / AMS_SLOTS} AMS units hold only ${MAX_AMS_SLOTS}: some colours will need swapping by hand between plates.`
            : `: you'll need ${Math.ceil(plaColours / AMS_SLOTS)} AMS units, or to swap spools by hand between plates.`}
        </p>
      )}

      {plates && <PlateChecklist plates={plates} printed={printed} onChange={(delta) => editor.apply(changePrinted(editor.layout, towerId, delta))} />}

      <p className="small folder-line">
        {folder.kind === 'checking' && 'Looking for your Vault folder…'}
        {folder.kind === 'none' && (remembers
          ? 'Parts are read from your own copy of the Vault files. Nothing is uploaded.'
          : 'Parts are read from your own copy of the Vault files. Your browser may ask to "upload" the folder: nothing leaves your computer.')}
        {folder.kind === 'needs-permission' && <>Vault folder: <strong>{folder.folder.name}</strong>. The browser needs your OK to read it again.</>}
        {folder.kind === 'ready' && <>Vault folder: <strong>{folder.source.name}</strong>{remembers ? '' : ' (choose it again next visit)'}</>}
      </p>
      <div className="panel-actions inline">
        {folder.kind === 'none' && <button type="button" onClick={pick}>Choose your Vault folder</button>}
        {folder.kind === 'needs-permission' && <button type="button" onClick={() => allow(folder.folder)}>Allow reading {folder.folder.name}</button>}
        {folder.kind === 'ready' && !busy && <button type="button" className="link" onClick={pick}>Change folder</button>}
      </div>

      {!templated && (
        <p className="small muted">
          Bambu Studio settings for the {printerLabel(printer)} haven't been added yet, so you can save the STLs grouped by plate and arrange them in Bambu Studio yourself.
        </p>
      )}
      {reprint && (
        <div ref={box} className="reprint" role="group" aria-label="Reprint one part">
          <p className="small"><strong>Print just {reprint.split('/').pop()!.replace(/\.stl$/i, '')}</strong>: one copy, with this tower's colours and printer settings.</p>
          <div className="panel-actions inline">
            {templated && (
              <button type="button" className="primary" disabled={folder.kind !== 'ready' || busy} onClick={() => saveOne(reprint, 'project')}>
                Save Bambu project
              </button>
            )}
            <button type="button" disabled={folder.kind !== 'ready' || busy} onClick={() => saveOne(reprint, 'stl')}>Save STL</button>
            <button type="button" className="link" onClick={onReprintDone}>Cancel</button>
          </div>
          {folder.kind !== 'ready' && <p className="small muted">Choose your Vault folder above first: the part is read from it.</p>}
        </div>
      )}
      {templated && !canStreamToFile() && estimate > MEMORY_WARNING_BYTES && (
        <p className="small export-warning">
          This browser builds the file in memory before downloading it, and at about {sizeText(estimate)} that may fail. Chrome or Edge can save it straight to disk.
        </p>
      )}
      <div className="panel-actions inline">
        {templated && (
          <button type="button" className="primary" disabled={folder.kind !== 'ready' || busy || !plates} onClick={() => save('project')}>
            Save Bambu project
          </button>
        )}
        <button type="button" disabled={folder.kind !== 'ready' || busy || !plates} onClick={() => save('zip')}>
          Save STLs (zip)
        </button>
      </div>

      {!busy && (folder.kind !== 'ready' || !plates) && (
        <p className="small muted">
          {folder.kind !== 'ready'
            ? 'Saving is available once the Vault folder is chosen: the parts are read from it.'
            : `Saving isn't available: this tower's parts couldn't be laid out on plates (${packError ?? 'unknown reason'}).`}
        </p>
      )}
      {progress && (
        <div className="progress" role="status">
          <span>{progress.what}: part {progress.done} of {progress.total}</span>
          <progress max={progress.total} value={progress.done} />
        </div>
      )}
      {message && <p className={`small ${message.kind === 'error' ? 'export-error' : 'export-done'}`} role="status">{message.text}</p>}
    </div>
  )
}

/**
 * Each plate with a "printed" switch. Marking a plate adds its parts to the tower's print progress (never past
 * what the parts list asks for); unmarking takes them away again.
 */
function PlateChecklist({ plates, printed, onChange }: {
  plates: readonly PackedPlate[]; printed: Printed; onChange: (delta: Record<string, number>) => void
}) {
  const done = platesDone(plates, printed)
  const wanted = new Map<string, number>()
  for (const p of plates) for (const it of p.items) wanted.set(it.path, (wanted.get(it.path) ?? 0) + 1)
  const toggle = (i: number) => {
    const delta: Record<string, number> = {}
    for (const it of plates[i].items) delta[it.path] = (delta[it.path] ?? 0) + (done[i] ? -1 : 1)
    if (!done[i]) {
      for (const path of Object.keys(delta)) delta[path] = Math.min(delta[path], (wanted.get(path) ?? 0) - (printed[path] ?? 0))
    }
    onChange(delta)
  }
  return (
    <details className="parts plate-list">
      <summary>Plates printed: {done.filter(Boolean).length} of {plates.length}</summary>
      <ul>
        {plates.map((p, i) => (
          <li key={p.index}>
            <label className="check">
              <input type="checkbox" checked={done[i]} onChange={() => toggle(i)} />
              Plate {p.index} <span className="muted">· {p.material === 'TPU' ? 'TPU' : p.colour ? <><span className="swatch" style={{ background: p.colour }} aria-hidden="true" />{p.colour}</> : p.role === 'body' ? 'primary' : p.role} · {p.items.length} part{p.items.length === 1 ? '' : 's'}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  )
}
