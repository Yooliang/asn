import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createMobileDictation } from '../../ui/lib/mobile/mobile-dictation.mjs'
import { RELISTEN_MS } from '../../ui/lib/mobile/mobile-call.mjs'
import { createOpRunner } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { draftKeyOf } from '../../ui/lib/chat/draft-store.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const friend = (n, extra = {}) => ({ id: `M1/p${n}`, node: 'M1', agent: `a${n}`, nick: `夥伴${n}`, engine: 'claude', status: 'idle', partnerId: 'p_' + String(n).repeat(20), ...extra })

async function pane() {
  let fn = null, P = null
  const native = {
    available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {}, end() {},
    onEvent(f) { fn = f; return () => { fn = null } },
  }
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: friend(1), log: [], noBar: true, phone: true, active: true,
    dictApi: {
      newDictation: ({ hints, onText } = {}) => createMobileDictation({ hints, onText, native, reactive: V.reactive, setTimer: (f, ms) => { if (ms === RELISTEN_MS) queueMicrotask(f); return 0 }, clearTimer: () => {} }),
      holdBack: () => () => {},
      keepAwake: () => {},
    },
  })))
  await settle(m)
  const box = () => m.find('textarea').value
  const type = async text => { await m.trigger(m.find('textarea'), 'input', { value: text }); await settle(m) }
  const go = async next => { P.friend = next; await settle(m) }
  const press = async () => { await m.trigger(m.find('[aria-label="語音輸入"]'), 'click'); await settle(m) }
  const emit = async e => { fn?.(e); await settle(m) }
  const send = async () => { await m.trigger(m.find('textarea').closest('form'), 'submit'); await settle(m) }
  return { m, box, type, go, press, emit, send }
}

const withPane = fn => async () => {
  const p = await pane()
  try { await fn(p) } finally { p.m.unmount() }
}

test('#3800 每位各記各的：打到一半換人是空的，換回來字還在', withPane(async p => {
  await p.type('給一號的話')
  await p.go(friend(2))
  assert.equal(p.box(), '')
  await p.type('給二號的話')
  await p.go(friend(1))
  assert.equal(p.box(), '給一號的話')
  await p.go(friend(2))
  assert.equal(p.box(), '給二號的話')
}))

test('#3800 群組也各記一份', withPane(async p => {
  const room = { id: 'room:r1', room: true, nick: '專案群', status: 'idle' }
  await p.type('私訊')
  await p.go(room)
  assert.equal(p.box(), '')
  await p.type('群組的話')
  await p.go(friend(1))
  assert.equal(p.box(), '私訊')
  await p.go(room)
  assert.equal(p.box(), '群組的話')
}))

test('#3800 送出後那一份清掉，別位的不動', withPane(async p => {
  await p.go(friend(2))
  await p.type('留給二號')
  await p.go(friend(1))
  await p.type('寄給一號')
  await p.send()
  assert.deepEqual(p.m.emitted('send'), [['寄給一號']])
  assert.equal(p.box(), '')
  await p.go(friend(2))
  assert.equal(p.box(), '留給二號')
  await p.go(friend(1))
  assert.equal(p.box(), '')
}))

test('#3800 用穩定代號當鍵：改名換了名單代號，字跟著同一位', withPane(async p => {
  assert.equal(draftKeyOf(friend(1)), 'p_' + '1'.repeat(20))
  await p.type('打到一半')
  await p.go(friend(1, { id: 'M1/改名後', nick: '新名字' }))
  assert.equal(p.box(), '打到一半')
}))

test('#3800 名單晚一步才帶穩定代號：已經打的字不不見', withPane(async p => {
  await p.go(friend(3, { partnerId: '' }))
  await p.type('先打的字')
  await p.go(friend(3))
  assert.equal(p.box(), '先打的字')
}))

test('#3800 語音講到一半換夥伴：字留在上一位，不出現在下一位', withPane(async p => {
  await p.press()
  await p.emit({ t: 'partial', text: '這句是給一號的' })
  await p.go(friend(2))
  assert.equal(p.box(), '')
  await p.emit({ t: 'result', text: '晚到的字' })
  assert.equal(p.box(), '')
  await p.go(friend(1))
  assert.equal(p.box(), '這句是給一號的。')
}))

