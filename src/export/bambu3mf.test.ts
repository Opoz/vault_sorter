import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createCatalog, type PartMeasure } from '../engine/catalog'
import type { PartLine } from '../engine/parts'
import { packPlates } from '../engine/plates'
import { growFilaments, oneNozzleStrips, primeTowerSpot, wipeTowerSize, writeBambuProject } from './bambu3mf'
import type { Mesh } from './stl'

// Box-shaped stand-in parts, so every position can be checked exactly.
const BOXES: Record<string, [number, number, number]> = {
  'A/Module.stl': [200, 150, 60],
  'A/Box.stl': [180, 140, 40],
  'A/Key (Turn On Supports).stl': [30, 20, 15],
  'A/Facade.stl': [160, 50, 8],
  'A/Runner.stl': [150, 20, 10],
  'A/Tyre (TPU).stl': [160, 160, 40],
}
const part = (path: string): PartMeasure => {
  const [x, y, z] = BOXES[path]
  return { path, size: [x, y, z], volume: x * y * z, area: 2 * (x * y + y * z + x * z), outline: [[0, 0], [x, 0], [x, y], [0, y]] }
}
const catalog = createCatalog({ source: 'test', parts: Object.keys(BOXES).map(part) })
const box = (path: string, at: [number, number, number] = [5, -3, 100]): Mesh => {
  const [sx, sy, sz] = BOXES[path]
  const [ox, oy, oz] = at
  const p = [0, 1].flatMap((k) => [0, 1].flatMap((j) => [0, 1].map((i) => [ox + i * sx, oy + j * sy, oz + k * sz])))
  const f = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]]
  return {
    vertices: Float32Array.from(p.flat()),
    triangles: Uint32Array.from(f.flat()),
    min: Float32Array.from(at),
    max: Float32Array.from([ox + sx, oy + sy, oz + sz]),
  }
}

const H2S = { name: 'Bambu Lab H2S', bed: { width: 340, depth: 320 }, height: 340 }
const settings = { printer_settings_id: 'Bambu Lab H2S 0.4 nozzle', filament_colour: ['#000', '#000', '#000'], filament_multi_colour: ['#000', '#000', '#000'] }
const lines: PartLine[] = [
  { path: 'A/Module.stl', qty: 2, role: 'body', source: 't', flags: [] },
  { path: 'A/Box.stl', qty: 2, role: 'body', source: 't', flags: [] },
  { path: 'A/Key (Turn On Supports).stl', qty: 3, role: 'secondary', source: 't', flags: [] },
  { path: 'A/Runner.stl', qty: 2, role: 'accent', source: 't', flags: [] },
  { path: 'A/Facade.stl', qty: 2, role: 'body', source: 't', flags: [] },
  { path: 'A/Tyre (TPU).stl', qty: 2, role: 'body', source: 't', flags: [] },
]

async function exportProject(parts: PartLine[] = lines, allowColourMixing = false) {
  const plates = packPlates(parts, { catalog, printer: H2S, allowColourMixing })
  const chunks: Uint8Array[] = []
  await writeBambuProject(
    { plates, printer: H2S, settings, colours: { body: '#D3D5D2', accent: '#8A8F93', secondary: '#2F3236' }, meshFor: async (path) => box(path) },
    async (chunk) => { chunks.push(chunk) },
  )
  const zip = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) { zip.set(c, at); at += c.length }
  const files = unzipSync(zip)
  const text = (name: string) => strFromU8(files[name])
  return { plates, files, text }
}

