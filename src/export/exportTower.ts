/**
 * Exporting one Tower from the browser: pack its Parts onto Plates, then stream either a Bambu project (for
 * printers with a captured settings template, docs/adr/0003) or a zip of the STLs grouped by plate.
 */
import { strToU8, Zip, ZipPassThrough } from 'fflate'
import type { Catalog } from '../engine/catalog'
import type { PrinterBed } from '../engine/fit'
import type { Tower } from '../engine/model'
import { withPaint, type PaintedCounts } from '../engine/paintLines'
import { partsForTower, type PartLine } from '../engine/parts'
import { DENSITY_SPACING_MM, materialOf, packPlates, type Density, type PackedPlate } from '../engine/plates'
import templateIndex from '../data/bambu/index.json'
import { oneNozzleStrips, primeTowerSpot, writeBambuProject } from './bambu3mf'
import { meshReader, type VaultSource } from './vaultFolder'

const templateLoaders = import.meta.glob<Record<string, unknown>>(['../data/bambu/*.json', '!../data/bambu/index.json'], { import: 'default' })

/** Printers that have a captured Bambu Studio settings template. */
export const hasTemplate = (printerId: string) => printerId in templateIndex

/** The area kept clear for the wipe tower, by how many filaments share a plate and its tallest part, from a printer's settings. */
/** Where a plate's wipe tower goes, and what else a plate that mixes colours keeps clear, for a printer's settings. */
export interface WipeTowerPlan {
  readonly zone: (filaments: number, tallestMm: number) => [number, number][]
  readonly keptClear: readonly [number, number][][]
}
export const wipeTowerFor = (settings: Record<string, unknown>): WipeTowerPlan => ({
  zone: (filaments, tallestMm) => primeTowerSpot(settings, filaments, tallestMm).zone,
  keptClear: oneNozzleStrips(settings),
})

export async function loadTemplate(printerId: string): Promise<Record<string, unknown>> {
  const load = templateLoaders[`../data/bambu/${printerId}.json`]
  if (!load) throw new Error(`No Bambu Studio settings for this printer yet`)
  return load()
}

export interface ExportRequest {
  readonly tower: Tower
  readonly towerName: string
  readonly printer: PrinterBed & { readonly id: string }
  readonly catalog: Catalog
  readonly splitParts: 'auto' | 'whole' | 'split'
  readonly allowColourMixing: boolean
  readonly plateEdgeMm: number
  readonly plateDensity: Density
  readonly colours: { readonly body: string; readonly accent: string; readonly secondary: string }
  /** Copies painted another colour, by part file (issue #7): they print in that colour. */
  readonly painted?: PaintedCounts
  /** Print just this part (its path), one copy, e.g. to reprint one that failed or broke. */
  readonly only?: string
}

/** One copy of a single part from a parts list, for a reprint. */
export function onlyPart(lines: readonly PartLine[], path: string): PartLine[] {
  const line = lines.find((l) => l.path === path)
  if (!line) throw new Error('That part is no longer in this tower')
  return [{ ...line, qty: 1 }]
}

/** The plates a Tower will be printed on, with the reserved areas of the printer kept clear. */
export function platesFor(req: ExportRequest, wipeTower?: WipeTowerPlan): PackedPlate[] {
  const all = partsForTower(req.tower, { catalog: req.catalog, printer: req.printer, splitParts: req.splitParts })
  const lines = req.only ? onlyPart(all, req.only) : req.painted ? withPaint(all, req.painted, req.colours) : all
  // The wipe tower grows with the PLA colours that may share a plate (issue #19).
  const filaments = new Set(lines.filter((l) => materialOf(l.path) === 'PLA').map((l) => l.colour ?? l.role)).size
  return packPlates(lines, {
    catalog: req.catalog, printer: req.printer, allowColourMixing: req.allowColourMixing, wipeTowerZone: wipeTower && ((tallestMm) => wipeTower.zone(filaments, tallestMm)), mixingKeptClear: wipeTower?.keptClear,
    edgeMarginMm: req.plateEdgeMm, spacingMm: DENSITY_SPACING_MM[req.plateDensity],
  })
}

/** Rough size of the finished Bambu project: about 9.5 bytes per triangle once compressed (checked against real exports). */
export function estimateProjectBytes(plates: readonly PackedPlate[], catalog: Catalog): number {
  const triangles = plates.reduce((n, p) => n + p.items.reduce((m, i) => m + (catalog.get(i.path).triangles ?? 0), 0), 0)
  return triangles * 9.5 + 100_000
}

type Writable = { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }

/** Chromium can stream to a file the user picks; other browsers build the file in memory and download it. */
export const canStreamToFile = () => typeof window !== 'undefined' && 'showSaveFilePicker' in window

