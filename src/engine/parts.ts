import type { Catalog } from './catalog'
import { checkFit, type PrinterBed } from './fit'
import { boxesFill, boxesOf, columnFloors, columnsOf, rowFloors, unitsOf, type DrawerUnit, type Height, type RoofType, type SustainerUnit, type Tower, type Width } from './model'
import { createResolver, type Resolver } from './resolve'

/**
 * Which filament colour a part prints in: body for the bulk, accent for the runners, secondary for keys,
 * locks and handles. Chosen by the user's group (issue #3).
 */
export type ColourRole = 'body' | 'accent' | 'secondary'

/** Why a line can't be taken purely at face value. Shown to the user with its source. */
export interface Flag {
  /** `warning`: something about the layout itself worth checking, not a doubt about the manuals. */
  readonly kind: 'inferred' | 'conflict' | 'warning'
  readonly note: string
  /** Manual and page, or the evidence used, e.g. "Instructions Manual p25". */
  readonly source: string
}

export interface PartLine {
  /** Real path inside the Vault download. */
  readonly path: string
  readonly qty: number
  readonly role: ColourRole
  /** The colour these copies are painted (upper-case hex), when not their Colour role's (issue #7). */
  readonly colour?: string
  /** Where the part and its count come from, e.g. "Instructions Manual pp24–31". */
  readonly source: string
  readonly flags: readonly Flag[]
}

export interface PartsOptions {
  readonly catalog: Catalog
  readonly printer: PrinterBed
  readonly splitParts?: 'auto' | 'whole' | 'split'
}

interface Want {
  tidyPath: string
  qty: number
  role: ColourRole
  flags?: Flag[]
  source?: string
}

const SOURCES = {
  drawer: 'Instructions Manual pp24–31; p12',
  sustainer: 'Instructions Manual p13 and p18',
  roof: 'Instructions Manual p11 and p19',
  bottom: 'Instructions Manual pp40–44 and p55',
  backbone: 'Instructions Manual pp45–49',
  stationaryHandle: 'Instructions Manual p50',
  pullOutHandle: 'Instructions Manual pp51–52 and p14',
  pegboard: 'Instructions Manual p53',
  wallMount: 'Instructions Manual pp56–64',
}
const from = (source: string, wants: Want[]): Want[] => wants.map((w) => ({ ...w, source: w.source ?? source }))

/** Every Part needed to build one Tower. Lines for the same file are combined. */
export function partsForTower(tower: Tower, options: PartsOptions): PartLine[] {
  validateTower(tower)
  const resolver = createResolver(options.catalog)
  const ctx: Ctx = { ...options, resolver, splitParts: options.splitParts ?? 'auto' }
  const wants: Want[] = [
    ...from(SOURCES.roof, roofParts(tower, resolver)),
    ...from(SOURCES.bottom, bottomParts(tower, ctx)),
    ...from(SOURCES.backbone, backboneParts(tower)),
    ...backAttachmentParts(tower),
  ]
  for (const row of tower.rows) {
    for (const unit of unitsOf(row)) {
      wants.push(
        ...(unit.kind === 'drawer'
          ? from(SOURCES.drawer, drawerParts(unit, tower.depth, unit.height, resolver))
          : from(SOURCES.sustainer, sustainerParts(unit, tower.depth, unit.height, ctx))),
      )
    }
  }
  return combine(wants.map((w) => ({ ...w, path: resolver.get(w.tidyPath) })))
}

/** Units side by side in a Row must add up to the Tower's Width (Instructions Manual p9). */
const ROW_FILLS: Record<Width, readonly string[]> = {
  S: ['S'],
  M: ['M'],
  L: ['L', 'S+S'],
  XL: ['XL', 'M+S', 'S+M'],
}

