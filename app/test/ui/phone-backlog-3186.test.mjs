import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore, PHONE_BACKLOG_AFTER_MS } from '../../ui/lib/core/core.mjs'
import { PID, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const NAME = 'T-ASN'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const roster = () => [
  { id: 'T', agents: [{ name: NAME, status: 'idle', cwd_label: 'asn' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'idle', cwd_label: 'policy-tw' }] },
].map(withCodes)

test('#3186 m2 久未回來不重複提醒：手機的名單頁（窄版）與舊手機頁用同一個門檻，電腦版不設', () => {
  assert.equal(PHONE_BACKLOG_AFTER_MS, 5 * 60_000)
  assert.match(read('../../ui/pages/m/boot.mjs'), /new AsnCore\(\{[\s\S]*?backlogAfterMs: PHONE_BACKLOG_AFTER_MS,/)
  const roster = read('../../ui/pages/list/core-roster.mjs')
  assert.match(roster, /new AsnCore\(\{[\s\S]*?backlogAfterMs: isPhone \? PHONE_BACKLOG_AFTER_MS : 0,/)
  assert.match(roster, /import \{ caps, isPhone, windowPorts as windowApi \} from '..\/..\/shells\/current-shell\.mjs'/)
})

test('#3186 m2 用這個門檻：超過 5 分鐘的舊信超過 3 封只跳一則提示、新信照常；門檻設 0（電腦）每封都跳', async () => {
  const old = new Date(Date.now() - 3_600_000).toISOString()
  const fresh = new Date().toISOString()
  const mk = (i, at) => ({ id: `00000000-0000-4000-8000-${String(900 + i).padStart(12, '0')}`, from_node: 'W', from_agent: 'W-政策', from_partner_id: PID('W', 'W-政策'), to_agent: NAME, body: `信-${i}`, trust: 'member', created_at: at })
  const msgs = [...Array.from({ length: 5 }, (_, i) => mk(i, old)), mk(9, fresh)]
  const run = async backlogAfterMs => {
    const transport = { list: async () => ({ members: roster() }), inbox: async () => ({ messages: msgs }), ack: async () => ({}) }
    const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: NAME, isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000, backlogAfterMs })
    const notes = []
    core.on('notify', n => notes.push(n))
    await core.pull('test')
    return notes.length
  }
  assert.equal(await run(PHONE_BACKLOG_AFTER_MS), 2, '5 封舊信合併成一則、新信一則')
  assert.equal(await run(0), 6, '電腦版每封都提示')
})
