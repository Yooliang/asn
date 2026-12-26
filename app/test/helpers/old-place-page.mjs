import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { waitFor } from './wait-for.mjs'

const HEAD = 100, AREA = 520
const COUNT = Number(process.argv[2])
const pageSource = fs.readFileSync(0, 'utf8')
const g = globalThis, out = g.console.log.bind(g.console)
g.console = { ...g.console, log() {}, info() {}, warn() {}, error() {} }
const page = new URL('../../ui/pages/list/list.html', import.meta.url)
const W = new Window({ url: 'http://tauri.localhost/pages/list/list.html', width: 1200, height: 780, settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
W.document.write(fs.readFileSync(page, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]*rel="stylesheet"[^>]*>/g, ''))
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
run(pageSource)
W.__TAURI__ = g.__TAURI__
run(`${fs.readFileSync(createRequire(import.meta.url).resolve('vue/dist/vue.global.prod.js'), 'utf8')};globalThis.Vue=Vue`)
W.Vue = g.Vue
await import('../../ui/pages/list/list.js')

const msgs = () => W.document.querySelector('.pane:not(.pane-off) .msgs')
const rows = () => [...msgs().querySelectorAll('.msg[data-i]')]
await waitFor(() => msgs() && rows().length === COUNT, { timeout: 20_000, what: '訊息都畫出來' })
const el = msgs(), box = { w: 880, top: 0 }
const heightOf = c => (c.classList.contains('msg') ? 26 + 18 * Math.ceil(c.querySelector('.m-body').textContent.trim().length * 13 / (box.w * 0.8)) : c.textContent.trim() ? 28 : 0)
const topOf = c => { let y = 0; for (const k of el.children) { if (k === c) break; y += heightOf(k) } return y }
const total = () => topOf(null)
const scrollTo = v => { box.top = Math.max(0, Math.min(v, total() - AREA)) }
Object.defineProperties(el, { clientWidth: { get: () => box.w }, clientHeight: { get: () => AREA }, scrollHeight: { get: total }, scrollTop: { get: () => box.top, set: scrollTo } })
const proto = W.HTMLElement.prototype, plainRect = proto.getBoundingClientRect
proto.getBoundingClientRect = function () {
  if (this === el) return { top: HEAD, bottom: HEAD + AREA, left: 0, width: box.w, height: AREA }
  if (this.parentElement !== el) return plainRect.call(this)
  const top = HEAD + topOf(this) - box.top
  return { top, bottom: top + heightOf(this), left: 0, width: box.w, height: heightOf(this) }
}
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r)) }
const fire = async () => { el.dispatchEvent(new W.Event('scroll')); await settle() }
const notice = () => { for (const o of watchers) if (o.on.has(el)) o.cb([]) }
const numberOf = r => Number(/第(\d+)則/.exec(r.textContent)[1])
const topmost = () => numberOf(rows().find(r => r.getBoundingClientRect().bottom > HEAD))
const resize = async width => {
  W.innerWidth = width
  box.w = width === 1200 ? 880 : width === 900 ? 580 : width - 20
  scrollTo(box.top)
  W.dispatchEvent(new W.Event('resize'))
  await settle()
  notice()
  await settle()
  await fire()
  if (!el.isConnected) throw new Error('對話區被換掉了')
}
const toBottom = async () => { scrollTo(1e9); await fire(); await waitFor(() => el.scrollHeight - AREA - box.top === 0, { what: '停在最底' }) }
const shot = () => ({ top: topmost(), drawn: rows().length, first: numberOf(rows()[0]), gap: total() - AREA - box.top })

notice()
await toBottom()
const result = { reading: {}, bottom: [], back: {} }
for (const width of [520, 1200, 420, 1200]) { await resize(width); result.bottom.push({ width, ...shot() }) }
for (const start of [5, 9, 13, 17, 21, 23]) {
  scrollTo(1e9)
  await fire()
  scrollTo(topOf(rows()[start - 1]))
  await fire()
  result.reading[start] = [shot()]
  for (const width of [520, 1200, 420, 1200, 900, 1200]) { await resize(width); result.reading[start].push({ width, ...shot() }) }
}
await resize(520)
result.back.narrow = shot()
await toBottom()
await waitFor(() => rows().length < COUNT, { what: '收回去' }).catch(() => {})
result.back.bottom = shot()
await resize(1200)
result.back.wide = shot()
out(JSON.stringify(result))
process.exit(0)
