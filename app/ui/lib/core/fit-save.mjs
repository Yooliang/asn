const rowSizes = new WeakMap()

function sizeOfRow(row, size) {
  const known = rowSizes.get(row)
  if (known?.size === size) return known.n
  const n = size(JSON.stringify(row)) - size('')
  rowSizes.set(row, { size, n })
  return n
}

export function fitSave({ base, logs, keepMax, keepMin, limit: { size, max } }) {
  const sizeOf = v => size(JSON.stringify(v))
  const build = keep => ({ ...base, logs: Object.fromEntries([...logs].map(([id, l]) => [id, l.slice(-keep)])) })
  const longest = [...logs.values()].reduce((n, l) => Math.max(n, l.length), 0)
  const start = Math.min(keepMax, Math.max(keepMin, longest))
  const shrink = keep => Math.max(keepMin, Math.floor(keep * 0.75))
  const rows = [...logs.values()].map(l => l.slice(-start).map(r => sizeOfRow(r, size)))
  const guess = keep => rows.reduce((sum, l) => { for (let i = Math.max(0, l.length - keep); i < l.length; i++) sum += l[i]; return sum }, 0)
  let keep = start
  while (keep > keepMin && guess(keep) > max) keep = shrink(keep)
  let data = build(keep), total = sizeOf(data)
  while (keep > keepMin && total > max) {
    keep = shrink(keep)
    data = build(keep)
    total = sizeOf(data)
  }
  const dropped = []
  const lastT = id => data.logs[id].at(-1)?.t ?? 0
  const oldestFirst = total > max ? Object.keys(data.logs).sort((a, b) => lastT(a) - lastT(b)) : []
  const newest = oldestFirst.pop()
  for (const id of oldestFirst) {
    if (total <= max) break
    total -= sizeOf(data.logs[id]) + sizeOf(id) + 2
    delete data.logs[id]
    dropped.push(id)
  }
  while (total > max && data.logs[newest]?.length > 1) {
    data.logs[newest] = data.logs[newest].slice(Math.ceil(data.logs[newest].length / 2))
    total = sizeOf(data)
  }
  return { data, dropped, keep, trimmed: keep < start }
}
