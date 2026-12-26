import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore, PHONE_BACKLOG_AFTER_MS } from '../../ui/lib/core/core.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_MAIL_AGENT } from '../../ui/lib/web/web-presence.mjs'
import { PID, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const MIGRATIONS = new URL('../../../supabase/migrations/', import.meta.url)
const WEB_INSERT = /insert into relay\.messages[^;]*?->>'node',\s*('(?:[^']|'')*'|[^,]+),/g

const latestWebMail = () => {
  for (const f of fs.readdirSync(MIGRATIONS).filter(n => n.endsWith('.sql')).sort().reverse()) {
    const src = fs.readFileSync(new URL(f, MIGRATIONS), 'utf8').replace(/\r\n/g, '\n')
    const parts = src.split('relay.web_lane_targets(').slice(1).map(p => p.slice(0, p.indexOf('end loop')))
    const agents = parts.flatMap(p => [...p.matchAll(WEB_INSERT)].map(m => m[1]))
    if (agents.length) return { f, agents }
  }
  return null
}

const row = (i, to_agent, at) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, from_node: 'W', from_agent: '夥伴甲', from_partner_id: PID('W', '夥伴甲'),
  to_agent, body: `回信 ${i}`, trust: 'member', created_at: at,
})

async function webCore(messages) {
  const acked = []
  const backend = {
    call: async (action, { body } = {}) => {
      if (action === 'inbox') return { messages }
      if (action === 'ack') { acked.push(...body.ids); return {} }
      return {}
    },
    ping: async () => {},
  }
  const host = createWebHost({ backend, auth: { boot: async () => {}, status: () => ({ signed_in: true }), onChange: () => {} } })
  const info = await host.invoke('startup_info')
  const transport = {
    list: async () => ({ members: [{ id: 'W', agents: [{ name: '夥伴甲', status: 'idle', cwd_label: 'x' }] }].map(withCodes) }),
    inbox: () => host.invoke('relay_inbox'), ack: ids => host.invoke('relay_ack', { ids }),
  }
  const core = new AsnCore({ transport, store: memStore(), selfNode: info.node, windowName: info.window_name, aliases: info.old_names, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs: PHONE_BACKLOG_AFTER_MS, log: () => {} })
  const notes = []
  core.on('notify', n => notes.push(n))
  await core.pull('test')
  const shown = [...core.logs.values()].flat().filter(m => m.k === 'them').map(m => m.text)
  return { shown, acked, notes }
}

test('#7169 網頁版：後台寄給網頁的回信會進對話、有提示，並回報收到', async () => {
  const mail = row(1, WEB_MAIL_AGENT, new Date().toISOString())
  const { shown, acked, notes } = await webCore([mail])
  assert.deepEqual(shown, ['回信 1'])
  assert.deepEqual(acked, [mail.id])
  assert.equal(notes.length, 1)
})

test('#7169 網頁版：寄給別的視窗的信照舊不收、不回報', async () => {
  const { shown, acked } = await webCore([row(1, '別的視窗', new Date().toISOString())])
  assert.deepEqual([shown, acked], [[], []])
})

test('#7169 網頁版：關著時積了很多封，打開只合成一則提示，每封都進對話', async () => {
  const old = new Date(Date.now() - 3 * 3_600_000).toISOString()
  const { shown, acked, notes } = await webCore(Array.from({ length: 7 }, (_, i) => row(i + 1, WEB_MAIL_AGENT, old)))
  assert.equal(shown.length, 7)
  assert.equal(acked.length, 7)
  assert.equal(notes.length, 1)
})

test('#7169 後台寫給網頁的收件視窗名，要和網頁認的同一個', () => {
  const found = latestWebMail()
  assert.ok(found?.agents.length >= 2, '找不到後台寄信給網頁的那幾行')
  for (const agent of found.agents) assert.equal(agent, `'${WEB_MAIL_AGENT}'`, `${found.f} 寄給網頁的收件視窗名變了，網頁會收不到信`)
})
