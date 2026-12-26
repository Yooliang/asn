export function browserLocks() {
  const names = new Map()
  const of = name => names.get(name) ?? names.set(name, { held: new Set(), line: [] }).get(name)
  const free = (row, mode) => row.held.size === 0 || (mode === 'shared' && [...row.held].every(h => h.mode === 'shared'))
  const next = row => {
    while (row.line.length && free(row, row.line[0].mode)) {
      const ask = row.line.shift()
      row.held.add(ask)
      Promise.resolve().then(() => ask.hold({ mode: ask.mode })).then(ask.resolve, ask.reject).finally(() => { row.held.delete(ask); next(row) })
    }
  }
  return {
    held: name => of(name).held.size,
    request(name, options, hold) {
      const { mode = 'exclusive', ifAvailable = false, signal } = options
      const row = of(name)
      if (ifAvailable && (row.line.length || !free(row, mode))) return Promise.resolve().then(() => hold(null))
      return new Promise((resolve, reject) => {
        const ask = { mode, hold, resolve, reject }
        row.line.push(ask)
        signal?.addEventListener('abort', () => {
          const i = row.line.indexOf(ask)
          if (i < 0) return
          row.line.splice(i, 1)
          reject(signal.reason)
          next(row)
        })
        next(row)
      })
    },
  }
}
