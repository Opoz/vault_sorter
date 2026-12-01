/**
 * Writing a Bambu project (.3mf) for one Tower: its packed Plates, each part's mesh read from the user's own
 * Vault folder, and Bambu Studio's settings for the printer from a captured template (docs/adr/0003).
 * The file is streamed in pieces, so a project of a gigabyte never sits in memory at once.
 *
 * Layout and structure follow projects saved by Bambu Studio 2.x, and exports are checked by slicing them with
 * its command line: each mesh in its own model file with a unique object id, plates in a grid of
 * ceil(sqrt(n)) columns spaced 1.2 × the bed, per-part filament slot ("extruder") and supports.
 */
import { strToU8, Zip, ZipDeflate } from 'fflate'
import type { PrinterBed } from '../engine/fit'
import type { PackedPlate, PlacedItem } from '../engine/plates'
import type { Mesh } from './stl'

export interface BambuProjectInput {
  readonly plates: readonly PackedPlate[]
  readonly printer: PrinterBed
  /** Bambu Studio's full settings for the printer, with slots PLA (Body), PLA (Accent), TPU. */
  readonly settings: Record<string, unknown>
  readonly colours: { readonly body: string; readonly accent: string; readonly secondary: string }
  readonly tpuColour?: string
  /** Reads a part's mesh from the user's Vault folder. */
  readonly meshFor: (path: string) => Promise<Mesh>
  /** Called after each part is written, for progress. */
  readonly onProgress?: (done: number, total: number) => void
}

/** Receives the zip in pieces; awaited, so a slow disk slows the export instead of filling memory. */
export type Sink = (chunk: Uint8Array) => Promise<void>

const PLATE_STRIDE = 1.2
const NS =
  'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" ' +
  'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"'
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'

