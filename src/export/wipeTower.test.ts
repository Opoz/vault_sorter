/**
 * Plates as Bambu Studio sees them before slicing, with colours mixing (issue #19): on every plate that changes
 * filament, the wipe tower it plans there (its own size estimate, at the spot written for that plate) clears every
 * part. Bambu Studio's command line, which the slicing tests use, skips the G-code conflict check its window runs,
 * so this is the check that catches a tower slicing into a part.
 */
import { describe, expect, it } from 'vitest'
import printersJson from '../data/printers.json'
import type { PrinterBed } from '../engine/fit'
import type { Tower, Unit } from '../engine/model'
import { partsForTower } from '../engine/parts'
import { footprintOnPlate, materialOf, packPlates, SMALL_PART_MM } from '../engine/plates'
import { realCatalog } from '../engine/testing'
import { oneNozzleStrips, primeTowerSpot, wipeTowerSize } from './bambu3mf'

const templates = import.meta.glob<Record<string, unknown>>('../data/bambu/*.json', { eager: true, import: 'default' })
const drawer = (width: Unit['width']): Unit => ({ kind: 'drawer', width, baseplate: 'none', gearedRails: false, key: 'normal' })

const towers: Record<string, Tower> = {
  // As shared in the report: an L 4F flat sustainer over an L 4F drawer, bowl roof, casters.
  'L7 4F': {
    width: 'L', depth: 7, roof: 'bowl', bottom: 'casters', backbone: 'none',
    rows: [{ height: '4F', units: [drawer('L')] }, { height: '4F', units: [{ kind: 'sustainer', width: 'L', moduleType: 'flat' }] }],
  },
  'S 1F': {
    width: 'S', depth: 5, roof: 'grid', bottom: 'feet', backbone: 'none',
    rows: [{ height: '1F', units: [drawer('S')] }, { height: '1F', units: [{ kind: 'sustainer', width: 'S', moduleType: 'flat' }] }],
  },
  'M 2F': {
    width: 'M', depth: 5, roof: 'bowl', bottom: 'wheels', backbone: 'none',
    rows: [{ height: '2F', units: [drawer('M')] }, { height: '1F', units: [drawer('M')] }],
  },
}

const box = (pts: readonly (readonly [number, number])[]) => ({
  x0: Math.min(...pts.map(([x]) => x)), x1: Math.max(...pts.map(([x]) => x)),
  y0: Math.min(...pts.map(([, y]) => y)), y1: Math.max(...pts.map(([, y]) => y)),
})

describe('the wipe tower Bambu Studio plans, with colours mixing', () => {
  for (const id of ['h2s', 'h2d', 'x1-carbon', 'a2l']) {
    for (const [name, tower] of Object.entries(towers)) {
      const printer = printersJson.printers.find((p) => p.id === id) as unknown as PrinterBed
      const settings = templates[`../data/bambu/${id}.json`]
      // Towers too big for a printer are left out.
      let plates
      try {
        const lines = partsForTower(tower, { catalog: realCatalog, printer })
        const filaments = new Set(lines.filter((l) => materialOf(l.path) === 'PLA').map((l) => l.role)).size
        plates = packPlates(lines, {
          catalog: realCatalog, printer, allowColourMixing: true, edgeMarginMm: 1, wipeTowerZone: (h) => primeTowerSpot(settings, filaments, h).zone,
          mixingKeptClear: oneNozzleStrips(settings),
        })
      } catch { continue }

      it(`clears every part on the ${id}, ${name} tower`, () => {
        for (const plate of plates) {
          const used = new Set(plate.items.map((i) => i.colour ?? i.role)).size
          if (used < 2) continue
          const { x, y } = primeTowerSpot(settings, used, plate.tallestMm)
          const { side, brim } = wipeTowerSize(settings, used, plate.tallestMm)
          const t = { x0: x - brim, y0: y - brim, x1: x + side + brim, y1: y + side + brim }
          for (const item of plate.items) {
            const b = box(footprintOnPlate(item, realCatalog.get(item.path)))
            const clear = b.x1 <= t.x0 || b.x0 >= t.x1 || b.y1 <= t.y0 || b.y0 >= t.y1
            expect(clear, `plate ${plate.index}: ${item.path} under the tower`).toBe(true)
          }
        }
      })

      // Bambu Studio may give a mixing plate's filaments to either nozzle of a two-nozzle printer, so its parts stay
      // where both reach (x 25–325 on the H2D).
      it(`keeps the parts of a plate that mixes colours where every nozzle reaches, on the ${id}, ${name} tower`, () => {
        const strips = oneNozzleStrips(settings)
        for (const plate of plates) {
          if (new Set(plate.items.map((i) => i.colour ?? i.role)).size < 2) continue
          for (const item of plate.items) {
            const b = box(footprintOnPlate(item, realCatalog.get(item.path)))
            for (const s of strips.map(box)) {
              expect(b.x1 <= s.x0 || b.x0 >= s.x1, `plate ${plate.index}: ${item.path} where one nozzle can't reach`).toBe(true)
            }
          }
        }
      })

      // Checked on the reported tower only: on full plates (the S 1F tower's) small parts still fill gaps between
      // large ones.
      it.runIf(name === 'L7 4F')(`keeps small parts out from behind large ones on the ${id}, ${name} tower`, () => {
        for (const plate of plates) {
          const boxes = plate.items.map((item) => {
            const part = realCatalog.get(item.path)
            const b = box(footprintOnPlate(item, part))
            return { ...b, small: Math.max(b.x1 - b.x0, b.y1 - b.y0, part.size[2]) <= SMALL_PART_MM + 1e-6, path: item.path }
          })
          // A small part directly behind a large one (overlapping it across, further from the door).
          for (const s of boxes.filter((b) => b.small)) {
            for (const l of boxes.filter((b) => !b.small)) {
              const across = s.x0 < l.x1 && l.x0 < s.x1
              expect(across && s.y0 >= l.y1, `plate ${plate.index}: ${s.path} behind ${l.path}`).toBe(false)
            }
          }
        }
      })
    }
  }
})
