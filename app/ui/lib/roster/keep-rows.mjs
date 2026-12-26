import { ageStep } from '../usage/usage-model.mjs'

const seenAs = (key, v) => (key === 'ageSec' ? ageStep(v) : v)

export function createRowKeeper() {
  let kept = new Map()
  return rows => {
    const next = new Map()
    const out = rows.map(row => {
      const text = JSON.stringify(row, seenAs)
      const was = kept.get(row.id)
      const same = was?.text === text ? was.row : row
      next.set(row.id, { text, row: same })
      return same
    })
    kept = next
    return out
  }
}

export function createNameKeeper() {
  let kept = []
  return rows => {
    const names = rows.map(r => r.nick)
    if (names.length !== kept.length || names.some((n, i) => n !== kept[i])) kept = names
    return kept
  }
}