function validateTower(tower: Tower) {
  if (tower.roof === 'under table mount' && tower.bottom !== 'none') {
    throw new UnavailableError('An under-table tower hangs from its roof, so it has no wheels, feet or casters')
  }
  if (tower.backbone === 'none' && (tower.stationaryHandle || tower.pullOutHandle || tower.pegboard)) {
    throw new UnavailableError('Handles and pegboards fix to a backbone, so the tower needs one')
  }
  if (tower.wallMount) {
    if (tower.backbone !== 'none') throw new UnavailableError('Wall mounts and a backbone both fix to the back of the modules; a wall-mounted tower has no backbone')
    if (tower.bottom !== 'none') throw new UnavailableError('A wall-mounted tower hangs on the wall, so it has no wheels, feet or casters')
    if (tower.roof === 'under table mount') throw new UnavailableError('A tower hangs either on a wall or under a table, not both')
  }
  tower.rows.forEach((row, i) => {
    const columns = columnsOf(row)
    const fill = columns.map((c) => c.width).join('+')
    if (!ROW_FILLS[tower.width].includes(fill)) {
      throw new UnavailableError(`Row ${i + 1}: ${fill || 'no units'} does not fill the ${tower.width} tower width`)
    }
    for (const column of columns) {
      if (column.units.length === 0) throw new UnavailableError(`Row ${i + 1}: a column is empty`)
      if (column.units.some((u) => u.width !== column.width)) throw new UnavailableError(`Row ${i + 1}: a column mixes widths`)
      if (column.units.some((u) => u.width === 'XL' && u.height !== '1F')) throw new UnavailableError(`Row ${i + 1}: XL only comes in 1F`)
    }
    const heights = columns.map(columnFloors)
    if (heights.some((h) => h !== heights[0])) {
      throw new UnavailableError(`Row ${i + 1}: its columns must reach the same height, but are ${heights.map((h) => `${h}F`).join(' and ')}`)
    }
  })
}

const ROOF_FILE: Record<Exclude<RoofType, 'none' | 'heavyweight'>, string> = {
  grid: 'grid roof', table: 'table roof', bowl: 'bowl roof', 'under table mount': 'under table mount roof',
}

/**
 * How many Top Handles fit side by side across a grid roof: each is 126 mm long (measured), with 10 mm between
 * them, on roofs S 164.8, M 254, L 329.6, XL 418.8 mm wide. The handle bolts through the grid ribs (Instructions
 * Manual p18), so it isn't tied to set holes; more than one is inferred, as the manual only shows one.
 */
export function maxTopHandles(width: Width): number {
  return { S: 1, M: 1, L: 2, XL: 3 }[width]
}

/** The Top Handles a Tower gets: on a grid roof only, as many as chosen (default 1), up to what fits. */
export function topHandleCount(tower: Pick<Tower, 'width' | 'roof' | 'topHandles'>): number {
  if (tower.roof !== 'grid') return 0
  return Math.max(0, Math.min(tower.topHandles ?? 1, maxTopHandles(tower.width)))
}

// Instructions Manual p11 (five roof types) and p18 (top handle on the grid roof).
function roofParts(tower: Tower, resolver: Resolver): Want[] {
  const { width: w, depth, roof } = tower
  if (roof === 'none') return []
  const dir = `${DRAWERS}/${w} families/${w}${depth}/roof`
  if (roof !== 'heavyweight') {
    const wants: Want[] = [{ tidyPath: `${dir}/${w}${depth} ${ROOF_FILE[roof]}.stl`, qty: 1, role: 'body' }]
    const handles = topHandleCount(tower)
    if (handles > 0) {
      wants.push({
        // A taller Top Handle was added in v3 (Instructions Manual p2, Updates & Fixes 9).
        tidyPath: `${UNIVERSAL}/${tower.tallTopHandle ? 'top handle taller' : 'top handle'}.stl`, qty: handles, role: 'secondary',
        flags: handles > 1
          ? [{ kind: 'inferred', note: `${handles} top handles on one roof: the manual only shows one, but the handle bolts through the grid anywhere.`, source: 'Instructions Manual p19' }]
          : undefined,
      })
    }
    return wants
  }
  const handleFlag: Flag = {
    kind: 'inferred',
    note: 'One heavyweight roof handle assumed per heavyweight roof.',
    source: 'File tree only',
  }
  const extras: Want[] = [
    { tidyPath: `${UNIVERSAL}/heavyweight roof handle.stl`, qty: 1, role: 'secondary', flags: [handleFlag] },
    {
      // One in each wall's slot behind the handle (the user).
      tidyPath: `${UNIVERSAL}/heavyweight roof insert.stl`, qty: 2, role: 'body', source: 'the user',
      flags: [{ kind: 'inferred', note: 'Print one of the two inserts mirrored: the other side\'s slot is a mirror image.', source: 'the user' }],
    },
  ]
  // XL heavyweight roofs come cut to fit printer plates (Instructions Manual p2, Updates & Fixes 13).
  const cut = `${dir}/${w}${depth} heavyweight roof (cut to fit on a plate).stl`
  if (resolver.find(cut)) return [{ tidyPath: cut, qty: 1, role: 'body', source: 'Instructions Manual p2 (Updates & Fixes 13)' }, ...extras]
  const full = `${dir}/${w}${depth} heavyweight roof.stl`
  if (!resolver.find(full)) throw new UnavailableError(`There is no heavyweight roof for ${w} towers`)
  return [{ tidyPath: full, qty: 1, role: 'body' }, ...extras]
}

