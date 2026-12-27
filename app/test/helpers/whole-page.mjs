import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const { log } = globalThis.console
export const out = log.bind(globalThis.console)

export function openPage(path, { source, query = '', width = 1200, height = 780, wire = () => {} }) {
  const g = globalThis
  g.console = { ...g.console, log() {}, info() {}, warn() {}, error() {} }
  const W = new Window({ url: `http://tauri.localhost/${path}${query}`, width, height, settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  W.document.write(fs.readFileSync(new URL(`../../ui/${path}`, import.meta.url), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]*rel="stylesheet"[^>]*>/g, ''))
  const put = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true, enumerable: true })
  for (const k of Object.getOwnPropertyNames(W)) if (!(k in g)) put(k, W[k])
  for (const k of ['window', 'document', 'location', 'history', 'navigator', 'localStorage', 'sessionStorage', 'Event', 'MouseEvent', 'CustomEvent', 'KeyboardEvent']) put(k, k === 'window' ? W : W[k])
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame']) put(k, W[k].bind(W))
  put('fetch', async () => { throw new Error('沒有網路') })
  const watchers = []
  put('ResizeObserver', class {
    constructor(cb) { this.cb = cb; this.on = new Set(); watchers.push(this) }
    observe(el) { this.on.add(el) }
    unobserve(el) { this.on.delete(el) }
    disconnect() { this.on.clear() }
  })
  const run = (0, eval)
  run(source)
  wire(g)
  W.__TAURI__ = g.__TAURI__
  run(`${fs.readFileSync(createRequire(import.meta.url).resolve('vue/dist/vue.global.prod.js'), 'utf8')};globalThis.Vue=Vue`)
  W.Vue = g.Vue
  return { W, watchers }
}
