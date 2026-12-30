import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'

function world({ on = true } = {}) {
  const b = roomBackend()
  b.on = on
  b.say('一'); b.mine('二')
  const seen = []
  const backend = { call: async (action, { query } = {}) => {
    seen.push({ action, query })
    if (action === 'room_list') return b.rooms()
    if (action === 'room_read') return b.readRoom({ since: Number(query.since), limit: Number(query.limit), mark: query.mark === 1, held_to: query.held_to })
    throw new Error(`沒準備 ${action}`)
  } }
  const host = createLiffHost({ backend, login: { renew: async () => ({ ok: false, reason: 'unusable' }) } })
  const app = createLiffApp({ hostCall: host.invoke, nav: () => {}, log: () => {}, every: () => 1, screen: { visible: () => true } })
  return { b, app, reads: () => seen.filter(s => s.action === 'room_read').map(s => s.query.held_to) }
}

const reopen = async w => { w.app.hub.st.logs[ROOM] = []; await w.app.hub.read(ROOM, { force: true }) }

test('LINE 入口的群組也從同一份帳本讀；頁面不能用了就清掉', async () => {
  const w = world()
  assert.equal(await w.app.open(liffRoute(`/c/${ROOM}`)), 'room')
  await reopen(w)
  assert.deepEqual(w.reads(), [undefined, 2])
  assert.deepEqual(w.app.roomView().log.map(m => m.text), ['一', '二'])
  w.app.unusable('suspended')
  await reopen(w)
  assert.equal(w.reads().at(-1), undefined)
})

test('LINE 入口：開關關著，每一次讀都不帶帳本的參數', async () => {
  const w = world({ on: false })
  await w.app.open(liffRoute(`/c/${ROOM}`))
  await reopen(w)
  assert.deepEqual(w.reads(), [undefined, undefined])
})