async function chooseFile(suggestedName: string, description: string, extension: string, mime: string): Promise<Writable> {
  if (!canStreamToFile()) return downloadWhenDone(suggestedName, mime)
  const handle = await (window as unknown as {
    showSaveFilePicker(o: object): Promise<{ createWritable(): Promise<Writable> }>
  }).showSaveFilePicker({ suggestedName, types: [{ description, accept: { [mime]: [extension] } }] })
  return handle.createWritable()
}

/** Collects the file in memory and hands it to the browser as a download once complete. */
function downloadWhenDone(name: string, mime: string): Writable {
  let chunks: Uint8Array[] = []
  return {
    async write(data) { chunks.push(data) },
    async close() {
      const url = URL.createObjectURL(new Blob(chunks as BlobPart[], { type: mime }))
      chunks = []
      const a = Object.assign(document.createElement('a'), { href: url, download: name })
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    },
    async abort() { chunks = [] },
  }
}

const safeName = (s: string) => s.replace(/[<>:"/\\|?*]+/g, '-').trim()

/** Saves a Bambu project for the Tower. Shows the save picker, so call it from a click. */
export async function saveBambuProject(req: ExportRequest, folder: VaultSource, onProgress: (done: number, total: number) => void) {
  const out = await chooseFile(`${safeName(req.towerName)} - ${req.printer.name.replace('Bambu Lab ', '')}.3mf`, 'Bambu Studio project', '.3mf', 'model/3mf')
  try {
    const settings = await loadTemplate(req.printer.id)
    const plates = platesFor(req, req.allowColourMixing ? wipeTowerFor(settings) : undefined)
    await writeBambuProject(
      { plates, printer: req.printer, settings, colours: req.colours, meshFor: meshReader(folder), onProgress },
      (chunk) => out.write(chunk),
    )
    await out.close()
  } catch (e) {
    await out.abort().catch(() => {})
    throw e
  }
}

/** Saves one part's STL as it is, for a reprint. Shows the save picker, so call it from a click. */
export async function saveSingleStl(req: ExportRequest & { only: string }, folder: VaultSource) {
  const name = req.only.split('/').pop()!
  const out = await chooseFile(name, 'STL file', '.stl', 'model/stl')
  try {
    await out.write(new Uint8Array(await (await folder.readFile(req.only)).arrayBuffer()))
    await out.close()
  } catch (e) {
    await out.abort().catch(() => {})
    throw e
  }
}

/** Saves the Tower's STLs in a zip, one folder per plate. Shows the save picker, so call it from a click. */
export async function saveStlZip(req: ExportRequest, folder: VaultSource, onProgress: (done: number, total: number) => void) {
  const out = await chooseFile(`${safeName(req.towerName)} - STLs.zip`, 'Zip of STL files', '.zip', 'application/zip')
  try {
    const plates = platesFor(req)
    const total = plates.reduce((n, p) => n + p.items.length, 0)
    let pending = Promise.resolve()
    let failure: unknown
    const zip = new Zip((err, data) => {
      if (err) failure = err
      else pending = pending.then(() => out.write(data))
    })
    let done = 0
    for (const plate of plates) {
      const kind = plate.material === 'TPU' ? 'TPU' : plate.colour ? plate.colour.replace('#', 'colour ') : plate.role === 'mixed' ? 'mixed colours' : `${plate.role} colour`
      const dir = `Plate ${String(plate.index).padStart(2, '0')} - ${kind}`
      const used = new Map<string, number>()
      for (const item of plate.items) {
        const name = item.path.split('/').pop()!
        const n = (used.get(name) ?? 0) + 1
        used.set(name, n)
        const entry = new ZipPassThrough(`${dir}/${n > 1 ? name.replace(/\.stl$/i, ` (${n}).stl`) : name}`)
        zip.add(entry)
        entry.push(new Uint8Array(await (await folder.readFile(item.path)).arrayBuffer()), true)
        await pending
        if (failure) throw failure
        onProgress(++done, total)
      }
    }
    const readme = new ZipPassThrough('READ ME.txt')
    zip.add(readme)
    readme.push(strToU8(
      `${req.towerName} for the ${req.printer.name}: ${plates.length} plates.\n` +
      'Each folder is one plate. Parts marked "(Turn On Supports)" need supports; TPU parts print in TPU.\n' +
      'Made with Vault Planner, an unofficial planner for USSA\'s Vault.\n',
    ), true)
    zip.end()
    await pending
    if (failure) throw failure
    await out.close()
  } catch (e) {
    await out.abort().catch(() => {})
    throw e
  }
}
