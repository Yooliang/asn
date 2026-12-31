import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'

const LONG_MS = 1000

export async function openPage(html, { state = {}, table: extra = {}, width = 1200 } = {}) {
  const g = globalThis
  if (g.window) throw new Error('這支測試已經有一個畫面：可能開過一次真頁面，或直接、經別的小工具用了 render.mjs。render.mjs 收尾時會把 document 拆掉，真頁面的定時檢查就會紅，請分成兩支測試檔')
  const page = new URL(`../../ui/${html}`, import.meta.url)
  const text = fs.readFileSync(page, 'utf8')
  const W = new Window({ url: `http://tauri.localhost/${html}`, width, height: 780, settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  W.document.write(text.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]*rel="stylesheet"[^>]*>/g, ''))
  const put = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true, enumerable: true })
  const { setTimeout: later, setInterval: every } = g
  put('setInterval', (...a) => { const t = every(...a); t.unref(); return t })
  put('setTimeout', (fn, ms, ...a) => { const t = later(fn, ms, ...a); if (ms >= LONG_MS) t.unref(); return t })
  for (const k of Object.getOwnPropertyNames(W)) if (!(k in g)) put(k, W[k])
  for (const k of ['document', 'location', 'history', 'navigator', 'localStorage', 'sessionStorage', 'Event', 'MouseEvent', 'CustomEvent', 'KeyboardEvent']) put(k, W[k])
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame']) put(k, W[k].bind(W))
  put('window', W)
  put('fetch', async () => { throw new Error('沒有網路') })
  const logged = []
  for (const level of ['log', 'info', 'warn', 'error']) console[level] = (...a) => { logged.push(a.map(String).join(' ')) }
  const run = (0, eval)
  run(injectSource({ ...tableFor({ name: 'live', page: html, state }), ...extra }))
  W.__TAURI__ = g.__TAURI__
  setHost(makeHost())
  run(`${fs.readFileSync(createRequire(import.meta.url).resolve('vue/dist/vue.global.prod.js'), 'utf8')};globalThis.Vue=Vue`)
  W.Vue = g.Vue
  await import(new URL(/<script type="module" src="([^"]+)"/.exec(text)[1], page))
  const emit = async (event, payload) => {
    for (const fn of g.__smokeListeners?.[event] ?? []) fn({ event, payload })
    await g.Vue.nextTick()
  }
  const answer = values => { g.__smokeOverride = { ...g.__smokeOverride, ...values } }
  return { doc: W.document, win: W, emit, answer, logged }
}
