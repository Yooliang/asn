export const toNextDay = (n = new Date()) => new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 1).getTime() - n.getTime()

export function fakeFive() {
  const real = { st: globalThis.setTimeout, ct: globalThis.clearTimeout }
  const pending = new Map(), armed = []
  let seq = 0
  const isDayTimer = ms => Math.abs(ms - toNextDay()) < 50
  globalThis.setTimeout = (f, ms, ...a) => {
    if (!(ms > 4000 && ms <= 12000) || isDayTimer(ms)) return real.st(f, ms, ...a)
    const id = `five-${++seq}`
    pending.set(id, f); armed.push(ms)
    return id
  }
  globalThis.clearTimeout = id => { if (typeof id === 'string' && pending.has(id)) pending.delete(id); else real.ct(id) }
  return { pending, armed, fire() { const fs = [...pending.values()]; pending.clear(); fs.forEach(f => f()) }, restore() { globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct } }
}
