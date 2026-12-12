import { RUST_EVENTS, isShellEvent, shellEventNames } from '../core/rust-events.mjs'

const bound = new WeakMap()

const DECODE = {
  json: ([s]) => {
    const e = JSON.parse(s)
    if (!e || typeof e !== 'object') throw new Error('不是物件')
    return e
  },
  bool: ([v]) => v === true,
  callback: ([id, result]) => ({ id: String(id ?? ''), result: String(result ?? '') }),
}

export const SHELL_HOOKS = Object.freeze(Object.fromEntries(shellEventNames().map(n => [RUST_EVENTS[n].hook, n])))

export function bindShellEvents(win, hub, { log = m => console.info('[ASN]', m) } = {}) {
  if (!win || !hub) return false
  if (bound.has(win)) {
    if (bound.get(win) !== hub) log('外殼事件已經接到另一座事件中心，這次不換')
    return bound.get(win) === hub
  }
  bound.set(win, hub)
  for (const name of shellEventNames()) {
    const { hook, args } = RUST_EVENTS[name]
    win[hook] = (...a) => {
      let e
      try { e = DECODE[args](a) } catch (err) { log(`外殼事件 ${name} 的內容看不懂，丟掉：${err.message}`); return }
      hub.emit(name, e)
    }
  }
  return true
}

export function onShellEvent(win, name, fn) {
  if (!isShellEvent(name)) throw new Error(`不是外殼事件：${name}`)
  const hub = win ? bound.get(win) : null
  return hub ? hub.subscribe(name, fn) : null
}