const MODS = 'modifications'

// Instructions Manual pp40–44 (base, wheels and foot) and p17 (casters).
function bottomParts(tower: Tower, ctx: Ctx): Want[] {
  const { width: w, depth, bottom } = tower
  if (bottom === 'none') return []
  // A split Base's halves join with a connector in each pocket along the seam, one every 80 mm across: 2 on S, 3 on
  // M, 4 on L, 5 on XL (measured on the depth-7 Base halves).
  const baseConnectors = { S: 2, M: 3, L: 4, XL: 5 }[w]
  const base = wholeOrSplit(ctx, `${MODS}/base/${w}`, `${w}${depth} base`, `${MODS}/base/base connector.stl`, {
    qty: baseConnectors, source: 'Connector pockets in the split Base halves (measured)',
  })
  const foot = `${MODS}/feet/${w} feet.stl`
  if (bottom === 'casters') return base // casters are bought, bolted under the base with M8
  if (bottom === 'feet') {
    return [...base, {
      tidyPath: foot, qty: 2, role: 'body',
      flags: [{
        kind: 'inferred',
        note: 'Wheeled towers use one foot opposite the wheels; a tower on feet alone is assumed to need two. The base has bolt holes for a foot only at the front, though, so the back one has nothing to bolt to.',
        source: 'Instructions Manual p44; the base files (L4 measured)',
      }],
    }]
  }
  const perWheel: Flag = {
    kind: 'inferred',
    note: 'One disk, bushing, tyre and cover per wheel, two wheels per base, counted from the illustrations.',
    source: 'Instructions Manual pp40–44',
  }
  return [
    ...base,
    { tidyPath: `${MODS}/wheels/disk.stl`, qty: 2, role: 'body', flags: [perWheel] },
    { tidyPath: `${MODS}/wheels/bushing.stl`, qty: 2, role: 'body', flags: [perWheel] },
    { tidyPath: `${MODS}/wheels/tyre (tpu).stl`, qty: 2, role: 'body', flags: [perWheel] },
    { tidyPath: `${MODS}/wheels/cover.stl`, qty: 2, role: 'body', flags: [perWheel] },
    {
      tidyPath: `${MODS}/wheels/jig.stl`, qty: 1, role: 'body',
      flags: [{ kind: 'inferred', note: 'A tool for pressing in the bushings; one is enough.', source: 'Instructions Manual p41' }],
    },
    { tidyPath: foot, qty: 1, role: 'body' },
  ]
}

/**
 * Backbones and pegboard boards come in 1F and 2F heights (XL only in 1F): the pieces covering a Row of this
 * many floors, as many 2F pieces as fit and a 1F piece for an odd height.
 */
export function backPieces(width: Width, floors: number): { height: '1f' | '2f'; qty: number }[] {
  const twos = width === 'XL' ? 0 : Math.floor(floors / 2)
  const ones = floors - 2 * twos
  return [...(twos ? [{ height: '2f' as const, qty: twos }] : []), ...(ones ? [{ height: '1f' as const, qty: ones }] : [])]
}

const BACK_PIECES_FLAG: Flag = {
  kind: 'inferred',
  note: 'Each Row is covered by 2F pieces plus a 1F piece for an odd height (two 2F for a 4F Row); no manual gives the count.',
  source: 'Instructions Manual pp45–49; piece sizes',
}

