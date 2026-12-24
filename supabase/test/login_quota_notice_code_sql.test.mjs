import { closeAtEnd } from './_pglite_close.mjs'
import { assertOnlyCodeAdded, bootAll, codesUsed, readBack, sentAll, skip } from './_notice_code_kit.mjs'
import { assertNotice, en, zh } from './_notice_render.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const F = '20261225170000_login_quota_notice_code.sql'
const PC = 'wrk9b2'

test('#6504 靜態：原本的每一行都還在、順序沒變，只多了代碼與參數；回復檔換回上一版', () => {
  assertOnlyCodeAdded(F, 'public.asn_relay_login_alert', '20261124100000_unnamed_device_label.sql')
  assertOnlyCodeAdded(F, 'public.asn_relay_set_inbox_hold', '20261129300000_inbox_hold_kind.sql')
  assertOnlyCodeAdded(F, 'public.asn_relay_acct_report', '20261209200000_acct_quota_fail.sql')
})

const at = m => new Date(Math.floor(Date.now() / 60_000) * 60_000 + m * 60_000).toISOString()
const alert = (email, timeouts) => db => db.query('select public.asn_relay_login_alert($1, null, $2, $3, $4)', [PC, at(-5), email, timeouts])
const hold = (kind, { held = 3, again = false } = {}) => async db => {
  await db.query('update relay.nodes set inbox_hold_until = $2 where id = $1', [PC, again ? at(30) : null])
  await db.query('select public.asn_relay_set_inbox_hold($1, $2, $3, $4, $5)', [PC, at(60), held, again, kind])
}
const report = state => db => db.query('select public.asn_relay_acct_report($1, $2::jsonb)', [PC, JSON.stringify([{ vendor: 'claude', email: 'me@example.com', current: true, sub_state: state }])])

const SCENES = [
  ['登入失效', alert(null, 0), 'login'], ['登入失效，知道帳號', alert('me@example.com', 0), 'login'], ['登入失效，轉交逾時', alert('me@example.com', 4), 'login'], ['登入失效，不知道帳號但有逾時', alert(null, 1), 'login'],
  ['登入失效開始扣信', hold('auth'), 'login'], ['登入失效扣滿', hold('auth', { again: true }), 'login'],
  ['額度用完開始扣信', hold('quota'), 'quota'], ['舊版沒帶種類，沒扣到信', hold(null, { held: 0 }), 'quota'], ['額度扣滿', hold('quota', { again: true }), 'quota'],
  ['訂閱失效', async db => { await report('active')(db); await report('lapsed')(db) }, 'subscription'],
]

test('#6504 每一種情形：繁中查表後跟內文逐字相同，英文也查得完整，參數不多不少', { skip }, async () => {
  const db = await bootAll(), hit = new Set()
  for (const [label, act, topic] of SCENES) {
    await act(db)
    const rows = await sentAll(db)
    assert.equal(rows.length, 1, `${label}：寄出 ${rows.length} 種`)
    try { assertNotice(rows[0]) } catch (e) { e.message = `${label}：${e.message}`; throw e }
    assert.equal(rows[0].topic, topic, label)
    assert.ok(rows[0].code.startsWith(`notice.${topic}.`), label)
    for (const c of codesUsed(rows[0])) hit.add(c)
  }
  const keys = t => Object.keys(t).filter(k => /^notice\.(login|quota|subscription)\./.test(k)).sort()
  assert.deepEqual([...hit].sort(), keys(zh), '字串表的每一句都有情形用到')
  assert.deepEqual(keys(en), keys(zh))
})

test('#6504 中文內文跟改之前逐字相同', { skip }, async () => {
  const now = await bootAll(), before = await bootAll(readBack(F))
  for (const [label, act] of SCENES) {
    const [a, b] = await Promise.all([now, before].map(async db => { await act(db); return sentAll(db) }))
    assert.equal(a.length, 1, label)
    assert.deepEqual(a.map(r => [r.topic, r.body]), b.map(r => [r.topic, r.body]), label)
    assert.deepEqual([b[0].code, b[0].params], [null, null], label)
  }
})

closeAtEnd()
