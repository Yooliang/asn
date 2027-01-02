import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
export const win = new Window({ url: 'http://localhost/' })
export const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
for (const k of ['setInterval', 'setTimeout']) {
  const real = globalThis[k]
  globalThis[k] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
const steps = [null]
let at = 0
const history = {
  get state() { return steps[at] },
  get length() { return steps.length },
  pushState(s) { steps.splice(++at, steps.length, structuredClone(s)) },
  replaceState(s) { steps[at] = structuredClone(s) },
  back() { this.go(-1) },
  go(n) {
    setImmediate(() => {
      if (!n || !(at + n in steps)) return
      at += n
      win.dispatchEvent(Object.assign(new win.Event('popstate'), { state: steps[at] }))
    })
  },
}
Object.defineProperty(win, 'history', { value: history, configurable: true })
export const focus = { on: true }
win.document.hasFocus = () => focus.on
for (const k of ['window', 'document', 'navigator', 'history', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Document', 'ShadowRoot']) Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true })
globalThis.Vue = Vue
export const answers = { startup_info: () => ({ node: 'self', version: 'test' }), relay_list: () => ({ members: [] }), relay_inbox: () => ({ messages: [] }) }
const invoke = async (cmd, args) => (await answers[cmd]?.(args)) ?? null
globalThis.__TAURI__ = win.__TAURI__ = { core: { invoke }, event: { listen: async () => () => {}, emit: async () => {}, emitTo: async () => {} } }
for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent', 'localStorage', 'matchMedia']) if (!(k in globalThis)) globalThis[k] = typeof win[k] === 'function' ? win[k].bind(win) : win[k]

export const listHtml = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
export const settle = async () => { for (let i = 0; i < 16; i++) { await new Promise(r => setImmediate(r)); await Vue.nextTick() } }
export const resize = async width => { win.innerWidth = width; win.dispatchEvent(new win.Event('resize')); await settle() }