/**
 * The backbone pieces covering each Row, bottom Row first. With a pull-out handle the lock is the top backbone piece
 * (the user), standing on the top floor, so the top Row's own pieces cover one floor less.
 */
export function towerBackPieces(tower: Pick<Tower, 'width' | 'rows' | 'pullOutHandle'>): { height: '1f' | '2f'; qty: number }[][] {
  return tower.rows.map((row, i) => backPieces(tower.width, rowFloors(row) - (tower.pullOutHandle && i === tower.rows.length - 1 ? 1 : 0)))
}

// Instructions Manual pp45–49: backbones bolt down the back, bridging neighbouring modules.
function backboneParts(tower: Tower): Want[] {
  if (tower.backbone === 'none') return []
  const prefix = tower.backbone === 'universal' ? 'universal ' : tower.width.toLowerCase()
  return towerBackPieces(tower).flatMap((pieces): Want[] => pieces.map(({ height, qty }) => ({
    tidyPath: `${MODS}/backbone/${prefix}${height} backbone.stl`, qty, role: 'body', flags: [BACK_PIECES_FLAG],
  })))
}

/** Handles, pegboard boards and wall mounts: what attaches to the back of a Tower. */
function backAttachmentParts(tower: Tower): Want[] {
  const w = tower.width.toLowerCase()
  const wants: Want[] = []
  if (tower.stationaryHandle) {
    wants.push(...from(SOURCES.stationaryHandle, [{ tidyPath: `${MODS}/stationary handle/${w} stationary handle.stl`, qty: 1, role: 'secondary' }]))
  }
  if (tower.pullOutHandle) {
    const universal = tower.backbone === 'universal'
    const lock: Want[] = universal
      ? [{
        tidyPath: `${MODS}/backbone/universal pull-out handle lock.stl`, qty: 2, role: 'body',
        flags: [{ kind: 'inferred', note: 'The universal lock is narrow (89 mm) and holds one rod, so two are assumed, one per rod.', source: 'Instructions Manual pp51–52; Universal Pull-out Handle Lock size' }],
      }]
      : [
        { tidyPath: `${MODS}/backbone/${w} pull-out handle lock.stl`, qty: 1, role: 'body' },
        ...(w === 's' ? [{ tidyPath: `${MODS}/backbone/s pull-out handle lock part 2.stl`, qty: 1, role: 'body' as const }] : []),
      ]
    // The v3 handle (Instructions Manual p2, Updates & Fixes 15; p52): S and M as a grip (Part 1) and a plate
    // (Part 2) holding the rods; L and XL as one bar with a front cover over the bolts at each end and a top cover
    // on each rod. L and XL come with and without heat inserts; the manual uses heat inserts on every size (p52).
    const handle: Want[] = w === 's' || w === 'm'
      ? [
        { tidyPath: `${MODS}/pull-out handle/${w} pull-out handle part 1.stl`, qty: 1, role: 'secondary' },
        { tidyPath: `${MODS}/pull-out handle/${w} pull-out handle part 2.stl`, qty: 1, role: 'body' },
      ]
      : [
        {
          tidyPath: `${MODS}/pull-out handle/${w} pull-out handle (with heat inserts).stl`, qty: 1, role: 'secondary',
          flags: [{ kind: 'inferred', note: 'The "With Heat Inserts" version, as the manual uses heat inserts for every handle size; a "No Heat Inserts" version is also in the download.', source: 'Instructions Manual p52' }],
        },
        {
          tidyPath: `${MODS}/pull-out handle/pull-out handle front cover.stl`, qty: 2, role: 'body',
          flags: [{ kind: 'inferred', note: 'One front cover at each end of the bar, as drawn; the file holds one.', source: 'Instructions Manual p52; Front Cover file' }],
        },
        { tidyPath: `${MODS}/pull-out handle/pull-out handle top covers.stl`, qty: 1, role: 'body', source: 'Instructions Manual p52; the file holds both top covers' },
      ]
    wants.push(...from(SOURCES.pullOutHandle, [
      ...handle,
      ...lock,
      // Two knobs tighten the lock, one per rod (Instructions Manual p51): a knob and its cap.
      { tidyPath: `${MODS}/backbone/handle lock knob part 1.stl`, qty: 2, role: 'body' },
      { tidyPath: `${MODS}/backbone/handle lock knob part 2.stl`, qty: 2, role: 'secondary' },
    ]))
  }
  if (tower.pegboard) {
    const dir = `${MODS}/pegboard attachment/${tower.pegboard === 'skadis' ? 'ikea skadis' : 'ussa'} pegboard`
    const flag: Flag = { kind: 'inferred', note: 'One pegboard board per backbone piece, matching its height (they come in the same 1F and 2F sizes).', source: 'Instructions Manual p53; board sizes' }
    // The stationary handle bolts to the topmost backbone piece, which can't also carry a pegboard board, nor can a
    // pull-out handle's lock (the user).
    const pieces = towerBackPieces(tower).map((row) => row.map((p) => ({ ...p })))
    const top = pieces.at(-1)?.at(-1)
    if (tower.stationaryHandle && top) top.qty -= 1
    wants.push(...from(SOURCES.pegboard, pieces.flat().filter(({ qty }) => qty > 0).map(({ height, qty }): Want => ({
      tidyPath: `${dir}/${w}${height}.stl`, qty, role: 'body', flags: [flag],
    }))))
  }
  if (tower.wallMount) {
    const second: Flag = { kind: 'inferred', note: 'One second part on the wall for each wall mount; the manual shows them but gives no count.', source: 'Instructions Manual pp61–64' }
    for (const row of tower.rows) {
      for (const unit of unitsOf(row)) {
        wants.push(...from(SOURCES.wallMount, [
          { tidyPath: `${MODS}/wall mounts/${unit.width.toLowerCase()}${unit.height.toLowerCase()} wall mount.stl`, qty: 1, role: 'body' },
          // L and XL plates have two cut-outs, so they hang on two (measured; the user).
          { tidyPath: `${MODS}/wall mounts/wall mount second part.stl`, qty: unit.width === 'L' || unit.width === 'XL' ? 2 : 1, role: 'body', flags: [second] },
        ]))
      }
    }
  }
  return wants
}

