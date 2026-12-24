export function fitSave({ base, logs, keepMax, keepMin, limit: { size, max } }) {
  const sizeOf = v => size(JSON.stringify(v))
  const build = keep => ({ ...base, logs: Object.fromEntries([...logs].map(([id, l]) => [id, l.slice(-keep)])) })
  const longest = [...logs.values()].reduce((n, l) => Math.max(n, l.length), 0)
  const start = Math.min(keepMax, Math.max(keepMin, longest))
  let keep = start, data = build(keep), total = sizeOf(data)
  while (keep > keepMin && total > max) {
    keep = Math.max(keepMin, Math.floor(keep * 0.75))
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
