import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasNudge, stripNudge } from '../../ui/lib/chat/text.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeRelayApi } from '../../ui/lib/core/tauri.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { sendBody } from '../../ui/lib/web/web-requests.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { PID, fid } from '../smoke/smoke-codes.mjs'

const BASE = 'https://relay.example.test'
const MAIL = '11111111-1111-4111-8111-111111111111'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

async function webChat({ online = true } = {}) {
  const sent = [], net = { online }
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    if (action === 'send') { if (!net.online) throw new TypeError('Failed to fetch'); sent.push(JSON.parse(init.body)) }
    const json = action === 'list' ? { members: [{ id: 'Q', name: '辦公室', online: true, agents: [{ name: '審稿', status: 'idle', partner_id: PID('Q', '審稿') }] }] } : action === 'send' ? { id: MAIL } : {}
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => json, text: async () => JSON.stringify(json) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {} })
  const host = createWebHost({ storage: memory(), backend, base: BASE, fetchFn, releases: async () => [] })
  const core = new AsnCore({ transport: makeRelayApi(host.invoke), store: { load: async () => null, save: async () => {} }, selfNode: 'web', windowName: '網頁', pollMs: 1e9, rosterMs: 1e9, statusPollMs: 1e9, log: () => {} })
  await core.refreshRoster()
  return { core, sent, id: fid('Q', '審稿') }
}

test('#7127 網頁版傳送震動：送出一封認得出是震動的信，自己這邊留下一筆震動', async () => {
  const { core, sent, id } = await webChat()
  assert.deepEqual(await core.nudge(id), { ok: true })
  assert.equal(sent.length, 1)
  assert.ok(hasNudge(sent[0].body))
  assert.equal(stripNudge(sent[0].body), '')
  assert.deepEqual([sent[0].to_node, sent[0].expects_reply, 'nudge' in sent[0]], ['Q', false, false])
  assert.ok(core.logs.get(id).some(m => m.mine && m.nudge))
})

test('#7127 斷網時按傳送震動：說連線失敗，不說「內文是空的」', async () => {
  const { core, id } = await webChat({ online: false })
  const r = await core.nudge(id)
  assert.equal(r.ok, false)
  assert.doesNotMatch(r.error, /內文是空的/)
  assert.match(JSON.stringify(core.logs.get(id)), /連不上|連線/)
})

test('#7127 震動的內文由網頁自己組，跟電腦那一份一樣；空白訊息照舊擋下', () => {
  const nudge = { to_node: 'Q', nudge: true, body: '偽造', expects_reply: false, voice: true }
  const rust = srcModule('relay.rs')
  const format = /fn nudge_text\(screen: &str\) -> String \{\s*format!\("([^"]+)"\)/.exec(rust)[1]
  const hint = /pub const NUDGE_HINT: &str = "([^"]+)"/.exec(rust)[1]
  const made = sendBody({ payload: nudge })
  assert.equal(made.body, format.replace('\\n', '\n').replace('{screen}', '網頁').replace('{NUDGE_HINT}', hint))
  assert.ok(!('voice' in made))
  assert.throws(() => sendBody({ payload: { ...nudge, expects_reply: true } }), /震動不等回信/)
  assert.throws(() => sendBody({ payload: { to_node: 'Q', body: '  ', expects_reply: true } }), /內文是空的/)
})
