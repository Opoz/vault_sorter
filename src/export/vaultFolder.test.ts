import { describe, expect, it } from 'vitest'
import { filesSource } from './vaultFolder'

const file = (relativePath: string, text = relativePath) =>
  Object.assign(new File([text], relativePath.split('/').pop()!), { webkitRelativePath: relativePath })

describe('filesSource (folder input, for Firefox)', () => {
  it('finds parts by their Vault path when the folder above the download was chosen', async () => {
    const source = filesSource([
      file('Downloads/Vault Archive_18.11.2026/01. DRAWERS/07. Universal/Latch.stl', 'latch'),
      file('Downloads/Vault Archive_18.11.2026/02. SUSTAINERS/05. Universal/Rods/S-M Rods.stl'),
      file('Downloads/__MACOSX/Vault Archive_18.11.2026/01. DRAWERS/07. Universal/._Latch.stl'),
    ])

    expect(source.name).toBe('Vault Archive_18.11.2026')
    expect(await (await source.readFile('01. DRAWERS/07. Universal/Latch.stl')).text()).toBe('latch')
  })

  it('works when the download folder itself was chosen', async () => {
    const source = filesSource([file('Vault Archive_18.11.2026/01. DRAWERS/07. Universal/Latch.stl', 'latch')])
    expect(await (await source.readFile('01. DRAWERS/07. Universal/Latch.stl')).text()).toBe('latch')
  })

  it("isn't thrown off by the zip's __MACOSX folder, which repeats the folder names deeper down", async () => {
    // As unzipped on Windows: __MACOSX sorts first and holds "._" copies under a deeper "01. DRAWERS".
    const source = filesSource([
      file('Vault Archive_18.11.2026/__MACOSX/Vault Archive_18.11.2026/01. DRAWERS/07. Universal/._Latch.stl', 'mac junk'),
      file('Vault Archive_18.11.2026/Vault Archive_18.11.2026/01. DRAWERS/07. Universal/Latch.stl', 'latch'),
    ])
    expect(await (await source.readFile('01. DRAWERS/07. Universal/Latch.stl')).text()).toBe('latch')
    expect(source.name).toBe('Vault Archive_18.11.2026')
  })

  it('refuses a folder that is not the Vault download', () => {
    expect(() => filesSource([file('Photos/cat.jpg')])).toThrow(/Vault download/)
  })

  it('says which file is missing', async () => {
    const source = filesSource([file('V/01. DRAWERS/07. Universal/Latch.stl')])
    await expect(source.readFile('01. DRAWERS/07. Universal/Key Cap.stl')).rejects.toThrow(/Key Cap/)
  })
})
