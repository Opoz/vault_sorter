/**
 * Saved Layouts in the browser. Each Layout is one key, so one bad entry never takes the others down.
 * If the browser refuses storage (private windows, blocked site data), layouts live in memory for the
 * session and `persistent` says so, so the page can tell the person.
 */
import { DEFAULT_EDGE_MARGIN_MM } from '../engine/plates'
import { DEFAULT_COLOURS, type Colours, type EditorLayout } from './layoutOps'
import { toV3Path } from './vaultV3'

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

export interface LayoutStore {
  /** False when the browser refused storage and layouts only last until the tab closes. */
  readonly persistent: boolean
  /** Keys of saved entries that couldn't be read. */
  readonly unreadable: readonly string[]
  list(): EditorLayout[]
  load(id: string): EditorLayout | undefined
  save(layout: EditorLayout): void
  remove(id: string): void
  duplicate(id: string): EditorLayout | undefined
}

const PREFIX = 'vault-planner:layout:'
const SCHEMA = 1

/** Bring a layout saved by any earlier version up to the current shape. */
export function upgradeLayout(raw: unknown): EditorLayout | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const data = raw as Record<string, unknown>
  if (typeof data.id !== 'string' || typeof data.name !== 'string' || !Array.isArray(data.towers)) return undefined
  // Before the secondary colour existed, "accent" was the colour of keys, locks and handles: that is now secondary.
  const colours = data.colours as Partial<Colours> | undefined
  const upgradedColours = colours && !colours.secondary
    ? { ...DEFAULT_COLOURS, body: colours.body ?? DEFAULT_COLOURS.body, secondary: colours.accent ?? DEFAULT_COLOURS.secondary }
    : colours ?? DEFAULT_COLOURS
  // Before Columns, a Row was its Units side by side sharing one Height: each Unit becomes a Column of its own.
  const towers = (data.towers as { rows?: unknown[]; printed?: Record<string, number>; paint?: Record<string, string> }[]).map((tower) => ({
    ...tower,
    // Print progress and paint saved against the v2 Vault files follow them to their v3 names.
    ...(tower.printed ? { printed: rekeyed(tower.printed, toV3Path) } : {}),
    ...(tower.paint ? { paint: rekeyed(tower.paint, (key) => key.split('|').map((part, i) => (i === 1 ? toV3Path(part) : part)).join('|')) } : {}),
    rows: (tower.rows ?? []).map((row) => {
      const r = row as { id: string; height?: string; units?: { width: string }[]; columns?: unknown }
      if (r.columns || !r.units) return row
      return { id: r.id, columns: r.units.map((u) => ({ id: crypto.randomUUID(), width: u.width, units: [{ ...u, height: r.height }] })) }
    }).map((row) => {
      // Baseplates with handles are no longer offered (a drawer never needs them): those become plain.
      const r = row as { columns?: { units?: { baseplate?: string }[] }[] }
      if (!r.columns) return row
      return { ...r, columns: r.columns.map((c) => ({ ...c, units: (c.units ?? []).map((u) =>
        u.baseplate === '1 handle' || u.baseplate === '2 handles' ? { ...u, baseplate: 'plain' } : u) })) }
    }),
  }))
  return {
    splitParts: 'auto',
    allowColourMixing: false,
    plateEdgeMm: DEFAULT_EDGE_MARGIN_MM,
    plateDensity: 'normal',
    updatedAt: 0,
    ...(data as object),
    towers,
    colours: upgradedColours,
  } as unknown as EditorLayout
}

/** An object with its keys renamed; values for keys that end up the same add up. */
function rekeyed<T extends number | string>(record: Record<string, T>, rename: (key: string) => string): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    const k = rename(key)
    out[k] = (typeof value === 'number' && typeof out[k] === 'number' ? out[k] + value : value) as T
  }
  return out
}

export function createLayoutStore(storage: KeyValueStorage): LayoutStore {
  const memory = new Map<string, EditorLayout>()
  const unreadable: string[] = []
  let persistent = true

  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(PREFIX)) continue
      try {
        const parsed = JSON.parse(storage.getItem(key) ?? '')
        const layout = upgradeLayout(parsed?.schema === SCHEMA ? parsed.layout : parsed)
        if (layout) memory.set(layout.id, layout)
        else unreadable.push(key)
      } catch {
        unreadable.push(key)
      }
    }
  } catch {
    persistent = false
  }

  const write = (layout: EditorLayout) => {
    if (!persistent) return
    try {
      storage.setItem(PREFIX + layout.id, JSON.stringify({ schema: SCHEMA, layout }))
    } catch {
      persistent = false
    }
  }

  const store: LayoutStore = {
    get persistent() { return persistent },
    unreadable,
    list: () => [...memory.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    load: (id) => memory.get(id),
    save(layout) {
      memory.set(layout.id, layout)
      write(layout)
    },
    remove(id) {
      memory.delete(id)
      if (!persistent) return
      try {
        storage.removeItem(PREFIX + id)
      } catch {
        persistent = false
      }
    },
    duplicate(id) {
      const original = memory.get(id)
      if (!original) return undefined
      const copy = { ...original, id: crypto.randomUUID(), name: `${original.name} (copy)`, updatedAt: Date.now() }
      store.save(copy)
      return copy
    },
  }
  return store
}
