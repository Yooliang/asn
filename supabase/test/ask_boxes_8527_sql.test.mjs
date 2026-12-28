import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd, fastPGlite, track } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld, sha } from './_relay_entry.mjs'
import { TEXT as SECRET_TEXT, countdownText } from '../../app/ui/lib/notice/secret-ask.mjs'
import { TEXT as PERM_TEXT, expiredUnhandled, normalizeList as permList, stillPending, watchOutcome } from '../../app/ui/lib/notice/perm-ask.mjs'
import { t } from '../../app/ui/lib/i18n/t.mjs'
import { createAskSheets } from '../../app/ui/lib/notice/ask-sheets.mjs'

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111', T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const SENT = t('ask.sent_before')
closeAtEnd()

const node = (id, key, machine) => `('${id}','${id}','${sha(key)}','bell-${id}','member','${T1}','${U1}','active','${machine}',now())`
const SEED = `insert into auth.users(id,email) values ('${U1}','a@x.y');
  insert into relay.tenants(id,owner_user,owner_name) values ('${T1}','${U1}','阿明');
  insert into relay.nodes(id,name,key_hash,bell_topic,role,tenant_id,owner_user,status,machine,last_seen_at)
  values ${node('pc1', 'kpc', '電腦')},${node('ph1', 'kph', '手機')},${node('ph2', 'kph2', '手機')};`

async function world() {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().map(f => runnable(readMigration(f))), SEED]))
  const w = await relayWorld(db)
  const ask = async (action, as, body) => {
    const r = await w.call(action, { as, user: U1, body })
    if (r.status !== 200) throw new Error(`${action} HTTP ${r.status} ${r.body.error}`)
    return r.body
  }
  let n = 0
  return {
    db, ask,
    term: preview => ask('term_req_create', 'kpc', { kind: 'send', term_id: String(++n), folder_label: 'proj', preview, enter: true, hash: sha(preview) }),
    secret: purpose => ask('secret_request', 'kpc', { pub: String(++n).padEnd(43, 'p'), program: 'sudo', purpose, ttl: 180 }),
  }
}

function phone(w, key = 'kph') {
  globalThis.Vue = { computed: fn => ({ get value() { return fn() } }), ref: value => ({ value }) }
  const timers = new Map()
  const p = { drop: false, sheet: '', at: Date.now(), waits: [] }
  const go = async (action, body = {}) => {
    const b = await w.ask(action, key, body)
    if (p.drop) { p.drop = false; throw new Error(`${action} 連線失敗：error sending request（讀回應：connection reset）`) }
    return b
  }
  p.asks = createAskSheets({
    reactive: o => o, signedIn: () => true, visible: () => true, deviceName: n => n, openPage: async () => '', now: () => p.at,
    sheetOpen: () => p.sheet !== '', openSheet: r => { p.sheet = r; return true },
    afterSheet: (_, run) => { p.sheet = ''; p.waits.push(run) },
    setIntervalFn: fn => { timers.set(timers.size + 1, fn); return timers.size }, clearIntervalFn: id => timers.delete(id),
    askApi: {
      termReqList: () => go('term_req_list'),
      termReqDecide: a => go('term_req_decide', { id: a.id, decision: a.decision, choice_n: a.choiceN, hash: a.hash }),
      secretPending: async () => { const r = await go('secret_pending'); return { requests: r.requests.map(x => ({ ...x, fingerprint: 'ab12-cd34' })) } },
      secretReply: (id, s) => go('secret_reply', s === null ? { id, deny: true } : { id, cipher: 'x'.repeat(120) }),
    },
  })
  p.seconds = n => { for (let i = 0; i < n; i++) { p.at += 1000; for (const fn of [...timers.values()]) fn() } }
  p.closed = async () => { for (const run of p.waits.splice(0)) run(); for (let i = 0; i < 200 && !p.asks.tq.cur && !p.asks.sec.cur; i++) await new Promise(r => setTimeout(r, 5)) }
  return p
}

test('#8527 兩筆一起來：按完第一筆，框一收掉第二筆就接著跳', { skip }, async () => {
  const w = await world()
  await w.term('npm test')
  await w.term('git push')
  const p = phone(w)
  await p.asks.checkTermReqs()
  assert.equal(p.asks.tq.cur.preview, 'npm test')
  await p.asks.decideTermReq('approve')
  assert.equal(p.asks.tq.cur, null)
  await p.closed()
  assert.equal(p.asks.tq.cur?.preview, 'git push')
  await p.asks.decideTermReq('deny')
  await w.secret('安裝套件')
  await p.closed()
  assert.equal(p.asks.sec.cur?.purpose, '安裝套件', '另一種框也一起查')
})