interface Ctx extends Required<PartsOptions> {
  readonly resolver: Resolver
}

/**
 * Parts that come both Whole and as Part 1 + Part 2 + a connector (depth 6–7 sustainer lids and bases):
 * Whole when it fits the printer, unless the layout forces one version.
 */
function wholeOrSplit(ctx: Ctx, dir: string, stem: string, connector: string, connectors?: { qty: number; source: string }): Want[] {
  const whole = `${dir}/${stem} whole.stl`
  const wholePath = ctx.resolver.find(whole)
  if (!wholePath) return [{ tidyPath: `${dir}/${stem}.stl`, qty: 1, role: 'body' }]
  const useWhole =
    ctx.splitParts === 'whole' ||
    (ctx.splitParts === 'auto' && checkFit(ctx.catalog.get(wholePath), ctx.printer).fits)
  if (useWhole) return [{ tidyPath: whole, qty: 1, role: 'body' }]
  const flag: Flag = {
    kind: 'inferred',
    note: 'One connector assumed per split part; no manual gives the count.',
    source: 'File tree only',
  }
  return [
    { tidyPath: `${dir}/${stem} part 1.stl`, qty: 1, role: 'body' },
    { tidyPath: `${dir}/${stem} part 2.stl`, qty: 1, role: 'body' },
    connectors
      ? { tidyPath: connector, qty: connectors.qty, role: 'body', source: connectors.source }
      : { tidyPath: connector, qty: 1, role: 'body', flags: [flag] },
  ]
}

const SUSTAINERS = 'sustainers'
const SUSTAINER_UNIVERSAL = `${SUSTAINERS}/universal`

