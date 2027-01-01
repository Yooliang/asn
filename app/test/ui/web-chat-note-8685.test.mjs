import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore, PHONE_BACKLOG_AFTER_MS } from '../../ui/lib/core/core.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { newsOfFrame } from '../../ui/lib/web/web-resume.mjs'
import { WEB_MAIL_AGENT } from '../../ui/lib/web/web-presence.mjs'
import { PID, U, fid, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const FID = fid('W', '夥伴甲')
const SAID = '夥伴甲 已換班，新視窗接手了。'
const mail = (i, kind, minutesAgo) => ({
  id: U(i), from_node: 'W', from_agent: '夥伴甲', from_partner_id: PID('W', '夥伴甲'), to_agent: WEB_MAIL_AGENT, body: kind ? '後台的字' : `回信 ${i}`,
  kind, fanout_id: U(1000 + i), trust: 'member', created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
})
const asHistory = m => ({ id: m.id, fanout_id: m.fanout_id, ids: [m.id], dir: 'them', kind: m.kind, body: m.body, created_at: m.created_at })

async function webPage({ inbox = [], history = [] }) {
  const acked = [], box = [...inbox]
  const backend = {
    call: async (action, { body } = {}) => {
      if (action === 'inbox') return { messages: [...box] }
      if (action === 'ack') { acked.push(...body.ids); body.ids.forEach(id => { const i = box.findIndex(m => m.id === id); if (i >= 0) box.splice(i, 1) }); return {} }
      if (action === 'chat_history') return { messages: history }
      return {}
    },
    ping: async () => {},
  }
  const host = createWebHost({ backend, auth: { boot: async () => {}, status: () => ({ signed_in: true }), onChange: () => {} } })
  const info = await host.invoke('startup_info')
  const transport = {
    list: async () => ({ members: [{ id: 'W', agents: [{ name: '夥伴甲', status: 'idle', cwd_label: 'x' }] }].map(withCodes) }),
    inbox: () => host.invoke('relay_inbox'), ack: ids => host.invoke('relay_ack', { ids }),
    history: async () => backend.call('chat_history'),
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: info.node, windowName: info.window_name, aliases: info.old_names, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs: PHONE_BACKLOG_AFTER_MS, log: () => {} })
  const notes = []
  core.on('notify', n => notes.push(n))
  await core.refreshRoster()
  return { core, acked, notes, said: () => core.logOf(FID).map(m => [m.k, m.text]) }
}

test('#8685 網頁拉到積著的小字：每則一行灰字、確認收到，不算未讀、不跳提示', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => mail(i + 1, 'sys:handover_ok', 50 - i))
  const w = await webPage({ inbox: rows })
  await w.core.pull('test')
  assert.deepEqual(w.said(), rows.map(() => ['sys', SAID]))
  assert.deepEqual(w.acked, rows.map(r => r.id))
  assert.deepEqual([w.core.friends.get(FID).unread, w.notes.length], [0, 0])
})

test('#8685 往來記錄先載進來、同一則再從收信來：只有一行，照樣確認收到', async () => {
  const rows = [mail(1, 'sys:handover_ok', 20), mail(2, null, 10)]
  const w = await webPage({ inbox: rows, history: rows.map(asHistory) })
  await w.core.syncHistory(FID, { force: true })
  await w.core.pull('test')
  assert.deepEqual(w.said(), [['sys', SAID], ['them', '回信 2']])
  assert.deepEqual(w.acked, rows.map(r => r.id))
})

test('#8685 常駐連線直接推來的小字：當場出現，不算未讀、不跳提示', async () => {
  const row = mail(1, 'sys:handover_ok', 0)
  const news = newsOfFrame({ v: 1, t: 'msg', seq: 1, kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [row] } })
  const w = await webPage({})
  await w.core.pull('link', news.mail)
  assert.deepEqual([w.said(), w.acked], [[['sys', SAID]], [row.id]])
  assert.deepEqual([w.core.friends.get(FID).unread, w.notes.length], [0, 0])
})
