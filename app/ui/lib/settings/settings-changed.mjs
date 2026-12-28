const UNKNOWN = Symbol('unknown')
const stores = new WeakMap()
const textOf = v => (v === null ? undefined : JSON.stringify(v))

export function rememberSaved(store, values) {
  stores.set(store, new Map(Object.entries(values ?? {}).map(([k, v]) => [k, textOf(v)])))
}

export function lastSaved(store, key, start) {
  const known = stores.get(store)
  if (!known?.has(key)) return start
  const text = known.get(key)
  return text === UNKNOWN || text === undefined ? null : JSON.parse(text)
}

export function noteSaved(store, fields) {
  const known = stores.get(store)
  if (known) for (const [k, v] of Object.entries(fields)) known.set(k, textOf(v))
}

export function takeChanged(store, fields) {
  const known = stores.get(store)
  if (!known) return fields
  const changed = Object.entries(fields).filter(([k, v]) => (known.has(k) ? known.get(k) !== textOf(v) : v !== null))
  for (const [k, v] of changed) known.set(k, textOf(v))
  return Object.fromEntries(changed)
}

export function forgetSaved(store, keys) {
  const known = stores.get(store)
  if (known) for (const k of keys) known.set(k, UNKNOWN)
}
