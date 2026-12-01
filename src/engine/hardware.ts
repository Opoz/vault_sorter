/**
 * Hardware to buy for a Tower: bolts, rods, bearings, casters. Counts come from the Instructions Manual's
 * hardware list (p4), its illustrations (pp18–20) and its Modifications Assembly pages (pp39–55); disagreements
 * between pages are flagged, never resolved silently.
 */
import { boxesOf, FLOORS, rowFloors, unitsOf, type Tower, type Width } from './model'
import { backPieces, topHandleCount, type Flag } from './parts'

export interface HardwareLine {
  readonly item: string
  readonly qty: number
  /** Manual page(s) the count comes from. */
  readonly source: string
  readonly flags: readonly Flag[]
}

const ROD_MM: Record<Width, number> = { S: 248, M: 338, L: 414, XL: 504 }

interface Want { item: string; qty: number; source: string; flags?: Flag[] }

export function hardwareForTower(tower: Tower): HardwareLine[] {
  const wants: Want[] = []

  for (const row of tower.rows) {
    for (const unit of unitsOf(row)) {
      if (unit.kind === 'drawer') {
        // Each Box's Facade is bolted on, so the bolts are counted per Box (issue #16).
        for (const box of boxesOf(unit, unit.height)) {
          // p18: "x4 for 1F, x6 for 2F/4F"; p3: "x4 per floor".
          const perPage18 = box === '1F' ? 4 : 6
          const perPage3 = 4 * FLOORS[box]
          wants.push({
            item: 'M4 × 14 mm bolt',
            qty: perPage18,
            source: 'Instructions Manual p4 and p19',
            flags: perPage3 === perPage18 ? [] : [{
              kind: 'conflict',
              note: `${box} drawer: ${perPage18} bolts per p18 ("x6 for 2F/4F"), but ${perPage3} per p3 ("x4 per floor").`,
              source: 'Instructions Manual p4 and p19',
            }],
          })
        }
      } else {
        // p17: "x16 M4 14mm bolts, x8 M4 10mm bolts, x7 M4 20mm bolts - per module".
        wants.push(
          { item: 'M4 × 14 mm bolt', qty: 16, source: 'Instructions Manual p4 and p18' },
          { item: 'M4 × 10 mm bolt', qty: 8, source: 'Instructions Manual p4 and p18' },
          { item: 'M4 × 20 mm bolt', qty: 7, source: 'Instructions Manual p4 and p18' },
        )
      }
    }
  }

  const handles = topHandleCount(tower)
  if (handles > 0) wants.push({ item: 'M6 × 50 mm bolt', qty: 2 * handles, source: 'Instructions Manual p4 and p19' })
  if (tower.roof === 'under table mount') {
    wants.push({
      item: 'Screws or thread inserts to fix the mount under the table',
      qty: 1,
      source: 'Instructions Manual pp65–67',
      flags: [{ kind: 'inferred', note: 'The manual shows screws or thread inserts but no size or count.', source: 'Instructions Manual pp65–67' }],
    })
  }

  if (tower.bottom !== 'none') {
    wants.push({ item: `M16 threaded rod, ${ROD_MM[tower.width]} mm`, qty: 1, source: 'Instructions Manual p4; p40' })
  }
  if (tower.bottom === 'wheels') {
    wants.push(
      { item: 'M4 × 25 mm bolt', qty: 2 * 6, source: 'Instructions Manual p4 and p20' },
      { item: '6205ZZ bearing', qty: 2, source: 'Instructions Manual p4' },
      {
        item: 'SCSAW stopper',
        qty: 2,
        source: 'Instructions Manual p4',
        flags: [{
          kind: 'conflict',
          note: 'Size given as 16d / 35D / 10 mm on one page and 16d / 30D / 10 mm on another.',
          source: 'Instructions Manual p20 and p43',
        }],
      },
      { item: 'M6 × 90 mm bolt', qty: 2, source: 'Instructions Manual p4; p44' }, // the one foot opposite the wheels
    )
  }
  if (tower.bottom === 'feet') {
    wants.push({
      item: 'M6 × 90 mm bolt', qty: 4, source: 'Instructions Manual p4',
      flags: [{ kind: 'inferred', note: 'Two bolts per foot, and two feet assumed for a tower on feet alone.', source: 'Instructions Manual p4' }],
    })
  }
  if (tower.bottom === 'casters') {
    wants.push({
      item: 'Caster with M8 bolt',
      qty: 4,
      source: 'Instructions Manual p55',
      flags: [{ kind: 'inferred', note: 'Four casters under the base; the manual gives the M8 thread but no bolt length.', source: 'Instructions Manual p55' }],
    })
  }

  // Backbone and pegboard pieces across all Rows (see backPieces).
  const pieces = tower.rows.reduce((n, r) => n + backPieces(tower.width, rowFloors(r)).reduce((m, p) => m + p.qty, 0), 0)
  if (tower.backbone !== 'none') {
    const boards = pieces
    wants.push({
      item: 'M4 × 60–100 mm bolt',
      qty: 4 * boards,
      source: 'Instructions Manual p4',
      flags: [{ kind: 'inferred', note: 'Length depends on how many modules each backbone spans; count follows one backbone per Row.', source: 'Instructions Manual p4' }],
    })
  }

  if (tower.stationaryHandle) wants.push({ item: 'M4 × 60 mm bolt', qty: 8, source: 'Instructions Manual p4' })
  if (tower.pullOutHandle) {
    wants.push(
      { item: 'M6 × 30 mm bolt', qty: 4, source: 'Instructions Manual p4' },
      {
        item: 'M6 × 35 mm hex bolt', qty: 2, source: 'Instructions Manual p4; p51',
        flags: [{ kind: 'conflict', note: 'The hardware list says M6 35 mm; the assembly step says "Hex M4 35MM bolts".', source: 'Instructions Manual p4; p51' }],
      },
      {
        // Two in the lock knobs (p51) and four in the handle, one per bolt (p52).
        item: 'M6 × 8 × 8 heat insert', qty: 6, source: 'Instructions Manual pp4, 51–52',
        flags: [{ kind: 'conflict', note: 'The hardware list says 2 per pull-out handle, but the assembly pages use 2 in the lock knobs and 4 in the handle (one per M6 30 mm bolt); 6 counted.', source: 'Instructions Manual p4; pp51–52' }],
      },
      { item: 'M16 threaded rod, cut to the tower height', qty: 2, source: 'Instructions Manual p4; p52' },
    )
  }
  if (tower.pegboard) {
    wants.push({ item: 'M4 × 40 mm bolt', qty: 4 * pieces, source: 'Instructions Manual p4' })
  }
  if (tower.wallMount) {
    const units = tower.rows.reduce((n, r) => n + unitsOf(r).length, 0)
    wants.push({
      item: 'Wall screws (with anchors if needed) for the wall mount second parts', qty: units, source: 'Instructions Manual p61',
      flags: [{ kind: 'inferred', note: 'The manual says to use anchors or wood screws to suit the wall, with no size or count; listed per second part.', source: 'Instructions Manual p61' }],
    })
  }

  return combine(wants)
}

