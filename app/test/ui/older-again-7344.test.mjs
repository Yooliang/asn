import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { memStore } from '../helpers.mjs'
import { AsnCore, NARROW_VIEW_BASE } from '../../ui/lib/core/core.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const ID = 'M1/a1', ROW = 100, VIEW = 300, END = '沒有更早的訊息了'
const row = n => ({ k: 'them', id: `m${n}`, text: `第 ${n} 則`, t: 1000 + n })

async function open(count) {
  const core = new AsnCore({ transport: { history: async () => ({ messages: [] }) }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', log: () => {} })
  const friend = { id: ID, node: 'M1', agent: 'a1', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
  core.friends.set(ID, friend)
  core.setViewBase(NARROW_VIEW_BASE)
  core.logs.set(ID, Array.from({ length: count }, (_, i) => row(i)))
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend, log: core.paneViewOf(ID), active: true, noBar: true,
    loadOlder: async (id, opts) => opts?.trim ? { more: true, added: 0, trimmed: core.trimOlder(id) } : core.loadOlder(id) })))
  core.on('log', () => { props.log = core.paneViewOf(ID) })
  const box = m.find('.msgs')
  let top = 0
  const height = () => props.log.length * ROW
  Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: v => { top = Math.max(0, Math.min(v, height() - VIEW)) } })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: height })
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => VIEW })
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  const scroll = async v => { box.scrollTop = v; box.dispatchEvent(new Event('scroll')); await settle() }
  const toTop = async () => { for (let i = 0; i < 6; i++) await scroll(0) }
  await scroll(height())
  return { m, core, scroll, settle, toTop, toBottom: () => scroll(height()), first: () => props.log[0].text, ended: () => box.textContent.includes(END) }
}

test('#7344 往上看到第一則、回到最新、再往上：還看得到第一則', async () => {
  const p = await open(NARROW_VIEW_BASE + 30)
  try {
    assert.equal(p.first(), '第 30 則')
    await p.toTop()
    assert.equal(p.first(), '第 0 則')
    assert.equal(p.ended(), true)
    await p.toBottom()
    assert.equal(p.first(), '第 30 則')
    assert.equal(p.ended(), false, '上面還有收起來的，不能寫沒有更早的')
    await p.toTop()
    assert.equal(p.first(), '第 0 則')
    assert.equal(p.ended(), true)
  } finally { p.m.unmount() }
})

test('#7344 看過第一則之後又來很多新訊息，最前面的被收起來：往上還載得回來', async () => {
  const p = await open(NARROW_VIEW_BASE - 5)
  try {
    await p.toTop()
    assert.equal(p.ended(), true)
    await p.toBottom()
    p.core.logs.set(ID, Array.from({ length: NARROW_VIEW_BASE + 10 }, (_, i) => row(i)))
    p.core.emit('log', ID)
    await p.settle()
    assert.equal(p.first(), '第 10 則')
    assert.equal(p.ended(), false)
    await p.toTop()
    assert.equal(p.first(), '第 0 則')
  } finally { p.m.unmount() }
})