export async function writeBambuProject(input: BambuProjectInput, sink: Sink): Promise<void> {
  let pending = Promise.resolve()
  let failure: unknown
  const zip = new Zip((err, data) => {
    if (err) failure = err
    else pending = pending.then(() => sink(data))
  })
  const file = (name: string, content: string) => {
    const entry = new ZipDeflate(name, { level: 6 })
    zip.add(entry)
    entry.push(strToU8(content), true)
  }

  // Plates are spaced by the whole plate (from the settings), which can be wider than the area parts are
  // packed into: on dual-nozzle printers each nozzle reaches only part of the plate.
  const { width: W, depth: D } = plateSize(input.settings) ?? input.printer.bed
  const cols = Math.ceil(Math.sqrt(Math.max(1, input.plates.length)))
  const placed = input.plates.flatMap((plate, p) => plate.items.map((item) => ({ plate, p, item })))
  const objects: { id: number; meshId: number; file: string; item: PlacedItem; plate: number; tx: number; ty: number }[] = []

  for (const [n, { p, item }] of placed.entries()) {
    const meshId = 2 * n + 1
    const id = meshId + 1
    const fileName = `3D/Objects/object_${n + 1}.model`
    const tx = (p % cols) * W * PLATE_STRIDE + item.x
    const ty = -Math.floor(p / cols) * D * PLATE_STRIDE + item.y
    objects.push({ id, meshId, file: fileName, item, plate: p, tx, ty })

    const mesh = await input.meshFor(item.path)
    const entry = new ZipDeflate(fileName, { level: 6 })
    zip.add(entry)
    for (const piece of meshXml(mesh, item, meshId)) entry.push(strToU8(piece), false)
    entry.push(new Uint8Array(0), true)
    await pending // let the disk catch up before reading the next mesh
    if (failure) throw failure
    input.onProgress?.(n + 1, placed.length)
  }

  file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="gcode" ContentType="text/x.gcode"/>
</Types>`)
  file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/>
</Relationships>`)
  file('3D/_rels/3dmodel.model.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${objects.map((o, i) => ` <Relationship Target="/${o.file}" Id="rel-${i + 1}" Type="${MODEL_REL}"/>`).join('\n')}
</Relationships>`)
  file('3D/3dmodel.model', `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${NS}>
 <metadata name="Application">BambuStudio-${bambuVersion(input.settings)}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
${objects.map((o) => `  <object id="${o.id}" type="model">
   <components>
    <component p:path="/${o.file}" objectid="${o.meshId}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>`).join('\n')}
 </resources>
 <build>
${objects.map((o) => `  <item objectid="${o.id}" transform="1 0 0 0 1 0 0 0 1 ${num(o.tx)} ${num(o.ty)} 0" printable="1"/>`).join('\n')}
 </build>
</model>`)
  const slots = filamentSlots(input)
  file('Metadata/model_settings.config', modelSettings(input.plates, objects, slots.slotOf))
  file('Metadata/project_settings.config', JSON.stringify(projectSettings(input, slots), null, 4))
  zip.end()
  await pending
  if (failure) throw failure
}

/**
 * Bambu Studio only reads a project's plates and settings when the file says it was written by Bambu Studio,
 * so the project names the Bambu Studio version its settings were captured from.
 */
function bambuVersion(settings: Record<string, unknown>): string {
  return typeof settings.version === 'string' && settings.version ? settings.version : '02.00.00.00'
}

function plateSize(settings: Record<string, unknown>): { width: number; depth: number } | undefined {
  const area = settings.printable_area
  if (!Array.isArray(area) || area.length < 3) return undefined
  const pts = area.map((p) => String(p).split('x').map(Number))
  const xs = pts.map(([x]) => x)
  const ys = pts.map(([, y]) => y)
  return { width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...ys) - Math.min(...ys) }
}

/**
 * Filament slots: 1 Primary (body), 2 Secondary, 3 Accent (all PLA), 4 TPU, then one per painted colour (issue #7),
 * in the order the plates first use them. Each added slot copies the template's PLA or TPU filament.
 */
const SLOT = { body: 1, secondary: 2, accent: 3 } as const
const TPU_SLOT = 4

interface Slots {
  readonly slotOf: (item: PlacedItem) => number
  /** Each slot's colour, slot 1 first. */
  readonly colours: readonly string[]
  /** For each slot after the template's four, which template filament (0-based) it copies. */
  readonly added: readonly number[]
}

function filamentSlots(input: BambuProjectInput): Slots {
  const colours = [input.colours.body, input.colours.secondary, input.colours.accent, input.tpuColour ?? '#1A1A1A']
  const added: number[] = []
  const painted = new Map<string, number>()
  const key = (item: PlacedItem) => `${item.material}|${item.colour!.toUpperCase()}`
  for (const plate of input.plates) {
    for (const item of plate.items) {
      if (!item.colour || painted.has(key(item))) continue
      colours.push(item.colour.toUpperCase())
      added.push(item.material === 'TPU' ? TPU_SLOT - 1 : SLOT.body - 1)
      painted.set(key(item), colours.length)
    }
  }
  const slotOf = (item: PlacedItem) => (item.colour ? painted.get(key(item))! : item.material === 'TPU' ? TPU_SLOT : SLOT[item.role])
  return { slotOf, colours, added }
}

/** Printer settings that can happen to have one value per filament but aren't per filament. */
const NOT_PER_FILAMENT = /^(machine_|bed_|wrapping_|print_compatible|printable_|head_wrap|upward_compatible|extruder_|start_end_points|wipe_tower_|flush_|filament_dev_ams_|filament_self_index$|nozzle_flush|nozzle_volume|nozzle_diameter)/

/**
 * The template's settings with more filaments, each a copy of the template filament named in `copies` (0-based).
 * Per-filament settings come in one value per filament, or one per filament and nozzle variant (grouped by
 * `filament_self_index`); flush volumes are a filament × filament matrix per nozzle.
 */
export function growFilaments(settings: Record<string, unknown>, copies: readonly number[]): Record<string, unknown> {
  const ids = settings.filament_settings_id ?? settings.filament_type
  if (!copies.length || !Array.isArray(ids)) return settings
  const n = ids.length
  const out: Record<string, unknown> = { ...settings }
  const self = Array.isArray(settings.filament_self_index) ? (settings.filament_self_index as string[]) : undefined
  const blocks = self && copies.map((c) => self.flatMap((v, i) => (v === String(c + 1) ? [i] : [])))
  for (const [key, value] of Object.entries(settings)) {
    if (!Array.isArray(value) || NOT_PER_FILAMENT.test(key)) continue
    if (value.length === n) out[key] = [...value, ...copies.map((c) => value[c])]
    else if (self && blocks && value.length === self.length) out[key] = [...value, ...blocks.flatMap((b) => b.map((i) => value[i]))]
  }
  if (self && blocks) out.filament_self_index = [...self, ...blocks.flatMap((b, k) => b.map(() => String(n + k + 1)))]
  const matrix = settings.flush_volumes_matrix
  if (Array.isArray(matrix) && matrix.length % (n * n) === 0) {
    const types = Array.isArray(settings.filament_type) ? (settings.filament_type as string[]) : ids.map(() => '')
    const N = n + copies.length
    const source = (i: number) => (i < n ? i : copies[i - n])
    const grown: unknown[] = []
    for (let e = 0; e < matrix.length / (n * n); e++) {
      const old = (r: number, c: number) => matrix[e * n * n + r * n + c]
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const [sr, sc] = [source(r), source(c)]
          if (r === c) grown.push(old(sr, sr))
          else if (sr !== sc) grown.push(old(sr, sc))
          else {
            // Two filaments copied from one: a colour change all the same, flushed like one between two of that type.
            const twin = types.findIndex((t, i) => i !== sr && t === types[sr])
            grown.push(twin >= 0 ? old(sr, twin) : old(sr, (sr + 1) % n))
          }
        }
      }
    }
    out.flush_volumes_matrix = grown
  }
  return out
}
const needsSupport = (path: string) => /\(turn on supports\)/i.test(path)
const fileName = (path: string) => path.split('/').pop()!

function modelSettings(plates: readonly PackedPlate[], objects: { id: number; meshId: number; item: PlacedItem; plate: number }[], slotOf: Slots['slotOf']): string {
  const objectXml = objects.map((o) => {
    const name = xml(safeName(fileName(o.item.path)))
    return `  <object id="${o.id}">
    <metadata key="name" value="${name}"/>
    <metadata key="extruder" value="${slotOf(o.item)}"/>${needsSupport(o.item.path) ? '\n    <metadata key="enable_support" value="1"/>' : ''}
    <part id="${o.meshId}" subtype="normal_part">
      <metadata key="name" value="${name}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
    </part>
  </object>`
  })
  const plateXml = plates.map((plate, p) => `  <plate>
    <metadata key="plater_id" value="${p + 1}"/>
    <metadata key="plater_name" value="${xml(safeName(plateName(plate)))}"/>
    <metadata key="locked" value="false"/>
${objects.filter((o) => o.plate === p).map((o) => `    <model_instance>
      <metadata key="object_id" value="${o.id}"/>
      <metadata key="instance_id" value="0"/>
    </model_instance>`).join('\n')}
  </plate>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${[...objectXml, ...plateXml].join('\n')}\n</config>`
}

function plateName(plate: PackedPlate): string {
  if (plate.material === 'TPU') return `Plate ${plate.index} - TPU`
  if (plate.colour) return `Plate ${plate.index} - ${plate.colour}`
  return `Plate ${plate.index} - ${plate.role === 'mixed' ? 'mixed colours' : `${plate.role === 'body' ? 'primary' : plate.role} colour`}`
}

/** Bambu Studio refuses any name containing these characters, with an error pop-up per name. */
const safeName = (s: string) => s.replace(/[<>:/\\|?*"]+/g, '-')

function projectSettings(input: BambuProjectInput, { slotOf, colours, added }: Slots): Record<string, unknown> {
  const settings: Record<string, unknown> = { ...growFilaments(input.settings, added), filament_colour: colours, filament_multi_colour: colours }
  // A wipe tower is only built where a plate changes filament. When none does, switch it off: left on, it
  // can collide with parts. When colours mix, every plate keeps it at the spot the packer kept free for it.
  const mixes = input.plates.some((plate) => new Set(plate.items.map(slotOf)).size > 1)
  if (!mixes) {
    settings.enable_prime_tower = '0'
  } else {
    // Each plate's tower is sized for its own filaments and tallest part, as Bambu Studio sizes it; the packer
    // kept at least that much clear.
    const spots = input.plates.map((p) => primeTowerSpot(input.settings, new Set(p.items.map(slotOf)).size, p.tallestMm ?? input.printer.height))
    settings.wipe_tower_x = spots.map((s) => String(s.x))
    settings.wipe_tower_y = spots.map((s) => String(s.y))
  }
  return settings
}

/** Bambu Studio's minimum wipe tower depth by tower height, mm (WipeTower::min_depth_per_height): tall towers are made deeper to stand. */
const MIN_DEPTH_BY_HEIGHT: readonly [number, number][] = [[5, 5], [100, 20], [250, 40], [350, 60]]

function minDepthForHeight(h: number): number {
  const t = MIN_DEPTH_BY_HEIGHT
  if (h <= t[0][0]) return t[0][1]
  for (let i = 1; i < t.length; i++) {
    if (h < t[i][0]) return t[i - 1][1] + ((h - t[i - 1][0]) / (t[i][0] - t[i - 1][0])) * (t[i][1] - t[i - 1][1])
  }
  return t[t.length - 1][1]
}

/** A setting's first value as a number (Bambu Studio keeps most settings as strings, some per filament). */
function setting(settings: Record<string, unknown>, key: string, fallback: number): number {
  const v = settings[key]
  const n = parseFloat(String(Array.isArray(v) ? v[0] : v))
  return Number.isFinite(n) ? n : fallback
}

function settingList(settings: Record<string, unknown>, key: string): number[] {
  const v = settings[key]
  return (Array.isArray(v) ? v : [v]).map((x) => parseFloat(String(x))).filter(Number.isFinite)
}

/**
 * The wipe tower Bambu Studio plans for a plate (issue #19): its side (it is square, brim left out) and brim, from
 * how many filaments the plate uses and its tallest part. Follows Bambu Studio's own pre-slice estimate
 * (PartPlate::estimate_wipe_tower_size), which it uses to place the tower before slicing and to keep it 15 mm
 * from the bed edges: a tall plate gets a deep tower (about 58 mm for a 314 mm part on the H2S), and when the
 * estimate ran past the back of the bed Bambu Studio pulled the tower forward onto the parts. Never smaller than
 * the towers measured in its G-code: about √(280 + 470 × colour changes per layer) mm.
 */
export function wipeTowerSize(settings: Record<string, unknown>, filaments: number, heightMm: number): { side: number; brim: number } {
  const n = Math.max(2, filaments)
  const twoNozzles = settingList(settings, 'nozzle_diameter').length === 2
  const primeVolume = settings.prime_volume_mode === 'Saving' ? 15 : Math.max(0, ...settingList(settings, 'filament_prime_volume'))
  const diameter = Math.max(1.75, ...settingList(settings, 'filament_diameter'))
  const changeVolume = (Math.max(0, ...settingList(settings, 'filament_change_length')) * Math.PI * diameter * diameter) / 4
  const volume = primeVolume * (twoNozzles ? n : n - 1) + (twoNozzles ? changeVolume * Math.floor(n / 2) : 0)
  const layer = setting(settings, 'layer_height', 0.2)
  const gap = setting(settings, 'prime_tower_infill_gap', 150) / 100
  const minDepth = minDepthForHeight(heightMm)
  let side: number
  if (String(settings.prime_tower_rib_wall ?? '1') !== '0') {
    const fromVolume = Math.sqrt((volume / layer) * gap)
    const depth = Math.max(minDepth, fromVolume)
    const rib = Math.min(setting(settings, 'prime_tower_rib_width', 8), depth / 2)
    side = rib / Math.SQRT2 + Math.max(depth + setting(settings, 'prime_tower_extra_rib_length', 0), fromVolume)
  } else {
    const width = setting(settings, 'prime_tower_width', 35)
    side = Math.max(width, minDepth, (volume / (layer * width)) * gap)
  }
  const measured = Math.sqrt(300 + 500 * (n - 1)) + 2
  const brimSetting = setting(settings, 'prime_tower_brim_width', -1)
  // Automatic brim (-1): 8 mm for towers 100 mm or taller, less below (WipeTower::get_auto_brim_by_height).
  const brim = brimSetting < 0 ? Math.min(8, (heightMm / 100) * 8) : brimSetting
  return { side: Math.max(side, measured), brim: Math.max(1, brim) }
}

/** Room kept clear around the wipe tower's brim, beyond it. */
const WIPE_TOWER_PAD_MM = 5
/** Bambu Studio keeps the wipe tower this far from the bed edges, brim left out (WIPE_TOWER_MARGIN). */
const WIPE_TOWER_EDGE_MM = 15

/**
 * Where the wipe tower goes on a plate and the area kept clear for it. Bambu Studio stands the tower with its
 * front-left corner at wipe_tower_x/y, growing right and back, brim all round. It goes in the front-right corner
 * (the door side), where the H3C's own template puts it: large parts pack at the back and small ones in front of
 * them, beside the tower rather than squeezed between it and the large parts. The tower stays where every nozzle
 * reaches and where Bambu Studio won't move it. Towers for fewer filaments or shorter parts share the corner, so
 * each lies inside the area kept for a bigger one.
 */
export function primeTowerSpot(settings: Record<string, unknown>, filaments: number, heightMm: number): { x: number; y: number; zone: [number, number][] } {
  const points = (area: unknown): number[][] =>
    (Array.isArray(area) ? area : String(area ?? '').split(',')).filter(Boolean).map((p) => String(p).split('x').map(Number))
  const bed = points(settings.printable_area)
  // The part of the bed every nozzle reaches.
  const areas = [bed, ...(Array.isArray(settings.extruder_printable_area) ? settings.extruder_printable_area.map(points) : [])].filter((a) => a.length >= 3)
  const maxX = Math.min(Infinity, ...areas.map((a) => Math.max(...a.map(([x]) => x))))
  const minY = Math.max(0, ...areas.map((a) => Math.min(...a.map(([, y]) => y))))
  const bedMaxX = Math.max(...bed.map(([x]) => x))
  const { side, brim } = wipeTowerSize(settings, filaments, heightMm)
  const around = brim + WIPE_TOWER_PAD_MM
  const x = Math.min(maxX - side - around, bedMaxX - side - WIPE_TOWER_EDGE_MM)
  const y = Math.max(minY + around, WIPE_TOWER_EDGE_MM)
  const [x0, y0, x1, y1] = [x - around, y - around, x + side + around, y + side + around]
  return { x, y, zone: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }
}

/**
 * The strips of the bed that only one nozzle of a two-nozzle printer reaches (the H2D's left nozzle stops at
 * x 325, its right one starts at x 25): parts on a plate whose filaments may go to either nozzle keep clear of
 * them, or Bambu Studio refuses the slice ("G-code in unprintable area of multi-extruder printers"). None on a
 * one-nozzle printer. Only the sides are checked: the nozzles' areas share their front and back.
 */
export function oneNozzleStrips(settings: Record<string, unknown>): [number, number][][] {
  const points = (area: unknown): number[][] =>
    (Array.isArray(area) ? area : String(area ?? '').split(',')).filter(Boolean).map((p) => String(p).split('x').map(Number))
  const nozzles = (Array.isArray(settings.extruder_printable_area) ? settings.extruder_printable_area.map(points) : []).filter((a) => a.length >= 3)
  if (nozzles.length < 2) return []
  const bed = points(settings.printable_area)
  const [bx0, bx1] = [Math.min(...bed.map(([x]) => x)), Math.max(...bed.map(([x]) => x))]
  const [by0, by1] = [Math.min(...bed.map(([, y]) => y)), Math.max(...bed.map(([, y]) => y))]
  const x0 = Math.max(...nozzles.map((a) => Math.min(...a.map(([x]) => x))))
  const x1 = Math.min(...nozzles.map((a) => Math.max(...a.map(([x]) => x))))
  const strip = (from: number, to: number): [number, number][] => [[from, by0], [to, by0], [to, by1], [from, by1]]
  return [...(x0 > bx0 ? [strip(bx0, x0)] : []), ...(x1 < bx1 ? [strip(x1, bx1)] : [])]
}

/**
 * The mesh, moved so its turning point sits at the origin and its bottom on z = 0, then turned. The build item
 * only translates it to its spot on its plate.
 */
function* meshXml(mesh: Mesh, item: PlacedItem, id: number): Generator<string> {
  const rad = (item.angleDeg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const px = mesh.min[0] + item.pivot[0]
  const py = mesh.min[1] + item.pivot[1]
  const pz = mesh.min[2]
  const v = mesh.vertices
  yield `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${NS}>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
  <object id="${id}" type="model">
   <mesh>
    <vertices>\n`
  const BATCH = 20000
  for (let start = 0; start < v.length / 3; start += BATCH) {
    let out = ''
    for (let i = start; i < Math.min(start + BATCH, v.length / 3); i++) {
      const dx = v[i * 3] - px
      const dy = v[i * 3 + 1] - py
      out += `     <vertex x="${num(dx * c - dy * s)}" y="${num(dx * s + dy * c)}" z="${num(v[i * 3 + 2] - pz)}"/>\n`
    }
    yield out
  }
  yield '    </vertices>\n    <triangles>\n'
  const t = mesh.triangles
  for (let start = 0; start < t.length / 3; start += BATCH) {
    let out = ''
    for (let i = start; i < Math.min(start + BATCH, t.length / 3); i++) {
      out += `     <triangle v1="${t[i * 3]}" v2="${t[i * 3 + 1]}" v3="${t[i * 3 + 2]}"/>\n`
    }
    yield out
  }
  yield '    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build/>\n</model>\n'
}

const num = (n: number) => String(Math.round(n * 1e5) / 1e5)
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
