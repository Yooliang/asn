import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createWindowHub } from '../../ui/lib/core/event-hub.mjs'
import { draftsOf } from '../../ui/lib/chat/draft-store.mjs'
import { followWindowDraft, keepWindowDrafts } from '../../ui/lib/chat/window-drafts.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const tick = () => new Promise(r => setTimeout(r, 0))
const settle = async () => { for (let i = 0; i < 5; i++) await tick() }

function desk(t, { answer = true } = {}) {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const Vue = probe.Vue
  const had = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
  globalThis.Vue = Vue
  t.after(() => { probe.unmount(); if (had) Object.defineProperty(globalThis, 'Vue', had); else delete globalThis.Vue })
  const regs = new Set(), sent = []
  const listen = async (evt, fn) => { const r = { evt, fn }; regs.add(r); return () => regs.delete(r) }
  const emit = async (evt, p) => { sent.push([evt, p]); for (const r of [...regs]) if (r.evt === evt) r.fn(p) }
  const main = { hub: createWindowHub({ listen, emit }), drafts: draftsOf({}) }
  if (answer) keepWindowDrafts({ hub: main.hub, emit, drafts: main.drafts })
  const open = async (start = 'p_a') => {
    const hub = createWindowHub({ listen, emit }), drafts = draftsOf({}), key = Vue.ref(start), warns = []
    const scope = Vue.effectScope()
    scope.run(() => followWindowDraft({ hub, emit, drafts, key: () => key.value, watch: Vue.watch, warn: m => warns.push(m) }))
    await settle()
    return {
      key, drafts, warns,
      box: () => drafts.read(key.value),
      type: async text => { drafts.write(key.value, text); await settle() },
      close: () => { scope.stop(); hub.dispose() },
    }
  }
  return { main, open, sent, emit }
}

test('#7573：對話視窗打到一半關掉，再開同一位字還在', async t => {
  const { open } = desk(t)
  const w = await open()
  await w.type('打到一半')
  w.close()
  const again = await open()
  assert.equal(again.box(), '打到一半')
  await again.type('')
  again.close()
  assert.equal((await open()).box(), '')
})

test('#7573：兩位的字各記各的', async t => {
  const { open, main } = desk(t)
  const a = await open('p_a'), b = await open('p_b')
  await a.type('給甲')
  await b.type('給乙')
  assert.deepEqual([a.box(), b.box()], ['給甲', '給乙'])
  a.close(); b.close()
  assert.deepEqual([(await open('p_b')).box(), (await open('p_a')).box()], ['給乙', '給甲'])
  assert.deepEqual([main.drafts.read('p_a'), main.drafts.read('p_b')], ['給甲', '給乙'])
})

test('#7573：兩扇視窗同時開，各拿各的字，不被另一扇的回覆搶先', async t => {
  const { open, main } = desk(t)
  main.drafts.write('p_a', '甲的')
  main.drafts.write('p_b', '乙的')
  const [a, b] = await Promise.all([open('p_a'), open('p_b')])
  assert.deepEqual([a.box(), b.box()], ['甲的', '乙的'])
})

test('#7573：名單還沒到、還不知道是哪一位時不問；知道了才問', async t => {
  const { open, main, sent } = desk(t)
  main.drafts.write('p_a', '合併時打的')
  const w = await open('')
  assert.equal(sent.length, 0)
  w.key.value = 'p_a'
  await settle()
  assert.equal(w.box(), '合併時打的')
})

test('#7573：回覆到之前已經開始打字，不蓋掉剛打的', async t => {
  const { open, emit, sent } = desk(t, { answer: false })
  const w = await open()
  assert.deepEqual(sent, [['asn:cmd', { op: 'draft-hello', key: 'p_a' }]])
  await w.type('剛打的')
  await emit('asn:draft', { key: 'p_a', text: '舊的' })
  assert.equal(w.box(), '剛打的')
})

test('#7573：問過一次就不再收，之後送來的不會塞回輸入框', async t => {
  const { open, emit } = desk(t)
  const w = await open()
  await emit('asn:draft', { key: 'p_a', text: '晚到的' })
  await settle()
  assert.equal(w.box(), '')
})

test('#7573：名單視窗只收得懂的內容', async t => {
  const { main, emit } = desk(t)
  await settle()
  await emit('asn:cmd', { op: 'draft', key: 'p_a', text: { bad: 1 } })
  await emit('asn:cmd', { op: 'draft', text: '沒有是誰的' })
  await emit('asn:cmd', { op: 'send', key: 'p_a', text: '別的指令' })
  assert.deepEqual([main.drafts.read('p_a'), main.drafts.read('')], ['', ''])
})

test('#7573：接線：名單視窗用自己的草稿，對話視窗跟著那一位', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /keepWindowDrafts\(\{ hub: core\.hub, emit, drafts: draftsOf\(app\) \}\)/)
  const chat = fs.readFileSync(new URL('../../ui/pages/chat/chat.js', import.meta.url), 'utf8')
  assert.match(chat, /followWindowDraft\(\{ hub: eventHub, emit, drafts: draftsOf\(app\), key: \(\) => draftKeyOf\(f\.value\), watch \}\)/)
})
