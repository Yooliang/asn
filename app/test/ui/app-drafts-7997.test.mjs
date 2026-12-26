import test from 'node:test'
import assert from 'node:assert/strict'
import { DRAFTS_MAX_CHARS, DRAFTS_WAIT_MS, createAppDrafts } from '../../ui/lib/chat/app-drafts.mjs'
import { draftsOf, setDraftKeeper } from '../../ui/lib/chat/draft-store.mjs'
import { makeStore } from '../../ui/lib/core/tauri.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const tick = () => new Promise(r => setImmediate(r))

function phone(t) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const had = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  globalThis.Vue = probe.Vue
  t.after(() => { setDraftKeeper(null); probe.unmount(); if (had) Object.defineProperty(globalThis, 'Vue', had); else delete globalThis.Vue })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = { file: null, writes: 0, logs: [], broken: '' }
  const store = makeStore('drafts', {
    load: async () => { if (p.broken === 'load') throw new Error('讀不到'); return p.file },
    save: async (name, text) => { if (p.broken === 'save') throw new Error('空間不夠'); p.writes += 1; p.file = text },
  })
  p.open = async () => {
    let hide = () => {}
    setDraftKeeper(await createAppDrafts({ store, onHide: fn => { hide = fn }, log: (...a) => p.logs.push(a.join(' ')) }))
    const drafts = draftsOf({})
    return { drafts, hide: async () => { hide(); await tick() }, wait: async ms => { t.mock.timers.tick(ms); await tick() } }
  }
  return p
}

test('#7997 三段對話各打一半，關掉再開，各自的字都在；送出的那一段是空的', async t => {
  const p = phone(t)
  const a = await p.open()
  a.drafts.write('p_a', '給甲')
  a.drafts.write('room:g1', '給群組')
  a.drafts.write('p_b', '給乙')
  a.drafts.write('p_b', '')
  await a.wait(DRAFTS_WAIT_MS)
  const b = await p.open()
  assert.deepEqual(['p_a', 'room:g1', 'p_b'].map(b.drafts.read), ['給甲', '給群組', ''])
  b.drafts.write('p_a', '')
  await b.wait(DRAFTS_WAIT_MS)
  const c = await p.open()
  assert.deepEqual(['p_a', 'room:g1'].map(c.drafts.read), ['', '給群組'])
})

test('#7997 一直打字時每秒最多存一次；縮到背景馬上存，沒有新的字就不寫', async t => {
  const p = phone(t)
  const a = await p.open()
  for (let i = 1; i <= 20; i++) { a.drafts.write('p_a', '字'.repeat(i)); await a.wait(100) }
  assert.equal(p.writes, 2)
  a.drafts.write('p_a', '最後打的')
  await a.hide()
  assert.equal(JSON.parse(p.file).texts.p_a, '最後打的')
  const writes = p.writes
  await a.hide()
  await a.wait(DRAFTS_WAIT_MS * 3)
  assert.equal(p.writes, writes)
})

test('#7997 讀不到、存不進去、存檔壞了都照常打字，原因寫進記錄，不寫內容', async t => {
  const p = phone(t)
  p.broken = 'load'
  const a = await p.open()
  p.broken = 'save'
  a.drafts.write('p_a', '機密的一句')
  await a.wait(DRAFTS_WAIT_MS)
  assert.equal(a.drafts.read('p_a'), '機密的一句')
  assert.equal(p.logs.length, 2)
  assert.ok(p.logs.every(l => !l.includes('機密')))
  p.broken = ''
  a.drafts.write('p_a', '再打一句')
  await a.wait(DRAFTS_WAIT_MS)
  assert.equal((await p.open()).drafts.read('p_a'), '再打一句')
  p.file = JSON.stringify({ texts: { p_a: 5, p_b: '好的', '': 'x' } })
  const b = await p.open()
  assert.deepEqual([b.drafts.read('p_a'), b.drafts.read('p_b')], ['', '好的'])
  p.file = '[]'
  assert.equal((await p.open()).drafts.read('p_b'), '')
})

test('#7997 太多時留最近打的那幾段', async t => {
  const p = phone(t)
  const a = await p.open(), half = '長'.repeat(DRAFTS_MAX_CHARS / 2)
  a.drafts.write('p_old', half)
  a.drafts.write('p_new', half)
  a.drafts.write('p_last', '短')
  await a.wait(DRAFTS_WAIT_MS)
  const b = await p.open()
  assert.deepEqual([b.drafts.read('p_old').length, b.drafts.read('p_new').length, b.drafts.read('p_last')], [0, half.length, '短'])
})

test('#7997 接線：電腦與手機 App 在畫面掛上之前讀回來；網頁版與截圖模式不接', () => {
  const list = jsSource('ui/pages/list/list.js')
  const at = list.indexOf('if (!isWeb && !info.shot) setDraftKeeper(await createAppDrafts({ store: store(\'drafts\')')
  assert.ok(at > 0 && at < list.indexOf('keepWindowDrafts({') && at < list.indexOf("app.mount('#app')"))
  assert.match(list, /pageVisibility\.watch\(shown => \{ if \(!shown\) void fn\(\) \}\)/)
})