test('#3800 手機退回清單再進來：對話窗格整個卸掉重掛，字還在', async () => {
  let S = null
  const Wrap = { props: ['s'], setup: p => () => (p.s.show ? Vue.h(ChatPane, { friend: p.s.friend, log: [], noBar: true, phone: true, active: true }) : null) }
  const m = mountComponent(Wrap, V => ({ s: (S = V.reactive({ show: true, friend: friend(4) })) }))
  const box = () => m.find('textarea').value
  try {
    await settle(m)
    await m.trigger(m.find('textarea'), 'input', { value: '退回去前打的字' })
    S.show = false
    await settle(m)
    assertNoEl(m, 'textarea')
    S.friend = friend(5); S.show = true
    await settle(m)
    assert.equal(box(), '')
    S.friend = friend(4)
    await settle(m)
    assert.equal(box(), '退回去前打的字')
  } finally { m.unmount() }
})

test('#3800 附件送到一半切走、失敗才回來：說明回到原本那一位，下一位是空的', withPane(async p => {
  const wait = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 2)); await p.m.nextTick() } }
  await p.type('這份給一號')
  const input = p.m.find('input[type="file"][multiple]')
  Object.defineProperty(input, 'files', { value: [new File(['abc'], 'a.txt', { type: 'text/plain' })], configurable: true })
  await p.m.trigger(input, 'change')
  await wait()
  const [[, caption, done]] = p.m.emitted('attach')
  assert.equal(caption, '這份給一號')
  await p.go(friend(2))
  done({ ok: false, error: '沒傳出去' })
  await wait()
  assert.equal(p.box(), '', '失敗的說明不能出現在二號')
  await p.go(friend(1))
  assert.equal(p.box(), '這份給一號')
}))

test('#3800 終端送到一半切走、送失敗退回：字回到原本那一位，下一位是空的', async () => {
  const typed = []
  let sendFailed = null
  const FakeTerm = {
    props: ['partnerId'],
    emits: ['unsent', 'used'],
    setup(props, { expose }) {
      const giveBack = Vue.getCurrentInstance().vnode.props.onUnsent
      expose({ sendLine: t => { typed.push(t); sendFailed = () => giveBack(t) }, takeFocus: () => false })
      return () => null
    },
  }
  let P = null, vm = null
  const Pane = { ...ChatPane, components: { ...ChatPane.components, TermView: FakeTerm } }
  const Wrap = { props: ['s'], setup: p => () => Vue.h(Pane, { ...p.s, ref: el => { if (el) vm = el } }) }
  const m = mountComponent(Wrap, V => ({ s: (P = V.reactive({
    friend: friend(1), selfNode: 'M1', log: [], active: true,
    termViewApi: { state: async () => ({ state: 'ok' }), input: async () => {} },
  })) }))
  const wait = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
  const box = () => m.find('textarea').value
  try {
    await wait()
    vm.toggleTerm()
    await wait()
    await m.trigger(m.find('textarea'), 'input', { value: '打給一號終端的指令' })
    await m.trigger(m.find('textarea').closest('form'), 'submit')
    await wait()
    assert.deepEqual(typed, ['打給一號終端的指令'])
    P.friend = friend(2)
    await wait()
    assert.equal(box(), '')
    sendFailed()
    await wait()
    assert.equal(box(), '', '切到二號之後才退回的字，不能出現在二號')
    P.friend = friend(1)
    await wait()
    assert.equal(box(), '打給一號終端的指令')
  } finally { m.unmount() }
})

test('#3800 切換之後才回來的字退給原本那一位：傳照片的說明、終端沒送進去的字', () => {
  const src = name => fs.readFileSync(new URL(`../../ui/lib/chat/chatpane/${name}`, import.meta.url), 'utf8')
  const photo = src('pane-photo.mjs'), compose = src('pane-compose.mjs')
  assert.match(photo, /const owner = fid\(\), key = draftKey\.value/)
  assert.match(photo, /if \(caption && !drafts\.read\(key\)\) drafts\.write\(key, caption\)/)
  assert.match(compose, /function sendToTerm\(text\) \{\s*unsentKey = draftKey\.value/)
  assert.match(compose, /const key = unsentKey \|\| draftKey\.value, now = drafts\.read\(key\)\s*drafts\.write\(key, /)
})

test('#3800 移除夥伴成功：那一份草稿清掉',withPane(async p => {
  await p.type('要移除的那位')
  await p.go(friend(2))
  const state = { show: null }
  const runner = createOpRunner({ api: {}, state, run: async () => ({ phase: 'done', text: '已移除' }), setTimer: () => 0, clearTimer: () => {} })
  await runner.start(friend(1), 'remove', {})
  await p.go(friend(1))
  assert.equal(p.box(), '')
}))
