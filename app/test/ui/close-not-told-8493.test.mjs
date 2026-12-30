import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_GIVE_UP_MS, STALE_TEXT } from '../../ui/lib/partner/partner-ops.mjs'
import { closedOnRoster, rosterLook } from '../../ui/lib/partner/roster-look.mjs'
import { runBanner } from '../../ui/lib/mobile/mobile-ops.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { PID, fid } from '../fake-relay.mjs'

const read = p => readFileSync(new URL(`../../ui/pages/${p}`, import.meta.url), 'utf8')
const pick = (src, re) => re.exec(src)?.[1] ?? assert.fail(`接線不見了：${re}`)
const LIST_WIRE = pick(read('list/chat-open.mjs'), /^(rosterLook\.read = [^\n]*)$/m)
const CHAT_WIRE = pick(read('chat/chat.js'), /^ +(rosterLook\.read = [^\n]*)$/m)
afterEach(() => { rosterLook.read = null })

const row = (name, more = {}) => ({ name, partner_id: PID('H', name), status: 'idle', online: true, engine: 'claude', ...more })
const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude' }
const OPEN = [{ id: 'H', name: '書房電腦', agents: [row('小文'), row('小美')] }]
const OTHER_LEFT = [{ id: 'H', name: '書房電腦', agents: [row('小美')] }]
const OFFLINE = [{ id: 'H', name: '書房電腦', agents: [row('小美')], offline_agents: [row('小文', { status: 'offline', online: false })] }]
const ONLY_ASN = [{ id: 'H', name: '書房電腦', agents: [row('H-ASN', { engine: 'asn' })], offline_agents: [row('小文', { status: 'offline', online: false })] }]
const DEVICE_DOWN = [{ id: 'H', name: '書房電腦', agents: [], offline_agents: [row('小文', { status: 'offline', online: false }), row('小美', { status: 'offline', online: false })] }]
const STOPPED = [{ id: 'H', name: '書房電腦', agents: [row('小文', { engine: 'gemini', status: 'stopped' }), row('小美')] }]

const OPEN_ACP = [{ id: 'H', name: '書房電腦', agents: [row('小文', { engine: 'gemini' }), row('小美')] }]

async function close({ before = OPEN, after, op = 'close', wire = 'list', status = () => ({ status: 'taken' }), listDown = false }) {
  let t = 0, members = before, down = false
  const store = { load: async () => null, save: async () => {} }
  const core = new AsnCore({ transport: { list: async () => { if (down) throw new Error('連線失敗'); return { members } } }, store, selfNode: 'P', windowName: 'P-ASN' })
  await core.refreshRoster()
  if (wire === 'list') new Function('rosterLook', 'core', LIST_WIRE)(rosterLook, core)
  else if (wire === 'chat') new Function('rosterLook', 'snap', CHAT_WIRE)(rosterLook, { get value() { return core.snapshot() } })
  const seen = []
  const api = { partnerOp: async () => ({ id: 'op1' }), partnerOps: async () => { const r = status(t); return { ops: r ? [{ id: 'op1', ...r }] : [] } } }
  const orig = console.info
  console.info = () => {}
  try {
    const v = await runPartnerOp(api, friend, op, {}, {
      now: () => 1_000_000 + t, onUpdate: x => seen.push(x.text),
      sleep: async ms => { t += ms; if (t >= 60_000 && members !== after) { members = after; if (wire === 'chat') await core.refreshRoster(); down = listDown } },
    })
    return { v, t, seen }
  } finally { console.info = orig }
}

test('#8493 關閉等不到回報，那台還在、這位已經不在名單上：說視窗已關閉，不說版本太舊', async () => {
  for (const wire of ['list', 'chat']) for (const after of [OTHER_LEFT, OFFLINE, ONLY_ASN]) {
    const r = await close({ after, wire })
    assert.ok(r.t > OP_GIVE_UP_MS, '沒到上限前照樣等回報')
    assert.equal(r.v.phase, 'done', wire)
    assert.equal(r.v.text, '視窗已關閉，對話記錄還在。')
    assert.equal(runBanner({ view: r.v }).kind, runBanner({ view: { phase: 'done', done: true, text: 'x' } }).kind)
    assert.ok(!r.seen.some(x => x.includes(STALE_TEXT)))
  }
})

test('#8493 內建通道的夥伴關掉後列成已停止，也算關好了', async () => {
  const r = await close({ after: STOPPED })
  assert.equal(r.v.phase, 'done')
  assert.match(r.v.text, /已停止/)
})

test('#8493 整列都從名單消失的也算關好了', async () => {
  const r = await close({ before: OPEN_ACP, after: OTHER_LEFT })
  assert.equal(r.v.text, '視窗已關閉，對話記錄還在。')
})

test('#8493 本機這台的名單從頭就讀不到：記得的夥伴都當離線，不能當成關了', async () => {
  const store = { load: async () => ({ friends: [{ ...friend, known: true }] }), save: async () => {} }
  const core = new AsnCore({ transport: { list: async () => { throw new Error('連線失敗') } }, store, selfNode: 'H', windowName: 'H-ASN' })
  new Function('rosterLook', 'core', LIST_WIRE)(rosterLook, core)
  assert.equal(await closedOnRoster(friend), null)
})

test('#8493 後來查不到進度，名單說已經關了就說關了', async () => {
  const r = await close({ after: OFFLINE, status: t => { if (t > 60_000) throw new Error('連線失敗'); return { status: 'taken' } } })
  assert.equal(r.v.text, '視窗已關閉，對話記錄還在。')
})

test('#8493 不能斷定關了就照舊說沒成功：還在名單上、整台離線、名單讀不到、沒有名單、別種操作', async () => {
  for (const o of [{ after: [...OPEN] }, { after: DEVICE_DOWN }, { after: OFFLINE, listDown: true }, { after: OFFLINE, wire: '' }, { after: OFFLINE, op: 'restart' }]) {
    const r = await close(o)
    assert.equal(r.v.text, `沒有成功：${STALE_TEXT}`, JSON.stringify(o))
  }
})

test('#8493 電腦有回報失敗就照它的原因說，不看名單', async () => {
  const r = await close({ after: OFFLINE, status: t => (t > 90_000 ? { status: 'failed', detail: '守門：這個程序不允許結束' } : { status: 'taken' }) })
  assert.match(r.v.text, /守門/)
})
