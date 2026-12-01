import { describe, expect, it } from 'vitest'
import { realCatalog } from '../engine/testing'
import v2Paths from './vaultV2Paths.test.json'
import { upgradeLayout } from './storage'
import { toV3Path } from './vaultV3'

describe('toV3Path', () => {
  it('follows the renamed files to v3', () => {
    expect(toV3Path('01. DRAWERS/07. Universal/Runners/x3 Runner Slide.stl')).toBe('01. DRAWERS/07. Universal/Runners/S-M-L Runners/x3 Runner Slide.stl')
    expect(toV3Path('01. DRAWERS/03. L Families/L7/Boxes/L7 Box 4F.stl')).toBe('01. DRAWERS/03. L Families/L7/Boxes/L7 Box 4F Upd.stl')
    expect(toV3Path('01. DRAWERS/04. L┬▓ Families/L3┬▓/L3┬▓ Module 1F.stl')).toBe('01. DRAWERS/04. L² Families/L3²/L3² Module 1F.stl')
    expect(toV3Path('02. SUSTAINERS/02. M Families/M3/Modules/M3 1F Module .stl')).toBe('02. SUSTAINERS/02. M Families/M3/Modules/M3 1F Module_Sustainer.stl')
  })

  it('leaves XL boxes and unchanged files alone', () => {
    expect(toV3Path('01. DRAWERS/05. XL Families/XL3/Boxes/XL3 Box 1F.stl')).toBe('01. DRAWERS/05. XL Families/XL3/Boxes/XL3 Box 1F.stl')
    expect(toV3Path('01. DRAWERS/07. Universal/Latch.stl')).toBe('01. DRAWERS/07. Universal/Latch.stl')
  })

  // Every v2 file that a part rule used has a v3 file, except the pull-out handles v3 redesigned.
  it('finds a v3 file for every v2 file but the old pull-out handles', () => {
    const missing = (v2Paths as string[]).map(toV3Path).filter((p) => !realCatalog.has(p) && !/Pull-out Handle\//.test(p))
    expect(missing).toEqual([])
  })
})

describe('a layout saved against v2', () => {
  it('keeps its print progress and paint on the renamed files', () => {
    const slide = '01. DRAWERS/07. Universal/Runners/x3 Runner Slide.stl'
    const layout = upgradeLayout({
      id: 'a', name: 'A', towers: [{ id: 't', rows: [], printed: { [slide]: 2 }, paint: { [`u1|${slide}|0`]: '#ff0000' } }],
    })!
    const moved = '01. DRAWERS/07. Universal/Runners/S-M-L Runners/x3 Runner Slide.stl'
    expect(layout.towers[0].printed).toEqual({ [moved]: 2 })
    expect(layout.towers[0].paint).toEqual({ [`u1|${moved}|0`]: '#ff0000' })
  })
})