// Instructions Manual p13 ("Sustainers Naming") and p17 (hardware illustration).
function sustainerParts(unit: SustainerUnit, depth: number, height: string, ctx: Ctx): Want[] {
  const w = unit.width
  const family = `${SUSTAINERS}/${w} families`
  const sizeDir = `${family}/${w}${depth}`
  const h = height.toLowerCase()
  const small = w === 'S' || w === 'M'
  const tall = height !== '1F'
  const typed = !small ? ` ${unit.moduleType}` : ''
  const fromPicture: Flag = {
    kind: 'inferred',
    note: 'Two hinges per module, counted from the illustration; not stated in text.',
    source: 'Instructions Manual p18',
  }
  // One lock on an S or M Facade (one lock recess, in the middle), two on L and XL (measured on the facade files;
  // the user).
  const locks = small ? 1 : 2
  const hinge = small ? (tall ? 's-m 2-4f hinge' : 's-m 1f hinge') : tall ? 'l 2-4f hinge' : 'l-xl 1f hinge'
  const lockOuter = tall ? 'lock outer part 2-4f' : 'lock outer part 1f'
  return [
    { tidyPath: `${sizeDir}/modules/${w}${depth} ${h}${typed} module.stl`, qty: 1, role: 'body' },
    ...wholeOrSplit(ctx, `${sizeDir}/roof`, `${w}${depth} roof`, `${sizeDir}/roof/connector for split roof.stl`),
    {
      tidyPath: w === 'XL' ? `${family}/xl${h} facade.stl` : `${family}/facades/${w}${h} facade.stl`,
      qty: 1, role: 'body',
    },
    // Every hinge file holds both hinges (two mirror-image pieces), so one print. An S or M sustainer has a single
    // hinge top in the middle (the user); the L-XL file holds both of an L or XL's (measured on the files).
    { tidyPath: `${SUSTAINER_UNIVERSAL}/hinges/${hinge}.stl`, qty: 1, role: 'body', flags: [fromPicture], source: 'Instructions Manual p18; the hinge files hold two pieces' },
    {
      tidyPath: `${SUSTAINER_UNIVERSAL}/hinges/${small ? w : 'l-xl'} hinge top.stl`,
      qty: 1, role: 'body', source: 'Instructions Manual p18; the user (one on S and M); the L-XL file holds two pieces',
    },
    {
      tidyPath: `${SUSTAINER_UNIVERSAL}/rods/${small ? 's-m' : 'l-xl'} rods.stl`, qty: 1, role: 'body',
      flags: [{
        kind: 'inferred',
        note: 'The rods file is sized like a pair of hinge pins (about 27 mm across), so 1 print for both hinges.',
        source: 'Instructions Manual p13; Rods.stl size',
      }],
    },
    { tidyPath: `${SUSTAINER_UNIVERSAL}/locks/lock holder.stl`, qty: locks, role: 'body', source: 'Instructions Manual p13; the facade files' },
    { tidyPath: `${SUSTAINER_UNIVERSAL}/locks/lock inner part.stl`, qty: locks, role: 'body', source: 'Instructions Manual p13; the facade files' },
    { tidyPath: `${SUSTAINER_UNIVERSAL}/locks/${lockOuter}.stl`, qty: locks, role: 'secondary', source: 'Instructions Manual p13; the facade files' },
    {
      tidyPath: `${SUSTAINER_UNIVERSAL}/locks/1 set of pins for 1 lock.stl`, qty: locks, role: 'body',
      source: 'Instructions Manual p13; the facade files',
    },
    {
      tidyPath: `${SUSTAINER_UNIVERSAL}/label for sustainers.stl`, qty: 1, role: 'body',
      flags: [{
        kind: 'conflict',
        note: 'The naming page points at both "Label" and "Label for Sustainers" on sustainer facades; only "Label for Sustainers" is listed.',
        source: 'Instructions Manual p13',
      }],
    },
  ]
}

const DRAWERS = 'drawers'
const UNIVERSAL = `${DRAWERS}/universal`

/** Thrown when a Tower asks for something the Vault download doesn't contain. */
export class UnavailableError extends Error {}