test('#8527 看終端的允許框：按了回應斷掉，再按說剛才那次已經送到，過一下自己收掉；後台只記第一次', { skip }, async () => {
  const w = await world()
  await w.term('npm test')
  const p = phone(w)
  await p.asks.checkTermReqs()
  p.drop = true
  await p.asks.decideTermReq('approve')
  assert.match(p.asks.tq.error, /送出失敗/)
  await p.asks.decideTermReq('deny')
  assert.deepEqual([p.asks.tq.sent, p.asks.tq.error, p.asks.tq.busy], [SENT, '', true])
  assert.deepEqual((await w.db.query('select status from relay.term_requests')).rows, [{ status: 'approved' }])
  p.seconds(4)
  assert.equal(p.asks.tq.cur, null)
})

test('#8527 要密碼的框：按了回應斷掉，再按說剛才那次已經送到；真的是別台先答的照舊說', { skip }, async () => {
  const w = await world()
  await w.secret('安裝套件')
  const p = phone(w)
  await p.asks.checkSecrets()
  p.asks.sec.secret = 'pw'
  p.drop = true
  await p.asks.answerSecret(false)
  p.asks.sec.secret = 'pw'
  await p.asks.answerSecret(false)
  assert.deepEqual([p.asks.sec.sent, p.asks.sec.error, p.asks.sec.secret], [SENT, '', ''])
  assert.deepEqual((await w.db.query('select status, responder_node from relay.secret_requests')).rows, [{ status: 'answered', responder_node: 'ph1' }])
  p.seconds(4)
  await w.secret('重開服務')
  await p.closed()
  const q = phone(w, 'kph2')
  await q.asks.checkSecrets()
  q.asks.sec.secret = 'pw'
  await q.asks.answerSecret(false)
  p.asks.sec.secret = 'pw'
  await p.asks.answerSecret(false)
  assert.deepEqual([p.asks.sec.sent, p.asks.sec.error], ['', '這筆請求已經有人回覆過了'])
})

test('#8527 切走一陣子再回來：倒數改成後台真的剩下的', { skip }, async () => {
  const w = await world()
  await w.secret('安裝套件')
  await w.term('npm test')
  const p = phone(w), q = phone(w)
  await p.asks.checkSecrets()
  await q.asks.checkTermReqs()
  assert.ok(p.asks.sec.left > 170 && q.asks.tq.left > 100)
  await w.db.exec("update relay.secret_requests set expires_at = expires_at - interval '100 seconds'; update relay.term_requests set expires_at = expires_at - interval '100 seconds'")
  await p.asks.checkSecrets()
  await q.asks.checkTermReqs()
  assert.ok(p.asks.sec.left <= 80 && p.asks.sec.left > 60, String(p.asks.sec.left))
  assert.ok(q.asks.tq.left <= 20 && q.asks.tq.left > 0, String(q.asks.tq.left))
  assert.equal(p.asks.secCountdown.value, countdownText(p.asks.sec.left))
  assert.equal(p.asks.sec.cur.purpose, '安裝套件')
  assert.ok(SECRET_TEXT.title)
})

test('#8527 夥伴的權限框：放到過期說過期，還沒到期就不見才說電腦上已經處理', { skip }, async () => {
  const w = await world()
  const make = () => w.ask('perm_req_create', 'kpc', { window_name: '小乙', prompt_text: 'rm -rf build ?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], hash: 'a'.repeat(64) })
  const { id } = await make()
  const [cur] = permList(await w.ask('perm_req_list', 'kph', {}))
  assert.equal(cur.id, id)
  await w.db.exec("update relay.perm_requests set expires_at = now() - interval '1 second'")
  const raw = await w.ask('perm_req_list', 'kph', {})
  assert.deepEqual(watchOutcome(stillPending(raw, id), expiredUnhandled(raw, cur, cur.until - 500)), { ok: false, text: t('ask.perm_expired'), auto: true })
  assert.deepEqual(watchOutcome(stillPending(raw, id), expiredUnhandled(raw, cur, cur.until - 60_000)), { ok: true, text: PERM_TEXT.handled, auto: true })
})
