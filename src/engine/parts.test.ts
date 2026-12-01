import { describe, expect, it } from 'vitest'
import type { Height, Tower, Unit } from './model'
import { maxTopHandles, partsForTower, type PartLine, type PartsOptions } from './parts'
import { realCatalog } from './testing'

const H2S = { name: 'Bambu Lab H2S', bed: { width: 340, depth: 320 }, height: 340 }
const opts: PartsOptions = { catalog: realCatalog, printer: H2S }

const drawer = (width: Unit['width'], extra: Partial<Extract<Unit, { kind: 'drawer' }>> = {}): Unit => ({
  kind: 'drawer', width, baseplate: 'none', gearedRails: false, key: 'normal', ...extra,
})

const tower = (t: Partial<Tower> & Pick<Tower, 'width' | 'depth' | 'rows'>): Tower => ({
  roof: 'none', bottom: 'none', backbone: 'none', ...t,
})

/** File name → quantity, which is how the manuals list parts. */
const byFile = (lines: PartLine[]) =>
  Object.fromEntries(lines.map((l) => [l.path.split('/').pop(), l.qty]))

describe('partsForTower', () => {
  // Instructions Manual pp24–31 (Drawer Assembly).
  it('lists every part of a single drawer', () => {
    const t = tower({ width: 'S', depth: 3, rows: [{ height: '1F', units: [drawer('S')] }] })

    expect(byFile(partsForTower(t, opts))).toEqual({
      'S3 Module 1F.stl': 1,
      'S3 Box 1F Upd.stl': 1,
      'S1F (Turn On Supports).stl': 1,
      'Key (Turn On Supports).stl': 1,
      'Key Cap.stl': 1,
      'Springs.stl': 1,
      'Facade Cap.stl': 1,
      'Label.stl': 1,
      'x3 Runner Slide.stl': 2,
      'x3 Runner Guide.stl': 2,
      'Runner Stopper.stl': 2,
      'Latch.stl': 1,
    })
  })

  // Issue #16: a drawer Module can hold several Boxes, bottom first, each with its own Facade, key, springs, label,
  // caps and runners; the Module and its latches stay one per drawer.
  describe('a drawer Module holding several Boxes', () => {
    const tall = (boxes: Height[], extra: Partial<Extract<Unit, { kind: 'drawer' }>> = {}) =>
      byFile(partsForTower(tower({ width: 'L', depth: 4, rows: [{ height: '4F', units: [drawer('L', { boxes, ...extra })] }] }), opts))

    it('lists a full set of Box parts for each Box, and one Module and its latches', () => {
      expect(tall(['2F', '1F', '1F'])).toEqual({
        'L4 Module 4F.stl': 1,
        'L4 Box 2F Upd.stl': 1,
        'L4 Box 1F Upd.stl': 2,
        'L2F (Turn On Supports).stl': 1,
        'L1F (Turn On Supports).stl': 2,
        'Key (Turn On Supports).stl': 3,
        'Key Cap.stl': 3,
        'Springs.stl': 3,
        // Three caps on each 1F Facade, five on the 2F one (two more for its top floor).
        'Facade Cap.stl': 11,
        'Label.stl': 3,
        'x4 Runner Slide.stl': 6,
        'x4 Runner Guide.stl': 6,
        'Runner Stopper.stl': 6,
        'Latch.stl': 2,
      })
    })

    it('adds geared rails and a baseplate per Box', () => {
      const parts = tall(['1F', '1F', '1F', '1F'], { gearedRails: true, baseplate: 'plain' })
      expect([parts['L Rails.stl'], parts['L4 Baseplate.stl']]).toEqual([4, 4])
    })

    it('is a single Box of the Module\'s height when no Boxes are given', () => {
      expect(tall(['4F'])).toEqual(byFile(partsForTower(tower({ width: 'L', depth: 4, rows: [{ height: '4F', units: [drawer('L')] }] }), opts)))
    })

    it('refuses Boxes that don\'t fill the Module', () => {
      expect(() => tall(['2F', '1F'])).toThrow(/fill/)
      expect(() => tall(['4F', '1F'])).toThrow(/fill/)
    })
  })

  describe('drawer options', () => {
    const one = (unit: Unit, width: Unit['width'] = unit.width, depth: Tower['depth'] = 3) =>
      byFile(partsForTower(tower({ width, depth, rows: [{ height: '1F', units: [unit] }] }), opts))

    it('adds the chosen Gridfinity baseplate', () => {
      expect(one(drawer('S', { baseplate: 'plain' }))['S3 Baseplate.stl']).toBe(1)
    })

    // Instructions Manual p27: "place top and bottom geared rails into a box". Each rails file holds both rails, two
    // separate pieces (6.2 and 4.8 mm wide), so one print makes the pair.
    it('adds one print of the geared rails, which holds the top and bottom rail, when asked', () => {
      expect(one(drawer('M', { gearedRails: true }))['M Rails.stl']).toBe(1)
    })

    // The module files have one latch pocket on S and M, two on L and XL; the facades leave one bolt hole for a
    // cap on S and three on the wider ones (Instructions Manual p19).
    it('counts latches and facade caps by width', () => {
      const counts = (w: Unit['width']) => { const p = one(drawer(w)); return [p['Latch.stl'], p['Facade Cap.stl']] }
      expect(counts('S')).toEqual([1, 1])
      expect(counts('M')).toEqual([1, 3])
      expect(counts('L')).toEqual([2, 3])
      expect(counts('XL')).toEqual([2, 3])
    })

    it('adds two caps for the top floor holes of a 2F or 4F facade', () => {
      const caps = (w: Unit['width'], height: Height) =>
        byFile(partsForTower(tower({ width: w, depth: 3, rows: [{ height, units: [drawer(w)] }] }), opts))['Facade Cap.stl']
      expect([caps('S', '2F'), caps('S', '4F'), caps('L', '2F'), caps('M', '4F')]).toEqual([3, 3, 5, 5])
    })

    it('swaps the key for the two-part hidden key', () => {
      const parts = one(drawer('S', { key: 'hidden' }))
      expect(parts['Hidden Key (Turn On Supports).stl']).toBe(1)
      expect(parts['Hidden Key Part 2 (Turn on Supports).stl']).toBe(1)
      expect(parts['Key (Turn On Supports).stl']).toBeUndefined()
    })

    it('uses the XL facade and XL runners for an XL drawer', () => {
      const parts = one(drawer('XL'))
      expect(parts['XL Facade 1F.stl']).toBe(1)
      expect(parts['x3 Runner Slide XL.stl']).toBe(2)
      expect(parts['x3 Runner Guide XL.stl']).toBe(2)
      expect(parts['x3 Runner Slide.stl']).toBeUndefined()
    })
  })

  describe('sustainers', () => {
    const sustainer = (width: Unit['width'], moduleType: 'flat' | 'dividers' | 'sealed' = 'flat'): Unit =>
      ({ kind: 'sustainer', width, moduleType })
    const one = (unit: Unit, height: Height, depth: Tower['depth'] = 3, o = opts) =>
      byFile(partsForTower(tower({ width: unit.width, depth, rows: [{ height, units: [unit] }] }), o))

    // Instructions Manual p13 ("Sustainers Naming") and p17 (two hinges per module); one lock on an S or M Facade,
    // which has one lock recess (two on L and XL).
    it('lists every part of a single sustainer', () => {
      expect(one(sustainer('S'), '1F')).toEqual({
        'S3 1F Module.stl': 1,
        'S3 Roof.stl': 1,
        'S1F Facade.stl': 1,
        'S-M 1F Hinge.stl': 1,
        'S Hinge Top.stl': 1,
        'S-M Rods.stl': 1,
        'LOCK HOLDER.stl': 1,
        'LOCK INNER PART.stl': 1,
        'LOCK OUTER PART 1F.stl': 1,
        '1 SET OF PINS FOR 1 LOCK.stl': 1,
        'Label for Sustainers.stl': 1,
      })
    })

    it('uses the taller hinge and lock parts and the chosen module type for a 2F L sustainer', () => {
      const parts = one(sustainer('L', 'sealed'), '2F')
      expect(parts['L3 2F Sealed Module.stl']).toBe(1)
      expect(parts['L 2-4F Hinge.stl']).toBe(1)
      expect(parts['L-XL Hinge Top.stl']).toBe(1)
      expect(parts['LOCK OUTER PART 2-4F.stl']).toBe(2)
      expect(parts['L2F Facade.stl']).toBe(1)
    })

    // S7 Roof Whole is stored 324.1 mm tall: fits the H2S (340), not an X1C (256).
    it('uses the whole lid when it fits the printer, and the split lid when it does not', () => {
      const X1C = { name: 'Bambu Lab X1 Carbon', bed: { width: 256, depth: 256 }, height: 250 }
      const onH2S = one(sustainer('S'), '1F', 7)
      const onX1C = one(sustainer('S'), '1F', 7, { ...opts, printer: X1C })

      expect(onH2S['S7 Roof Whole.stl']).toBe(1)
      expect(onH2S['S7 Roof Part 1.stl']).toBeUndefined()
      expect(onX1C['S7 Roof Whole.stl']).toBeUndefined()
      expect(onX1C['S7 Roof Part 1.stl']).toBe(1)
      expect(onX1C['S7 Roof Part 2.stl']).toBe(1)
      expect(onX1C['Connector For Split Roof.stl']).toBe(1)
    })

    it('splits the lid anyway when the layout asks for split parts', () => {
      const parts = one(sustainer('S'), '1F', 7, { ...opts, splitParts: 'split' })
      expect(parts['S7 Roof Part 1.stl']).toBe(1)
      expect(parts['S7 Roof Whole.stl']).toBeUndefined()
    })

    // The split Base halves have a connector pocket every 80 mm along the seam (measured).
    it('joins a split base with one connector per pocket: 2 on S up to 5 on XL', () => {
      const connectors = (w: Unit['width']) => byFile(partsForTower(tower({
        width: w, depth: 7, bottom: 'wheels', rows: [{ height: '1F', units: [drawer(w)] }],
      }), { ...opts, splitParts: 'split' }))['Base Connector.stl']
      expect([connectors('S'), connectors('M'), connectors('L'), connectors('XL')]).toEqual([2, 3, 4, 5])
    })
  })

  describe('tower parts', () => {
    const rows = (...heights: Height[]) =>
      heights.map((height) => ({ height, units: [drawer('M')] }))
    const parts = (t: Partial<Tower>) =>
      byFile(partsForTower(tower({ width: 'M', depth: 3, rows: rows('1F'), ...t }), opts))

    // Instructions Manual p19: the top handle sits on the grid roof.
    it('adds the roof, and the top handle for a grid roof', () => {
      const p = parts({ roof: 'grid' })
      expect(p['M3 Grid Roof.stl']).toBe(1)
      expect(p['Top Handle (Turn On Supports).stl']).toBe(1)
    })

    // Issue #15: the handle bolts through the grid anywhere, so a wide roof can take more than one.
    it('prints as many top handles as chosen, and none when none are', () => {
      const lines = partsForTower(tower({ width: 'L', depth: 3, roof: 'grid', topHandles: 2, rows: [{ height: '1F', units: [drawer('L')] }] }), opts)
      const handle = lines.find((l) => l.path.endsWith('Top Handle (Turn On Supports).stl'))
      expect(handle?.qty).toBe(2)
      expect(handle?.flags.some((f) => f.kind === 'inferred')).toBe(true)
      expect(parts({ roof: 'grid', topHandles: 0 })['Top Handle (Turn On Supports).stl']).toBeUndefined()
    })

    it('limits top handles to what fits side by side across the roof', () => {
      expect(maxTopHandles('S')).toBe(1)
      expect(maxTopHandles('M')).toBe(1)
      expect(maxTopHandles('L')).toBe(2)
      expect(maxTopHandles('XL')).toBe(3)
    })

    // The full XL heavyweight roof fits no Bambu printer; v3 cuts it to fit (Instructions Manual p2, Updates & Fixes 13).
    it('uses the heavyweight roof cut to fit on a plate for XL', () => {
      const lines = partsForTower(
        tower({ width: 'XL', depth: 3, roof: 'heavyweight', rows: [{ height: '1F', units: [drawer('XL')] }] }),
        opts,
      )
      const roof = lines.find((l) => l.path.endsWith('XL3 Heawyweight Roof (Cut to fit on a plate).stl'))
      expect(roof?.qty).toBe(1)
      expect(roof?.source).toMatch(/p2/)
      expect(byFile(lines)['XL3 Heawyweight Roof.stl']).toBeUndefined()
    })

    it('refuses a heavyweight roof for widths that do not have one', () => {
      expect(() => parts({ roof: 'heavyweight' })).toThrow(/heavyweight/i)
    })

    // Instructions Manual pp40–44: rod through the base, a wheel at each end, one foot at the other end.
    it('adds the base, two wheels and one foot for a wheeled tower', () => {
      const p = parts({ bottom: 'wheels' })
      expect(p['M3 Base.stl']).toBe(1)
      expect(p['Disk.stl']).toBe(2)
      expect(p['Bushing.stl']).toBe(2)
      expect(p['Tyre (TPU).stl']).toBe(2)
      expect(p['Cover.stl']).toBe(2)
      expect(p['M Feet.stl']).toBe(1)
    })

    it('adds the base and two feet for a tower on feet', () => {
      const p = parts({ bottom: 'feet' })
      expect(p['M3 Base.stl']).toBe(1)
      expect(p['M Feet.stl']).toBe(2)
    })

    it('adds one backbone per Row, two 2F backbones for a 4F Row', () => {
      const p = parts({ backbone: 'matching', rows: rows('1F', '2F', '4F') })
      expect(p['M1F Backbone.stl']).toBe(1)
      expect(p['M2F Backbone.stl']).toBe(3)
    })

    it('refuses wheels, feet or casters under an under-table tower', () => {
      expect(() => parts({ roof: 'under table mount', bottom: 'wheels' })).toThrow(/under.table/i)
    })

    it('refuses a Row whose Units do not add up to the Tower width', () => {
      expect(() => partsForTower(
        tower({ width: 'L', depth: 3, rows: [{ height: '1F', units: [drawer('S'), drawer('M')] }] }),
        opts,
      )).toThrow(/width/i)
    })
  })

  it('names where every part comes from, so the list can be checked against the manuals', () => {
    const t = tower({
      width: 'M', depth: 7, roof: 'grid', bottom: 'wheels', backbone: 'matching',
      rows: [
        { height: '2F', units: [drawer('M', { baseplate: 'plain', gearedRails: true })] },
        { height: '1F', units: [{ kind: 'sustainer', width: 'M', moduleType: 'flat' }] },
      ],
    })
    for (const line of partsForTower(t, opts)) expect(line.source, line.path).toMatch(/\bpp?\d+|File tree/)
  })

  // Instructions Manual p9: "L in width equals S+S".
  it('counts parts for two drawers side by side in one Row', () => {
    const t = tower({ width: 'L', depth: 4, rows: [{ height: '2F', units: [drawer('S'), drawer('S')] }] })
    const parts = byFile(partsForTower(t, opts))

    expect(parts['S4 Module 2f.stl']).toBe(2) // sic: the download names it with a lowercase f
    expect(parts['x4 Runner Slide.stl']).toBe(4)
    expect(parts['Latch.stl']).toBe(2)
  })

  // Colour roles as the group prints them: runners in the accent colour; keys, locks and handles in a
  // secondary colour; everything else in the body colour.
  it('gives runners the accent colour and keys, locks and handles the secondary colour', () => {
    const roles = (t: Tower) => Object.fromEntries(partsForTower(t, opts).map((l) => [l.path.split('/').pop(), l.role]))
    const drawers = roles(tower({ width: 'S', depth: 3, roof: 'grid', rows: [{ height: '1F', units: [drawer('S')] }] }))
    const sustainers = roles(tower({ width: 'S', depth: 3, rows: [{ height: '1F', units: [{ kind: 'sustainer', width: 'S', moduleType: 'flat' }] }] }))

    expect(drawers).toMatchObject({
      'x3 Runner Slide.stl': 'accent', 'x3 Runner Guide.stl': 'accent', 'Runner Stopper.stl': 'accent',
      'Key (Turn On Supports).stl': 'secondary', 'Top Handle (Turn On Supports).stl': 'secondary',
      'S3 Module 1F.stl': 'body', 'Key Cap.stl': 'body', 'Latch.stl': 'body',
    })
    expect(sustainers).toMatchObject({ 'LOCK OUTER PART 1F.stl': 'secondary', 'LOCK HOLDER.stl': 'body' })
  })

  // Instructions Manual pp50–53 and pp56–64: what attaches to the back of a tower.
  describe('back attachments', () => {
    const mRows: Tower['rows'] = [
      { height: '2F', units: [drawer('M')] }, { height: '1F', units: [drawer('M')] }, { height: '4F', units: [drawer('M')] },
    ]
    const back = (t: Partial<Tower>) => byFile(partsForTower(tower({ width: 'M', depth: 3, rows: mRows, ...t }), opts))

    it('adds a stationary handle sized to the tower', () => {
      expect(back({ backbone: 'matching', stationaryHandle: true })['M Stationary Handle.stl']).toBe(1)
    })

    it('adds the pull-out handle, its lock and two knobs', () => {
      expect(back({ backbone: 'matching', pullOutHandle: true })).toMatchObject({
        'M Pull-out Handle Part 1.stl': 1, 'M Pull-out Handle Part 2.stl': 1,
        'M Pull-out Handle Lock.stl': 1, 'Handle Lock Knob Part 1.stl': 2, 'Handle Lock Knob Part 2.stl': 2,
      })
    })

    // Instructions Manual p52: the L and XL handle is one bar, with a front cover at each end and a top cover on
    // each rod (one file holds both top covers).
    it('adds the L and XL pull-out handle with heat inserts, and its covers', () => {
      const lines = partsForTower(tower({ width: 'L', depth: 4, backbone: 'matching', pullOutHandle: true, rows: [{ height: '2F', units: [drawer('L')] }] }), opts)
      expect(byFile(lines)).toMatchObject({
        'L Pull-out Handle (With Heat Inserts).stl': 1, 'Pull-Out Handle Front Cover.stl': 2, 'Pull-Out Handle Top Covers.stl': 1,
      })
      expect(byFile(lines)['L Pull-out Handle (No Heat Inserts).stl']).toBeUndefined()
    })

    it('adds one pegboard board per backbone, matching its height', () => {
      expect(back({ backbone: 'matching', pegboard: 'skadis' })).toMatchObject({ 'M2F.stl': 3, 'M1F.stl': 1 })
    })

    // With a pull-out handle the lock is the top backbone piece (the user): the backbone covers one floor less, and
    // the lock carries no pegboard board.
    it('makes the pull-out handle lock the top backbone piece', () => {
      const floors = (p: Record<string, number>, one: string, two: string) => (p[one] ?? 0) + 2 * (p[two] ?? 0)
      const without = back({ backbone: 'matching', pegboard: 'skadis' })
      const withLock = back({ backbone: 'matching', pegboard: 'skadis', pullOutHandle: true })
      expect(floors(withLock, 'M1F Backbone.stl', 'M2F Backbone.stl')).toBe(floors(without, 'M1F Backbone.stl', 'M2F Backbone.stl') - 1)
      expect(floors(withLock, 'M1F.stl', 'M2F.stl')).toBe(floors(without, 'M1F.stl', 'M2F.stl') - 1)
      expect(withLock['M Pull-out Handle Lock.stl']).toBe(1)
    })

    // The stationary handle bolts to the topmost backbone piece, which is left blank (the user).
    it('leaves the stationary handle its own backbone piece, with no pegboard board', () => {
      const boards = (t: Partial<Tower>) => { const p = back({ backbone: 'matching', pegboard: 'skadis', ...t }); return (p['M2F.stl'] ?? 0) + (p['M1F.stl'] ?? 0) }
      expect(boards({ stationaryHandle: true })).toBe(boards({}) - 1)
    })

    // An S or M plate has one cut-out for the part on the wall; an L or XL plate has two.
    it('adds a wall mount per unit, matching its size, with a part for the wall in each cut-out', () => {
      const parts = byFile(partsForTower(tower({
        width: 'L', depth: 3, wallMount: true, rows: [{ height: '1F', units: [drawer('S'), drawer('S')] }, { height: '2F', units: [drawer('L')] }],
      }), opts))
      expect(parts).toMatchObject({ 'S1F Wall Mount.stl': 2, 'L2F Wall Mount.stl': 1, 'Wall Mount Second Part.stl': 4 })
    })

    it('refuses handles or a pegboard without a backbone to fix them to', () => {
      expect(() => back({ pullOutHandle: true })).toThrow(/backbone/)
      expect(() => back({ stationaryHandle: true })).toThrow(/backbone/)
      expect(() => back({ pegboard: 'ussa' })).toThrow(/backbone/)
    })

    it('refuses a wall-mounted tower that also has a backbone or stands on a base', () => {
      expect(() => back({ wallMount: true, backbone: 'matching' })).toThrow(/wall/i)
      expect(() => back({ wallMount: true, bottom: 'wheels' })).toThrow(/wall/i)
    })
  })

  // Modules only connect at their top, so a split Row's two Columns need only reach the same height (GLOSSARY).
  describe('split rows', () => {
    const d = (width: Unit['width'], height: '1F' | '2F' | '4F') => ({ ...drawer(width), height })
    const split: Tower['rows'][number] = {
      columns: [
        { width: 'S', units: [d('S', '4F'), d('S', '1F')] },
        { width: 'S', units: [d('S', '2F'), d('S', '1F'), d('S', '2F')] },
      ],
    }

    it('counts each stacked unit at its own height', () => {
      const parts = byFile(partsForTower(tower({ width: 'L', depth: 3, rows: [split] }), opts))
      expect(parts).toMatchObject({ 'S3 Module 4f.stl': 1, 'S3 Module 1F.stl': 2, 'S3 Module 2F.stl': 2 })
    })

    it('refuses columns that do not reach the same height', () => {
      const short = { columns: [split.columns[0], { width: 'S' as const, units: [d('S', '2F'), d('S', '1F')] }] }
      expect(() => partsForTower(tower({ width: 'L', depth: 3, rows: [short] }), opts)).toThrow(/5F.*3F|same height/)
    })

    it('makes a backbone across a 5F row from 2F, 2F and 1F pieces, and says so', () => {
      const lines = partsForTower(tower({ width: 'L', depth: 3, backbone: 'matching', rows: [split] }), opts)
      const parts = byFile(lines)
      expect([parts['L2F Backbone.stl'], parts['L1F Backbone.stl']]).toEqual([2, 1])
      expect(lines.find((l) => l.path.endsWith('L2F Backbone.stl'))!.flags.some((f) => f.kind === 'inferred')).toBe(true)
    })
  })
})