// Instructions Manual pp24–31; part names from Instructions Manual p12 ("Drawers Naming").
function drawerParts(unit: DrawerUnit, depth: number, height: Height, resolver: Resolver): Want[] {
  const w = unit.width
  const family = `${DRAWERS}/${w} families`
  const sizeDir = `${family}/${w}${depth}`
  const h = height.toLowerCase()
  const label = `${w}${depth} ${height} Drawer`
  const boxes = boxesOf(unit, height)
  if (!boxesFill(boxes, height)) {
    throw new UnavailableError(`${label}: its Boxes (${boxes.join(' + ')}) don't fill the ${height} Module`)
  }
  // One Module and its latches per drawer; everything else comes with each Box (issue #16).
  return [
    { tidyPath: `${sizeDir}/modules/${w}${depth} module ${h}.stl`, qty: 1, role: 'body' },
    {
      // S and M Modules have one latch pocket underneath; L and XL Modules have two (measured on the module files).
      // A Module holding several Boxes still has one set (the user).
      tidyPath: `${UNIVERSAL}/latch.stl`, qty: w === 'L' || w === 'XL' ? 2 : 1, role: 'body',
      ...(w === 'L' || w === 'XL' ? {
        flags: [{ kind: 'inferred' as const, note: `${w} Modules have two latch pockets, so two latches; the manuals show only an S drawer.`, source: 'Instructions Manual p31; the module files' }],
      } : {}),
    },
    ...boxes.flatMap((box) => boxParts(unit, depth, box, label, resolver)),
    ...(unit.boltCovers ? [{
      tidyPath: `${UNIVERSAL}/grid dividers/box cover for bolts.stl`, qty: boxes.length, role: 'body' as const,
      source: 'Instructions Manual p2 (Updates & Fixes 16)',
      flags: [{ kind: 'inferred' as const, note: 'One per Box, over the two facade bolts inside its front (its two pegs sit about 51 mm apart). No manual page shows it fitted.', source: 'Box Cover for bolts file (measured)' }],
    }] : []),
  ]
}

/** One Box of a drawer and everything that comes with it: Facade, key, springs, caps, label, runners. */
function boxParts(unit: DrawerUnit, depth: number, height: Height, label: string, resolver: Resolver): Want[] {
  const w = unit.width
  const xl = w === 'XL'
  const family = `${DRAWERS}/${w} families`
  const sizeDir = `${family}/${w}${depth}`
  const h = height.toLowerCase()
  const wants: Want[] = [
    ...drawerBox(unit, depth, h, resolver),
    {
      tidyPath: xl ? `${family}/xl facade ${h}.stl` : `${family}/facades/${w}${h}.stl`,
      qty: 1, role: 'body',
    },
    ...(unit.key === 'hidden'
      ? [
          { tidyPath: `${UNIVERSAL}/hidden key.stl`, qty: 1, role: 'secondary' as const },
          { tidyPath: `${UNIVERSAL}/hidden key part 2.stl`, qty: 1, role: 'body' as const },
        ]
      : [
          { tidyPath: `${UNIVERSAL}/key.stl`, qty: 1, role: 'secondary' as const },
          { tidyPath: `${UNIVERSAL}/key cap.stl`, qty: 1, role: 'body' as const },
        ]),
    {
      tidyPath: `${UNIVERSAL}/springs.stl`, qty: 1, role: 'body',
      flags: [{
        kind: 'inferred',
        note: 'A drawer needs 2 springs; the file is sized like a pair (47.5 × 75.6 mm), so 1 print.',
        source: 'Instructions Manual p25; Springs.stl size',
      }],
    },
    {
      // Caps fill the bolt holes the label leaves open: one on an S Facade, three on the wider ones, which have four
      // bolt holes along the bottom floor (Instructions Manual p19's M drawer; measured on the facade files). A 2F
      // or 4F Facade has two more on its top floor, also capped (the user).
      tidyPath: `${UNIVERSAL}/facade cap.stl`, qty: (w === 'S' ? 1 : 3) + (height === '1F' ? 0 : 2), role: 'body',
      source: 'Instructions Manual p29; p19; the facade files',
    },
    { tidyPath: `${UNIVERSAL}/label.stl`, qty: 1, role: 'body' },
    {
      tidyPath: xl
        ? `${UNIVERSAL}/runners/xl runners/x${depth} runner slide xl.stl`
        : `${UNIVERSAL}/runners/s-m-l runners/x${depth} runner slide.stl`,
      qty: 2, role: 'accent',
    },
    {
      tidyPath: xl
        ? `${UNIVERSAL}/runners/xl runners/x${depth} runner guide xl.stl`
        : `${UNIVERSAL}/runners/s-m-l runners/x${depth} runner guide.stl`,
      qty: 2, role: 'accent',
    },
    { tidyPath: `${UNIVERSAL}/runners/runner stopper.stl`, qty: 2, role: 'accent' },
  ]

  if (unit.gearedRails) {
    wants.push({
      // A top and a bottom rail per box (Instructions Manual p27); every Rails file holds both, as two separate pieces
      // 6.2 and 4.8 mm wide, so one print makes the pair.
      tidyPath: `${UNIVERSAL}/geared rails/${w} rails.stl`, qty: 1, role: 'body', source: 'Instructions Manual p27; the Rails files hold two pieces',
    })
  }

  if (unit.baseplate !== 'none') {
    const dir = `${sizeDir}/gridfinity baseplate`
    const whole = `${dir}/${w}${depth} baseplate.stl`
    if (resolver.find(whole)) {
      wants.push({ tidyPath: whole, qty: 1, role: 'body', source: 'Instructions Manual p10 and p12' })
    } else if (resolver.find(`${dir}/${w}${depth} baseplate part 1.stl`)) {
      wants.push(...splitOnly(dir, `${w}${depth} baseplate`, `${w}${depth} baseplate`))
    } else {
      throw new UnavailableError(`${label}: the Vault files have no baseplate "${unit.baseplate}" for ${w}${depth}`)
    }
  }
  return wants
}