function combine(wants: Want[]): HardwareLine[] {
  const byItem = new Map<string, { item: string; qty: number; source: string; flags: Flag[] }>()
  for (const w of wants) {
    const line = byItem.get(w.item) ?? { item: w.item, qty: 0, source: w.source, flags: [] }
    line.source = mergeSources(line.source, w.source)
    line.qty += w.qty
    for (const f of w.flags ?? []) if (!line.flags.some((e) => e.note === f.note)) line.flags.push(f)
    byItem.set(w.item, line)
  }
  return [...byItem.values()]
}

/** "Instructions Manual p4 and p19" + "Instructions Manual p4 and p18" -> "Instructions Manual p4, p18 and p19". */
export function mergeSources(a: string, b: string): string {
  const pages = new Map<string, string[]>()
  for (const entry of `${a}; ${b}`.split('; ')) {
    const match = entry.match(/^(.*?) (pp?[\d–]+(?:(?:, | and )pp?[\d–]+)*)$/)
    const manual = match ? match[1] : entry
    const list = pages.get(manual) ?? []
    for (const page of match ? match[2].match(/pp?[\d–]+/g)! : []) if (!list.includes(page)) list.push(page)
    pages.set(manual, list)
  }
  return [...pages].map(([manual, list]) => {
    const sorted = [...list].sort((x, y) => parseInt(x.replace(/\D/g, '')) - parseInt(y.replace(/\D/g, '')))
    if (sorted.length === 0) return manual
    const last = sorted.pop()!
    return `${manual} ${sorted.length ? `${sorted.join(', ')} and ${last}` : last}`
  }).join('; ')
}
