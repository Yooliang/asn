import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
let reply = { peers: [], forgotten: ['old'] }
for (const k of ['setInterval', 'setTimeout']) {
  const real = globalThis[k]
  globalThis[k] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator']) Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true })
globalThis.Vue = Vue
const sent = []
globalThis.__TAURI__ = win.__TAURI__ = { core: { invoke: async (cmd, args) => { sent.push([cmd, args]); return cmd === 'device_known_list' ? reply : cmd === 'startup_info' ? { node: 'self', version: 'test' } : null } } }

const { known, refreshKnown, restoreKnown } = await import('../../ui/pages/list/launch-state.mjs')

test('#4072 電腦版：按重新記住會叫後端、之後重讀名單', async () => {
  reply = { peers: [], forgotten: ['old'] }
  await refreshKnown()
  sent.length = 0
  reply = { peers: [] }
  await restoreKnown('old')
  const mine = sent.filter(([cmd]) => cmd.startsWith('device_known_'))
  assert.deepEqual(mine.map(([cmd]) => cmd), ['device_known_restore', 'device_known_list'])
  assert.deepEqual(mine[0][1], { node: 'old' })
  assert.deepEqual(known.forgotten, [])
  reply = { peers: [], forgotten: ['old'] }
})

test('#4072 電腦版：忘記過的節點傳到設定面板，重新記住後清掉', async () => {
  await refreshKnown()
  assert.deepEqual(known.forgotten, ['old'])
  reply = { peers: [] }
  await refreshKnown()
  assert.deepEqual(known.forgotten, [])
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(list, /known: known\.shown \? \{[^}]*forgotten: known\.forgotten[^}]*\} : null/)
})