const attrs = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}\\b([^>]*)/?>`, 'g'))].map((m) => Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])))

describe('writeBambuProject', () => {
  it('writes the files Bambu Studio expects, one mesh file per placed part', async () => {
    const { plates, files } = await exportProject()
    const placed = plates.reduce((n, p) => n + p.items.length, 0)

    for (const name of ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', '3D/_rels/3dmodel.model.rels', 'Metadata/model_settings.config', 'Metadata/project_settings.config']) {
      expect(files[name], name).toBeDefined()
    }
    expect(Object.keys(files).filter((n) => n.startsWith('3D/Objects/'))).toHaveLength(placed)
  })

  it('lists each plate with exactly its parts, on the right filament slot, with supports only where the files ask', async () => {
    const { plates, text } = await exportProject()
    const config = text('Metadata/model_settings.config')
    const objects = [...config.matchAll(/<object id="(\d+)">([\s\S]*?)<\/object>/g)].map((m) => ({
      id: m[1],
      name: m[2].match(/key="name" value="([^"]*)"/)![1],
      slot: m[2].match(/key="extruder" value="(\d)"/)![1],
      support: /key="enable_support" value="1"/.test(m[2]),
    }))
    const plateBlocks = [...config.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => [...m[1].matchAll(/key="object_id" value="(\d+)"/g)].map((x) => x[1]))

    expect(plateBlocks).toHaveLength(plates.length)
    plates.forEach((plate, i) => {
      const names = plateBlocks[i].map((id) => objects.find((o) => o.id === id)!.name).sort()
      expect(names).toEqual(plate.items.map((it) => it.path.split('/').pop()).sort())
    })
    for (const o of objects) {
      expect(o.slot, o.name).toBe(o.name.includes('(TPU)') ? '4' : o.name.startsWith('Key') ? '2' : o.name.startsWith('Runner') ? '3' : '1')
      expect(o.support, o.name).toBe(o.name.includes('(Turn On Supports)'))
    }
  })

  it('fills in the layout colours for the primary, secondary and accent slots', async () => {
    const { text } = await exportProject()
    const s = JSON.parse(text('Metadata/project_settings.config'))

    expect(s.filament_colour.slice(0, 3)).toEqual(['#D3D5D2', '#2F3236', '#8A8F93'])
    expect(s.filament_multi_colour.slice(0, 3)).toEqual(['#D3D5D2', '#2F3236', '#8A8F93'])
  })

  // Bambu Studio refuses names containing <>:/\|?*" with an error pop-up per name.
  it('names plates and parts without characters Bambu Studio refuses', async () => {
    const { text } = await exportProject()
    const names = [...text('Metadata/model_settings.config').matchAll(/key="(?:plater_name|name)" value="([^"]*)"/g)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) expect(name, name).not.toMatch(/[<>:/\\|?*"]|&quot;/)
  })

  // Bambu Studio only reads plates and settings from a file that says Bambu Studio wrote it.
  it('identifies the file as a Bambu Studio project', async () => {
    const { text } = await exportProject()
    expect(text('3D/3dmodel.model')).toMatch(/<metadata name="Application">BambuStudio-/)
  })

  // A wipe tower is only needed when a plate changes filament; left on, it collides with parts.
  it('turns the wipe tower off when every plate prints in one filament', async () => {
    const { text } = await exportProject()
    expect(JSON.parse(text('Metadata/project_settings.config')).enable_prime_tower).toBe('0')
  })

  // Bambu Studio lays plates out in a grid, columns = ceil(sqrt(plates)), 1.2 × the bed apart; plate 2 of a
  // two-plate project sits 408 mm right of plate 1 on the H2S (seen in a project Bambu Studio saved).
  it('puts every part inside its own plate on the bed, sitting on the plate', async () => {
    const { plates, text } = await exportProject()
    const model = text('3D/3dmodel.model')
    const config = text('Metadata/model_settings.config')
    const items = attrs(model, 'item')
    const components = attrs(model, 'component')
    const cols = Math.ceil(Math.sqrt(plates.length))
    const plateOf = new Map<string, number>()
    ;[...config.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].forEach((m, i) => {
      for (const x of m[1].matchAll(/key="object_id" value="(\d+)"/g)) plateOf.set(x[1], i)
    })

    for (const item of items) {
      const [, , , , , , , , , tx, ty, tz] = item.transform.split(' ').map(Number)
      const comp = components.find((c) => c['objectid'] === String(Number(item.objectid) - 1))!
      const mesh = text(comp['p:path'].slice(1))
      const verts = [...mesh.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map((v) => [+v[1] + tx, +v[2] + ty, +v[3] + tz])
      const i = plateOf.get(item.objectid)!
      const ox = (i % cols) * H2S.bed.width * 1.2
      const oy = -Math.floor(i / cols) * H2S.bed.depth * 1.2

      expect(Math.min(...verts.map((v) => v[2]))).toBeCloseTo(0, 3)
      for (const [x, y] of verts) {
        expect(x).toBeGreaterThanOrEqual(ox - 0.01)
        expect(x).toBeLessThanOrEqual(ox + H2S.bed.width + 0.01)
        expect(y).toBeGreaterThanOrEqual(oy - 0.01)
        expect(y).toBeLessThanOrEqual(oy + H2S.bed.depth + 0.01)
      }
    }
  })
})

describe('writeBambuProject with painted parts', () => {
  const painted: PartLine[] = [
    ...lines.filter((l) => !/Facade|Box/.test(l.path)),
    { path: 'A/Facade.stl', qty: 1, role: 'body', source: 't', flags: [] },
    { path: 'A/Facade.stl', qty: 1, role: 'body', source: 't', flags: [], colour: '#C0392B' },
    { path: 'A/Box.stl', qty: 2, role: 'body', source: 't', flags: [], colour: '#2E86DE' },
  ]
  const objectsOf = (config: string) => [...config.matchAll(/<object id="(\d+)">([\s\S]*?)<\/object>/g)].map((m) => ({
    name: m[2].match(/key="name" value="([^"]*)"/)![1],
    slot: m[2].match(/key="extruder" value="(\d+)"/)![1],
  }))

  it('gives each painted colour a filament slot after the TPU one, and names its plates by colour', async () => {
    const { text } = await exportProject(painted)
    const s = JSON.parse(text('Metadata/project_settings.config'))
    expect(s.filament_colour).toEqual(['#D3D5D2', '#2F3236', '#8A8F93', '#1A1A1A', '#C0392B', '#2E86DE'])
    const objects = objectsOf(text('Metadata/model_settings.config'))
    expect(objects.filter((o) => o.name === 'Box.stl').map((o) => o.slot)).toEqual(['6', '6'])
    expect(objects.filter((o) => o.name === 'Facade.stl').map((o) => o.slot).sort()).toEqual(['1', '5'])
    expect(text('Metadata/model_settings.config')).toMatch(/plater_name" value="Plate \d+ - #C0392B"/)
  })
})

describe('growFilaments', () => {
  // Shaped like the captured H2S template: 4 filaments (3 PLA, TPU), 3 nozzle variants each.
  const template = {
    filament_colour: ['#1', '#2', '#3', '#4'],
    filament_type: ['PLA', 'PLA', 'PLA', 'TPU'],
    filament_settings_id: ['PLA@H2S', 'PLA@H2S', 'PLA@H2S', 'TPU@H2S'],
    nozzle_temperature: ['220', '220', '220', '230', '230', '230', '220', '220', '220', '240', '240', '240'],
    filament_self_index: ['1', '1', '1', '2', '2', '2', '3', '3', '3', '4', '4', '4'],
    flush_volumes_matrix: ['0', '280', '280', '270', '280', '0', '280', '270', '280', '280', '0', '270', '120', '120', '120', '0'],
    flush_volumes_vector: ['140', '140', '140', '140', '140', '140', '140', '140'],
    printable_area: ['0x0', '340x0', '340x320', '0x320'],
    machine_max_speed_x: ['500', '200', '500', '200'],
    wipe_tower_x: ['15', '15'],
  }

  it('adds filaments copied from the ones they stand in for', () => {
    const s = growFilaments(template, [0, 3]) as Record<string, string[]>
    expect(s.filament_type).toEqual(['PLA', 'PLA', 'PLA', 'TPU', 'PLA', 'TPU'])
    expect(s.filament_settings_id.slice(4)).toEqual(['PLA@H2S', 'TPU@H2S'])
    expect(s.filament_self_index).toEqual([...template.filament_self_index, '5', '5', '5', '6', '6', '6'])
    expect(s.nozzle_temperature.slice(12)).toEqual(['220', '220', '220', '240', '240', '240'])
  })

  it('grows the flush matrix with the rows and columns of the filaments copied', () => {
    const m = (growFilaments(template, [0]) as Record<string, string[]>).flush_volumes_matrix
    expect(m).toHaveLength(25)
    const at = (r: number, c: number) => m[r * 5 + c]
    expect([at(4, 0), at(4, 1), at(4, 3), at(4, 4)]).toEqual(['280', '280', '270', '0'])
    expect([at(1, 4), at(3, 4)]).toEqual(['280', '120'])
    expect(at(1, 2)).toBe('280')
  })

  it('grows the flush matrix for each nozzle on printers with two', () => {
    const two = { ...template, flush_volumes_matrix: [...template.flush_volumes_matrix, ...template.flush_volumes_matrix] }
    expect((growFilaments(two, [0]) as Record<string, string[]>).flush_volumes_matrix).toHaveLength(50)
  })

  it('leaves printer settings that only happen to have four values alone', () => {
    const s = growFilaments(template, [0, 0]) as Record<string, string[]>
    expect(s.printable_area).toEqual(template.printable_area)
    expect(s.machine_max_speed_x).toEqual(template.machine_max_speed_x)
    expect(s.flush_volumes_vector).toEqual(template.flush_volumes_vector)
    expect(s.wipe_tower_x).toEqual(template.wipe_tower_x)
  })
})

// The wipe tower (issue #19). It stands with its front-left corner at wipe_tower_x/y, grows right and back, and
// has its brim all round. Before slicing, Bambu Studio sizes it by its own estimate (PartPlate::
// estimate_wipe_tower_size) and moves it to stay 15 mm from the bed edges; the slice then builds it there. On a
// plate of 314 mm parts that estimate is about 58 mm, and a tower at the back was pulled forward onto the parts.
describe('wipe tower', () => {
  const templates = import.meta.glob<Record<string, unknown>>('../data/bambu/*.json', { eager: true, import: 'default' })
  const template = (id: string) => templates[`../data/bambu/${id}.json`]
  const h2s = template('h2s')
  const h2d = template('h2d')
  const bounds = (zone: [number, number][]) => ({
    x0: Math.min(...zone.map(([x]) => x)), x1: Math.max(...zone.map(([x]) => x)),
    y0: Math.min(...zone.map(([, y]) => y)), y1: Math.max(...zone.map(([, y]) => y)),
  })

  it("matches Bambu Studio's estimate for a tall plate", () => {
    // Prime volume 45 (the TPU slot's, the largest), 0.2 mm layers, 150% gap: √(45 / 0.2 × 1.5) = 18.4 mm from
    // volume, raised to 52.8 mm for a 314 mm tower, plus the 8 mm rib / √2.
    expect(wipeTowerSize(h2s, 2, 314).side).toBeCloseTo(52.8 + 8 / Math.SQRT2, 1)
    expect(wipeTowerSize(h2s, 2, 314).brim).toBe(3)
  })

  it('is at least as big as the towers Bambu Studio printed', () => {
    for (const [n, measured] of [[2, 27.4], [3, 34.9], [5, 46.5]]) expect(wipeTowerSize(h2s, n, 20).side).toBeGreaterThanOrEqual(measured)
  })

  it('gives tall towers on automatic brim an 8 mm brim', () => {
    expect(wipeTowerSize(h2d, 2, 300).brim).toBe(8)
    expect(wipeTowerSize(h2d, 2, 50).brim).toBe(4)
  })

  it('keeps clear the tower, its brim and a margin on every side', () => {
    const { x, y, zone } = primeTowerSpot(h2s, 3, 100)
    const { side, brim } = wipeTowerSize(h2s, 3, 100)
    const b = bounds(zone)
    expect(x - b.x0).toBeGreaterThanOrEqual(brim + 5 - 1e-9)
    expect(y - b.y0).toBeGreaterThanOrEqual(brim + 5 - 1e-9)
    expect(b.x1 - x).toBeGreaterThanOrEqual(side + brim + 5 - 1e-9)
    expect(b.y1 - y).toBeGreaterThanOrEqual(side + brim + 5 - 1e-9)
  })

  it('stands in the front-right corner, where Bambu Studio leaves it, on every printer', () => {
    for (const id of ['h2s', 'h2d', 'h2c', 'h3c', 'x1-carbon', 'p2s', 'a2l', 'x2d']) {
      const s = template(id)
      const bed = (s.printable_area as string[]).map((p) => p.split('x').map(Number))
      const W = Math.max(...bed.map(([x]) => x)), D = Math.max(...bed.map(([, y]) => y))
      for (const n of [2, 3, 6]) {
        for (const h of [10, 120, 330]) {
          const { x, y, zone } = primeTowerSpot(s, n, h)
          const { side } = wipeTowerSize(s, n, h)
          const at = `${id}, ${n} filaments, ${h} mm`
          // Bambu Studio's legal range for the tower's corner: 15 mm from the edges, brim left out.
          expect(x, at).toBeGreaterThanOrEqual(15)
          expect(x + side, at).toBeLessThanOrEqual(W - 15 + 1e-9)
          expect(y, at).toBeGreaterThanOrEqual(15)
          expect(y + side, at).toBeLessThanOrEqual(D - 15 + 1e-9)
          // Front-right: nearer the front and the right than the back and the left.
          expect(y, at).toBeLessThan(D / 2)
          expect(x, at).toBeGreaterThan(W / 2 - side)
          // On the bed, clear of the printer's reserved corner.
          const b = bounds(zone)
          expect(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= W + 1e-9 && b.y1 <= D + 1e-9, at).toBe(true)
        }
      }
    }
  })

  it('keeps the tower where both nozzles of a two-nozzle printer reach', () => {
    const { x } = primeTowerSpot(h2d, 5, 330)
    expect(x).toBeGreaterThanOrEqual(25)
    expect(x + wipeTowerSize(h2d, 5, 330).side).toBeLessThanOrEqual(325)
  })

  it("puts a smaller tower inside a bigger one's area", () => {
    const big = bounds(primeTowerSpot(h2s, 4, 320).zone)
    for (const [n, h] of [[2, 10], [3, 200], [4, 100]]) {
      const small = bounds(primeTowerSpot(h2s, n, h).zone)
      expect(small.x0).toBeGreaterThanOrEqual(big.x0 - 1e-9)
      expect(small.y0).toBeGreaterThanOrEqual(big.y0 - 1e-9)
      expect(small.x1).toBeLessThanOrEqual(big.x1 + 1e-9)
      expect(small.y1).toBeLessThanOrEqual(big.y1 + 1e-9)
    }
  })

  it("sizes each plate's tower for that plate's filaments and tallest part", async () => {
    const lines: PartLine[] = [
      { path: 'A/Module.stl', qty: 1, role: 'body', source: 't', flags: [] },
      { path: 'A/Facade.stl', qty: 1, role: 'accent', source: 't', flags: [] },
    ]
    const settings = { ...h2s, filament_colour: ['#FFFFFF', '#000000', '#888888', '#222222'] }
    const plates = packPlates(lines, { catalog, printer: H2S, allowColourMixing: true, wipeTowerZone: (h) => primeTowerSpot(settings, 2, h).zone })
    const chunks: Uint8Array[] = []
    await writeBambuProject(
      { plates, printer: H2S, settings, colours: { body: '#D3D5D2', accent: '#8A8F93', secondary: '#2F3236' }, meshFor: async (path) => box(path) },
      async (chunk) => { chunks.push(chunk) },
    )
    const zip = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of chunks) { zip.set(c, at); at += c.length }
    const s = JSON.parse(strFromU8(unzipSync(zip)['Metadata/project_settings.config'])) as Record<string, unknown>
    const spot = primeTowerSpot(settings, 2, 60)
    expect((s.wipe_tower_x as string[]).map(Number)[0]).toBeCloseTo(spot.x)
    expect((s.wipe_tower_y as string[]).map(Number)[0]).toBeCloseTo(spot.y)
  })
})

describe('oneNozzleStrips', () => {
  const template = (id: string) => import.meta.glob<Record<string, unknown>>('../data/bambu/*.json', { eager: true, import: 'default' })[`../data/bambu/${id}.json`]
  it("marks the H2D's sides that only one nozzle reaches", () => {
    expect(oneNozzleStrips(template('h2d'))).toEqual([[[0, 0], [25, 0], [25, 320], [0, 320]], [[325, 0], [350, 0], [350, 320], [325, 320]]])
  })
  it('marks nothing on a one-nozzle printer', () => {
    expect(oneNozzleStrips(template('h2s'))).toEqual([])
  })
})
