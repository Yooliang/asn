import test from 'node:test'
import assert from 'node:assert/strict'
import { draftsOf } from '../../ui/lib/chat/draft-store.mjs'
import { DRAFT_FILE, DRAFT_LOAD_WAIT_MS, DRAFT_SAVE_MS, DRAFTS_MAX, fitDrafts, keepDraftFile } from '../../ui/lib/chat/draft-file.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }

function clock() {
  let now = 0, seq = 0
  const jobs = new Map()
  return {
    setTimeout: (fn, ms) => { jobs.set(++seq, { fn, at: now + ms }); return seq },
    clearTimeout: id => jobs.delete(id),
    async pass(ms) {
      now += ms
      for (const [id, j] of [...jobs]) if (j.at <= now) { jobs.delete(id); j.fn() }
      await settle()
    },
  }
}

function device(t) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const Vue = probe.Vue
  const had = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  globalThis.Vue = Vue
  t.after(() => { probe.unmount(); if (had) Object.defineProperty(globalThis, 'Vue', had); else delete globalThis.Vue })
  const disk = { text: null, writes: 0 }
  const open = async ({ load, save } = {}) => {
    const drafts = draftsOf({}), timers = clock(), warns = [], subs = []
    let shown = true
    const store = {
      load: load ?? (async () => (disk.text ? JSON.parse(disk.text) : null)),
      save: save ?? (async data => { disk.text = JSON.stringify(data); disk.writes++ }),
    }
    const scope = Vue.effectScope()
    let ready = false
    const done = scope.run(() => keepDraftFile({ store, drafts, watch: Vue.watch, timers, warn: m => warns.push(m), screen: { visible: () => shown, onVisibility: fn => subs.push(fn) } })).then(() => { ready = true })
    await settle()
    return {
      drafts, warns, done, pass: timers.pass, ready: () => ready,
      type: (key, text) => drafts.write(key, text),
      hide: async () => { shown = false; subs.forEach(fn => fn()); await settle() },
      kill: () => scope.stop(),
    }
  }
  return { disk, open, saved: () => JSON.parse(disk.text ?? '{}').texts ?? {} }
}

test('#7997：三段對話各打一半，ASN 被關掉再開，各自的字都在', async t => {
  const { open, disk } = device(t)
  const a = await open()
  a.type('p_a', '第一段'); a.type('p_b', '第二段'); a.type('room:r1', '群組那段')
  assert.equal(disk.writes, 0, '還在打，先不存')
  await a.pass(DRAFT_SAVE_MS)
  assert.equal(disk.writes, 1)
  a.kill()
  const b = await open()
  assert.deepEqual(b.drafts.all(), { p_a: '第一段', p_b: '第二段', 'room:r1': '群組那段' })
  await b.pass(DRAFT_SAVE_MS)
  assert.equal(disk.writes, 1, '讀回來的不用再存一次')
})

test('#7997：每按一個字都重新等，停下來才存一次', async t => {
  const { open, disk, saved } = device(t)
  const a = await open()
  for (const text of ['你', '你好', '你好嗎']) { a.type('p_a', text); await a.pass(DRAFT_SAVE_MS - 1) }
  assert.equal(disk.writes, 0)
  await a.pass(1)
  assert.deepEqual([disk.writes, saved()], [1, { p_a: '你好嗎' }])
})

test('#7997：送出或清空馬上從這台拿掉，重開後輸入框是空的', async t => {
  const { open, saved } = device(t)
  const a = await open()
  a.type('p_a', '要送的'); a.type('p_b', '別段')
  await a.pass(DRAFT_SAVE_MS)
  a.type('p_a', '')
  await settle()
  assert.deepEqual(saved(), { p_b: '別段' }, '不等那一兩秒，免得送過的又跑回來')
  a.kill()
  assert.equal((await open()).drafts.read('p_a'), '')
})

test('#7997：縮到背景馬上存，沒有新的字就不寫', async t => {
  const { open, disk, saved } = device(t)
  const a = await open()
  await a.hide()
  assert.equal(disk.writes, 0)
  a.type('p_a', '切去查東西')
  await a.hide()
  assert.deepEqual([disk.writes, saved()], [1, { p_a: '切去查東西' }])
  await a.pass(DRAFT_SAVE_MS)
  assert.equal(disk.writes, 1)
})

test('#7997：讀回之前就開始打，剛打的留著，別段照樣回來；讀回之前不會先把舊的蓋掉', async t => {
  const { open, disk, saved } = device(t)
  disk.text = JSON.stringify({ texts: { p_a: '舊的', p_b: '別段', p_c: '送過了' } })
  let give
  const b = await open({ load: () => new Promise(r => { give = () => r(JSON.parse(disk.text)) }) })
  assert.equal(b.ready(), false)
  await b.pass(DRAFT_LOAD_WAIT_MS)
  assert.equal(b.ready(), true, '讀得慢也不擋著畫面')
  b.type('p_a', '新的'); b.type('p_c', '再打'); b.type('p_c', '')
  await b.pass(DRAFT_SAVE_MS)
  assert.equal(disk.writes, 0)
  give(); await settle()
  assert.deepEqual(b.drafts.all(), { p_a: '新的', p_b: '別段' })
  assert.deepEqual(saved(), { p_a: '新的', p_b: '別段' })
})

test('#7997：存檔壞掉、讀不到、存不進去都照常打字，記一行', async t => {
  const { open, disk } = device(t)
  disk.text = JSON.stringify({ texts: { p_a: 5, p_b: '', p_c: '好的' } })
  assert.deepEqual((await open()).drafts.all(), { p_c: '好的' })
  const b = await open({ load: async () => { throw new Error('讀不到') }, save: async () => { throw new Error('硬碟滿了') } })
  b.type('p_a', '照打')
  await b.pass(DRAFT_SAVE_MS)
  assert.equal(b.drafts.read('p_a'), '照打')
  assert.deepEqual(b.warns, ['[ASN] 打到一半的字讀不回來：讀不到', '[ASN] 打到一半的字存不進這台：硬碟滿了'])
})

test('#7997：太長的那一段不存，其他段照存', async t => {
  const { open, saved } = device(t)
  const a = await open()
  a.type('p_long', '長'.repeat(DRAFTS_MAX)); a.type('p_a', '短的')
  await a.pass(DRAFT_SAVE_MS)
  assert.deepEqual(saved(), { p_a: '短的' })
  assert.deepEqual(a.warns, ['[ASN] 打到一半的字太長，有 1 段對話這次不存'])
  assert.deepEqual(fitDrafts({ a: '123', b: '12' }, 7), { a: '123', b: '12' })
  assert.deepEqual(fitDrafts({ a: '123', b: '12' }, 6), { b: '12' })
})

test('#7997：名單視窗開畫面前先讀回來；網頁版與截圖不走這份；後端認得這個存檔名', () => {
  const src = jsSource('ui/pages/list/list.js')
  const at = src.indexOf('await keepDraftFile({ store: store(DRAFT_FILE), drafts: draftsOf(app), watch, screen: pageScreen })')
  assert.ok(at > 0 && at < src.indexOf("app.mount('#app')"))
  assert.match(src, /if \(!isWeb && !info\.shot\) await keepDraftFile\(/)
  assert.ok(srcModule('settings/raw.rs').includes(`"${DRAFT_FILE}" => Ok(RawName::Drafts)`))
})