function drawerBox(unit: DrawerUnit, depth: number, h: string, resolver: Resolver): Want[] {
  const w = unit.width
  const dir = `${DRAWERS}/${w} families/${w}${depth}/boxes`
  // S, M and L boxes come again as "Upd": thicker manual supports, holes removed (Instructions Manual p2, Updates &
  // Fixes 12). The originals are still in the download; the updated ones are used (the user).
  const updated = `${dir}/${w}${depth} box ${h} upd.stl`
  if (resolver.find(updated)) return [{ tidyPath: updated, qty: 1, role: 'body', source: 'Instructions Manual p2 (Updates & Fixes 12); the user' }]
  const whole = `${dir}/${w}${depth} box ${h}.stl`
  if (resolver.find(whole)) {
    const wants: Want[] = [{ tidyPath: whole, qty: 1, role: 'body' }]
    const backPanel = `${dir}/${w}${depth} back panel.stl`
    if (resolver.find(backPanel)) {
      wants.push({
        tidyPath: backPanel, qty: 1, role: 'body',
        flags: [{
          kind: 'inferred',
          note: 'The XL3–XL5 box folders include a Back Panel that no manual mentions; assumed 1 per box.',
          source: 'File tree only',
        }],
      })
    }
    return wants
  }
  return [
    ...splitOnly(dir, `${w}${depth} box ${h}`, `${w}${depth} ${h} box`, true),
    {
      tidyPath: `${UNIVERSAL}/runners/xl box connector short.stl`, qty: 3, role: 'body',
      flags: [{
        kind: 'inferred',
        note: 'The split XL box halves have three connector pockets along the seam, so three connectors. No manual says whether they take the Short or the Tall XL Box Connector; Short assumed.',
        source: 'Connector pockets in the XL6/XL7 Box Part 1 files (measured); no manual page',
      }],
    },
  ]
}

/** Parts that only come split in two (XL6/XL7 boxes and baseplates): both halves, no Whole version. */
function splitOnly(dir: string, stem: string, what: string, connected = false): Want[] {
  const flags: Flag[] | undefined = connected ? undefined : [{
    kind: 'inferred',
    note: `The ${what} only comes as Part 1 + Part 2, with no connector file; assumed the halves join directly.`,
    source: 'File tree only',
  }]
  return [
    { tidyPath: `${dir}/${stem} part 1.stl`, qty: 1, role: 'body', flags },
    { tidyPath: `${dir}/${stem} part 2.stl`, qty: 1, role: 'body', flags },
  ]
}

function combine(lines: (Want & { path: string })[]): PartLine[] {
  const byPath = new Map<string, { path: string; qty: number; role: ColourRole; source: string; flags: Flag[] }>()
  for (const l of lines) {
    const existing = byPath.get(l.path)
    if (existing) {
      existing.qty += l.qty
      for (const f of l.flags ?? []) {
        if (!existing.flags.some((e) => e.note === f.note)) existing.flags.push(f)
      }
    } else {
      byPath.set(l.path, { path: l.path, qty: l.qty, role: l.role, source: l.source ?? 'File tree only', flags: [...(l.flags ?? [])] })
    }
  }
  return [...byPath.values()]
}
