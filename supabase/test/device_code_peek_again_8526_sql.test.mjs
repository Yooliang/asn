import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { RELAY_URL } from '../../shared/backend-config.mjs'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { relayWorld } from './_relay_entry.mjs'

registerHooks({ resolve: (spec, ctx, next) => (spec.endsWith('/vendor/relay-url.mjs') ? { url: `data:text/javascript,${encodeURIComponent(`export const RELAY_URL = '${RELAY_URL}'`)}`, shortCircuit: true } : next(spec, ctx)) })
const { createAddDevice } = await import('../../app/ui/lib/account/add-device.mjs')
const { createCloudClaim } = await import('../../app/ui/lib/account/cloud-claim.mjs')

const MIG = '20261227630000_device_code_peek_again.sql'
const DOWN = runnable(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const MINE = { vendor: 'claude', account: 'a@x.y' }
const WHY = { invalid_code: '設備碼不對、已經用過，或已經過期', tenant_inactive: '這個帳號目前停用中' }
const CUT = '連不上 ASN，請檢查網路'
const NO = [404, { error: 'invalid_code' }]

closeAtEnd()

const settle = async done => { for (let i = 0; i < 400 && !done(); i++) await new Promise(r => setTimeout(r, 5)) }

async function boot(extra = '') {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...migrationFiles().map(f => runnable(readMigration(f))), `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    ${extra}`]))
  const w = await relayWorld(db)
  const s = {
    db, w, cut: false,
    rows: async sql => (await db.query(sql)).rows,
    count: async t => (await db.query(`select count(*)::int n from ${t}`)).rows[0].n,
    start: async (body = {}) => (await w.call('device_code_start', { body })).body,
    peek: async (code, user = U1) => { const r = await w.call('device_code_peek', { user, body: { user_code: code } }); return [r.status, r.body] },
    approve: async (code, body = {}) => (await w.call('device_code_approve', { user: U1, body: { user_code: code, name: '阿明的主機', ...body } })).body,
    poll: code => w.call('device_code_poll', { body: { device_code: code } }),
  }
  const go = async (action, body) => {
    const r = await w.call(action, { user: U1, body })
    if (r.status !== 200) throw new Error(WHY[r.body.error] ?? r.body.error)
    if (s.cut && action === 'device_code_approve') { s.cut = false; throw new Error(CUT) }
    return r.body
  }
  s.api = {
    peek: code => go('device_code_peek', { user_code: code }),
    approve: (code, name, node, bind) => go('device_code_approve', { user_code: code, ...(name ? { name } : {}), ...(node ? { node_id: node } : {}), ...(bind ? { bind: true } : {}) }),
    claim: (code, name, b, node) => go('device_code_approve', { user_code: code, name, ...(node ? { node_id: node } : {}), ...(b ? { account: { vendor: b.vendor, email: b.account } } : {}) }),
    list: async () => ({ nodes: [] }),
  }
  s.adder = () => createAddDevice({ api: s.api, reactive: o => o, status: async () => ({ signed_in: true }) })
  s.claimer = onDone => createCloudClaim({ api: s.api, reactive: o => o, onDone })
  return s
}

async function typeInto(f, page, code, bind) {
  f.start(page, { bind }); f.toCode(); f.input(0, code)
  await settle(() => !f.state.checking)
}
async function pairInto(f, code, bind = MINE) {
  f.show(bind); f.next(); f.input(0, code)
  await settle(() => f.state.stage !== 'checking')
}

test('#8526 設備頁輸入設備碼：核准的回應斷掉，再按完成就直接說加好了，只有一台；關掉重打同一組也一樣', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  const f = s.adder()
  await typeInto(f, 'host', c.user_code)
  f.state.name = '客廳主機'
  s.cut = true
  await f.confirm()
  assert.deepEqual([f.state.msg, f.state.page], [CUT, 'code'])
  await f.confirm()
  assert.deepEqual([f.state.msg, f.state.page], ['', 'joined'])
  assert.match(f.state.joinedText, /已讓「客廳主機」加入/)
  const again = s.adder()
  await typeInto(again, 'agent', c.user_code)
  assert.equal(again.state.page, 'joined')
  const [node] = await s.rows('select id, name from relay.nodes')
  assert.ok(again.state.joinedText.includes(`已核准「客廳主機」（${node.id}）`), again.state.joinedText)
  assert.equal(await s.count('relay.nodes'), 1)
  assert.equal(await s.count('relay.device_code_attempts'), 0)
})

test('#8526 配對雲端夥伴：回應斷掉再配對一次，直接說加好了是哪一位、不再請人重新要一組；只加一位，綁的帳號不變', { skip }, async () => {
  const s = await boot()
  const c = await s.start({ kind: 'cloud', name: '雲端阿明' })
  const done = []
  const f = s.claimer(r => done.push(r))
  await pairInto(f, c.user_code)
  s.cut = true
  await f.join()
  assert.deepEqual([f.state.msg, f.state.stage, done.length], [CUT, 'code', 0])
  await f.pair()
  const [node] = await s.rows('select id, name from relay.nodes')
  assert.deepEqual([f.state.stage, f.state.msg], ['joined', ''])
  assert.ok(f.state.joinedText.includes(`「${node.name}」加入（節點代號 ${node.id}）`), f.state.joinedText)
  assert.deepEqual(done, [{ ...node, account: MINE }])
  assert.equal(await s.count('relay.nodes'), 1)
  f.hide()
  assert.equal(f.state.open, false)
})

