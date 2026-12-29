export type LetterStep = 'in' | 'over' | 'fail' | 'lost'
export type LetterMark = { id: string; step: LetterStep; at?: number }
export type LetterPlace = 'waiting' | 'here' | 'gone'

export const LETTERS_KEPT = 20

export function mergeMarks(old: readonly LetterMark[], fresh: readonly LetterMark[]): LetterMark[] {
  const all = new Map(old.map(m => [m.id, m]))
  for (const m of fresh) {
    all.delete(m.id)
    all.set(m.id, m)
  }
  return [...all.values()].slice(-LETTERS_KEPT)
}

export function carriedMarks(text: string): LetterMark[] {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    doc = undefined
  }
  const list = (doc as { letters?: unknown } | null | undefined)?.letters
  return (Array.isArray(list) ? list : []).flatMap((m: { id?: unknown; step?: unknown; at?: unknown } | null) => {
    if (typeof m?.id !== 'string' || !['in', 'over', 'fail', 'lost'].includes(m.step as string)) return []
    if (m.step === 'fail') return [{ id: m.id, step: 'fail', ...(typeof m.at === 'number' ? { at: m.at } : {}) } as LetterMark]
    return [{ id: m.id, step: m.step === 'over' ? 'over' : 'lost' } as LetterMark]
  })
}

export function createLetters(where: (id: string) => LetterPlace) {
  const followed = new Map<string, 'sent' | 'in'>()
  const enter = (id: string): LetterMark[] => {
    if (followed.get(id) !== 'sent') return []
    followed.set(id, 'in')
    return [{ id, step: 'in' }]
  }
  return {
    follow(id: string) {
      if (!followed.has(id)) followed.set(id, 'sent')
    },
    entered(ids: readonly string[]): LetterMark[] {
      return ids.flatMap(enter)
    },
    failed(ids: readonly string[], at: number): LetterMark[] {
      return ids.filter(id => followed.delete(id)).map(id => ({ id, step: 'fail', at }))
    },
    moved(): LetterMark[] {
      return [...followed.keys()].flatMap((id): LetterMark[] => {
        const place = where(id)
        if (place === 'here') return enter(id)
        if (place === 'waiting') return []
        const was = followed.get(id)
        followed.delete(id)
        return was === 'in' ? [{ id, step: 'over' }] : []
      })
    },
  }
}
