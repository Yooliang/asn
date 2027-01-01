export function fakeIdb({ noOpen = false, noPut = false, hang = '', slow = 0 } = {}) {
  const stores = new Map(), seen = []
  const idb = {
    stores, seen, noOpen, noPut, hang, slow, lines: [],
    rows: name => [...(stores.get(name) ?? new Map())],
    open(name) {
      const req = {}
      setImmediate(() => {
        if (idb.noOpen) { req.error = new DOMException('The user denied permission', 'SecurityError'); req.onerror?.(); return }
        const line = { dead: false }
        idb.lines.push(line)
        req.result = { createObjectStore: s => stores.set(s, new Map()), transaction: (s, mode) => { if (line.dead) throw new DOMException('The database connection is closing.', 'InvalidStateError'); return transaction(s, mode) } }
        if (!stores.size) req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      seen.push(name)
      return req
    },
  }
  function transaction(name, mode) {
    const t = {}, todo = []
    const ask = run => { const r = {}; todo.push(() => { r.result = run(stores.get(name)) }); return r }
    t.objectStore = () => ({
      get: k => ask(m => structuredClone(m.get(k))),
      getAllKeys: () => ask(m => [...m.keys()]),
      put: (v, k) => { const kept = structuredClone(v); return ask(m => { if (idb.noPut) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); m.set(k, kept) }) },
      delete: k => ask(m => { m.delete(k) }),
      clear: () => ask(m => { m.clear() }),
    })
    const later = idb.slow ? run => setTimeout(run, idb.slow) : setImmediate
    if (idb.hang !== mode) later(() => { try { for (const step of todo) step(); t.oncomplete?.() } catch (e) { t.error = e; t.onabort?.() } })
    return t
  }
  return idb
}