test('#8526 兩個畫面都停在確認：一邊加好了，另一邊再按完成也說加好的是同一位，不多加', { skip }, async () => {
  const s = await boot()
  const c = await s.start({ kind: 'cloud', name: '雲端阿明' })
  const [a, b] = [s.claimer(), s.claimer()]
  await pairInto(a, c.user_code)
  await pairInto(b, c.user_code)
  await a.join()
  await b.join()
  const [node] = await s.rows('select id from relay.nodes')
  assert.deepEqual([a.state.open, b.state.stage, b.state.joinedText.includes(node.id)], [false, 'joined', true])
  assert.equal(await s.count('relay.nodes'), 1)
})

test('#8526 同一組碼已經加到另一個帳號：說加好的是誰、沒有配對到這裡，不當成配對成功', { skip }, async () => {
  const s = await boot()
  const c = await s.start({ kind: 'cloud', name: '雲端阿明' })
  await s.approve(c.user_code, { name: '小麻糬', account: { vendor: 'claude', email: 'a@x.y' } })
  const plain = await s.start({ kind: 'cloud', name: '雲端阿明' })
  await s.approve(plain.user_code, { name: '小麻糬' })
  for (const [code, bind] of [[c.user_code, { vendor: 'claude', account: 'other@x.y' }], [c.user_code, 'codex'], [plain.user_code, MINE]]) {
    const f = s.claimer(() => assert.fail('不算配對成功'))
    await pairInto(f, code, bind)
    assert.equal(f.state.stage, 'code')
    assert.match(f.state.msg, /「小麻糬」剛才已經用這組設備碼加入了，只是沒有配對到這個帳號/)
  }
  const g = s.adder()
  await typeInto(g, 'agent', plain.user_code, MINE)
  assert.deepEqual([g.state.page, /沒有配對到這個帳號/.test(g.state.msg)], ['code', true])
  const h = s.adder()
  await typeInto(h, 'agent', plain.user_code)
  assert.equal(h.state.page, 'joined')
})

test('#8526 預覽只對核准的本人說加好的是哪一台：別人、過期、那一台已移除的照舊說碼不對、算一次猜錯，什麼都不帶', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  const before = await s.peek(c.user_code)
  assert.deepEqual([before[0], before[1].joined], [200, undefined])
  const { id, name } = await s.approve(c.user_code)
  const key = (await s.poll(c.device_code)).body.key
  const mine = await s.peek(c.user_code)
  assert.deepEqual(mine, [200, { ...before[1], age_s: mine[1].age_s, joined: { id, name } }])
  assert.equal(JSON.stringify(mine).includes(key), false)
  assert.deepEqual(await s.peek(c.user_code, U2), NO)
  await s.db.query(`update relay.nodes set status = 'revoked' where id = $1`, [id])
  assert.deepEqual(await s.peek(c.user_code), NO)
  await s.db.query(`update relay.nodes set status = 'active', owner_user = $2 where id = $1`, [id, U2])
  assert.deepEqual(await s.peek(c.user_code), NO)
  await s.db.query(`update relay.nodes set owner_user = $2 where id = $1`, [id, U1])
  await s.db.query('update relay.device_codes set approved_user = $1', [U2])
  assert.deepEqual(await s.peek(c.user_code), NO)
  await s.db.query('update relay.device_codes set approved_user = $1', [U1])
  await s.db.exec(`update relay.device_codes set expires_at = now() - interval '1 second'`)
  assert.deepEqual(await s.peek(c.user_code), NO)
  assert.deepEqual(await s.rows('select user_id, count(*)::int n from relay.device_code_attempts group by 1 order by 1'), [{ user_id: U1, n: 4 }, { user_id: U2, n: 1 }])
})

test('#8526 核准後帳號停用：預覽說帳號停用，不說加好了', { skip }, async () => {
  const s = await boot()
  const c = await s.start()
  await s.approve(c.user_code)
  await s.db.exec(`update relay.tenants set status = 'suspended' where id = '${T1}'`)
  assert.deepEqual(await s.peek(c.user_code), [403, { error: 'tenant_inactive' }])
})

test('#8526 綁定短碼：本人確認過、回應斷掉再按也直接說好了；之後換了別把金鑰就不算', { skip }, async () => {
  const s = await boot()
  const pub = 'a'.repeat(43)
  const c = await s.start()
  const { id } = await s.approve(c.user_code)
  const key = (await s.poll(c.device_code)).body.key
  await s.db.query('select public.asn_relay_device_key_publish($1, $2, $3)', [id, 'c'.repeat(43), 'desktop'])
  const b = await s.w.call('device_key_bind_start', { as: key, body: { sign_pub: pub } })
  assert.equal(b.status, 200, JSON.stringify(b.body))
  const f = s.adder()
  await typeInto(f, 'host', b.body.user_code)
  assert.equal(f.state.req.replacesKey, true)
  s.cut = true
  await f.confirm()
  await f.confirm()
  assert.deepEqual([f.state.msg, f.state.page], ['', 'joined'])
  assert.ok(f.state.joinedText.includes(`已確認「阿明的主機」（節點代號 ${id}）是你本人的設備`), f.state.joinedText)
  const seen = await s.peek(b.body.user_code)
  assert.deepEqual([seen[1].kind, seen[1].joined], ['bind', { id, name: '阿明的主機' }])
  assert.equal(JSON.stringify(seen).includes(pub), false)
  await s.db.exec(`update relay.device_keys set sign_pub = '${'b'.repeat(43)}'`)
  assert.deepEqual(await s.peek(b.body.user_code), NO)
})

test('#8526 資料庫還沒更新或已還原：新的畫面照樣加得成，重按照舊說碼不對', { skip }, async () => {
  const s = await boot(DOWN)
  const c = await s.start()
  const f = s.adder()
  await typeInto(f, 'host', c.user_code)
  f.state.name = '客廳主機'
  await f.confirm()
  assert.equal(f.state.page, 'joined')
  assert.deepEqual(await s.peek(c.user_code), NO)
})
