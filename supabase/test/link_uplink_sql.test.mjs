import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, sha, snapshot } from './_relay_entry.mjs'
import { EVIDENCE } from './_retry_cases.mjs'
import { browser, get, guest, id, PC, pc, PHN, phone, post, skip, U1, world } from './_retry_world.mjs'
import { linkedWorld } from './_uplink_world.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const MIG = '20261224320000_link_uplink_auth.sql'

const plain = (w, v) => JSON.parse(JSON.stringify(v ?? null).replaceAll(w.room, 'ROOM').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')
  .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(\+00(:00)?|Z)?/g, 'TIME').replace(/p_[0-9a-f]{20}/g, 'PID').replace(/"(node|id)":"n[0-9a-f]{8}"/g, '"$1":"WEBNODE"').replace(/"short":"[0-9a-f]{8}"/g, '"short":"S"').replace(/"seconds_left":\d+/g, '"seconds_left":0'))
const seen = (w, r) => ({ status: r.status, body: plain(w, r.body), sent: r.sent.map(x => new URL(x.to).pathname) })

async function both(t, action, reqOf, before) {
  const out = []
  for (const linked of [false, true]) {
    const w = await world()
    const link = linkedWorld(t, w)
    const req0 = reqOf(w)
    const conn = await link.connect(req0.web || req0.as ? req0 : phone)
    await before?.(w, conn)
    const req = reqOf(w)
    const start = await snapshot(w.db)
    const r = linked ? await link.send(conn, action, req) : await w.call(action, req)
    out.push({ ...seen(w, r), tables: changedTables(start, await snapshot(w.db)) })
  }
  return out
}

for (const [action, e] of Object.entries(EVIDENCE)) {
  test(`#6205 兩個入口同一條路：${action} 的狀態、內文、門鈴與寫到的表都相同`, { skip }, async t => {
    const [https, link] = await both(t, action, e.req, e.before)
    assert.equal(https.status, 200, JSON.stringify(https.body))
    assert.deepEqual(link, https)
  })
}

const off = (table, where) => w => w.db.exec(`update relay.${table} set status = 'suspended' where ${where}`)
const REFUSED = {
  '沒簽章就做要本人簽章的事': [401, 'read_sync', () => ({ as: phone.as, body: { marks: [] } })],
  '沒簽章讀終端請求': [403, 'term_req_list', () => ({ as: pc.as, body: {} })],
  '別人的簽章決定終端請求': [404, 'term_req_decide', () => ({ as: phone.as, user: guest.user, body: { id: id(5), decision: 'approve', hash: 'a'.repeat(64) } })],
  '節點金鑰不准做的群組動作': [403, 'room_create', () => post(pc, { name: '群' })],
  '不是成員讀群組': [403, 'room_read', w => post({ as: 'key-new' }, { room: w.room })],
  '網頁做 D 級動作': [403, 'roster', () => post(browser, { agents: [] })],
  '網頁換節點金鑰以外的禁止動作': [403, 'secret_pending', () => post(browser)],
  '網頁寫唯讀欄位': [403, 'account_settings', () => post(browser, { ai_wake_limit: 9 })],
  '節點已撤銷': [401, 'whoami', () => get(pc), off('nodes', `id = '${PC}'`)],
  '帳號停用': [401, 'whoami', () => get(pc), off('tenants', `owner_user = '${U1}'`)],
  '換過金鑰，舊的沒有寬限': [401, 'whoami', () => get(pc), w => w.db.exec(`update relay.nodes set key_hash = '${sha('key-pc-2')}', prev_key_hash = null where id = '${PC}'`)],
  '換過金鑰，寬限已過': [401, 'whoami', () => get(pc), w => w.db.exec(`update relay.nodes set prev_key_hash = key_hash, prev_key_until = now() - interval '1 second', key_hash = '${sha('key-pc-2')}' where id = '${PC}'`)],
  '網頁已登出': [401, 'whoami', () => get(browser), w => w.db.exec('update relay.web_sessions set signed_out_at = now()')],
  '沒有這個動作': [404, 'no_such_action', () => post(pc)],
}

for (const [name, [status, action, req, before]] of Object.entries(REFUSED)) {
  test(`#6205 兩個入口都擋：${name}`, { skip }, async t => {
    const [https, link] = await both(t, action, req, before)
    assert.equal(https.status, status, JSON.stringify(https.body))
    assert.deepEqual(link, https)
    assert.deepEqual(link.tables, [])
  })
}

test('#6205 換金鑰的十分鐘寬限內，兩個入口都還認舊的；新的用過一次舊的就失效', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(pc)
  await w.db.exec(`update relay.nodes set prev_key_hash = key_hash, prev_key_until = now() + interval '9 minutes', key_hash = '${sha('key-pc-2')}' where id = '${PC}'`)
  assert.deepEqual([(await w.call('whoami', get(pc))).status, (await link.send(conn, 'whoami', get(pc))).status], [200, 200])
  assert.equal((await w.call('whoami', get({ as: 'key-pc-2' }))).status, 200)
  assert.deepEqual([(await w.call('whoami', get(pc))).status, (await link.send(conn, 'whoami', get(pc))).status], [401, 401])
})

test('#6205 節點已撤銷：連只看登入憑證的帳號動作，走連線也做不了', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(phone)
  assert.equal((await link.send(conn, 'account_settings', post(phone))).status, 200)
  await off('nodes', `id = '${PHN}'`)(w)
  assert.equal((await link.send(conn, 'account_settings', post(phone))).status, 401)
})

test('#6205 網頁連線：沒帶登入憑證、帶別的瀏覽器的登入、帶別人的登入，都做不了事', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(browser)
  const other = { user: U1, web: { device: 'browser-device-0002', session: id(901) } }
  const stranger = { user: guest.user, web: { device: 'browser-device-0003', session: id(902) } }
  await w.ok('web_sessions_list', post(other))
  await w.ok('web_sessions_list', post(stranger))
  const body = { to_node: PC, to_agent: 'p01', body: '冒名' }
  for (const who of [{}, { user: U1 }, { ...browser, web: { ...browser.web, device: other.web.device } }, other, stranger]) {
    const r = await link.send(conn, 'send', { ...who, body })
    assert.equal(r.status, 401, JSON.stringify(who))
  }
  assert.equal(Number((await w.db.query("select count(*) n from relay.messages where body = '冒名'")).rows[0].n), 0)
  const ok = await link.send(conn, 'send', post(browser, { ...body, body: '本人' }))
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal((await w.db.query("select from_node from relay.messages where body = '本人'")).rows[0].from_node, conn.node)
})

test('#6205 電腦的連線冒不了別的節點：內文裡寫別人的節點、查詢字串夾帶動作名，都照連線的節點與框上的動作', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const { body: { token } } = await w.call('link_token', { as: pc.as })
  const { asn_tenant } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))
  const conn = await link.open(token, asn_tenant)
  const r = await link.send(conn, 'whoami', { method: 'GET', query: { action: 'inbox', node: PHN } })
  assert.equal(r.body.node, PC)
  await link.send(conn, 'send', post(pc, { from_node: PHN, to_node: PHN, body: '我是誰' }))
  assert.equal((await w.db.query("select from_node from relay.messages where body = '我是誰'")).rows[0].from_node, PC)
})

test('#6205 逾時重送不重複：後台寫進去了、回應沒回來，物件回逾時；同一個 client_id 再送，回第一次那封、只有一封', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(phone)
  const req = post(phone, { to_node: PC, to_agent: 'p01', body: '只寄一封', client_id: id(77) })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const lost = await link.send(conn, 'send', req, async (inner, init) => {
    assert.equal((await w.handle(inner)).status, 200)
    return await new Promise((_, no) => {
      init.signal.addEventListener('abort', () => no(init.signal.reason))
      t.mock.timers.tick(60_000)
    })
  })
  t.mock.timers.reset()
  assert.deepEqual([lost.status, lost.body], [504, { error: 'timeout' }])
  const rows = async () => (await w.db.query("select id from relay.messages where body = '只寄一封'")).rows.map(r => r.id)
  const [first] = await rows()
  assert.ok(first)
  const again = await link.send(conn, 'send', req)
  assert.deepEqual([again.status, again.body.id, again.sent], [200, first, []])
  const https = await w.call('send', req)
  assert.equal(https.body.id, first, '改走 HTTPS 也是同一封')
  assert.deepEqual(await rows(), [first])
})

test('#6205 認連線身分的資料庫函式：只給後台、網頁節點與帳號對不上的一律不認、查的是同一支金鑰驗證；回復檔拿得掉', { skip }, async () => {
  const w = await world()
  const tag = key => sha('asn-link-key:' + sha(key)).slice(0, 32)
  const tenant = (await w.db.query('select tenant_id from relay.nodes where id = $1', [PC])).rows[0].tenant_id
  const ask = async (node, t, k) => (await w.db.query('select * from public.asn_relay_auth_link($1, $2, $3)', [node, t, k])).rows
  assert.deepEqual((await ask(PC, tenant, tag('key-pc'))).map(r => r.id), [PC])
  assert.deepEqual(await ask(PC, tenant, tag('key-phone')), [])
  assert.deepEqual(await ask(PHN, tenant, tag('key-pc')), [])
  assert.deepEqual(await ask(PC, 'aaaaaaaa-0000-4000-8000-000000000002', tag('key-pc')), [])
  await w.ok('web_sessions_list', post(browser))
  const page = (await w.db.query("select id, key_hash from relay.nodes where kind = 'web'")).rows[0]
  assert.deepEqual(await ask(page.id, tenant, sha('asn-link-key:' + page.key_hash).slice(0, 32)), [])
  const sql = readMigration(MIG)
  assert.match(sql, /from public\.asn_relay_auth\(v_hash\)/)
  for (const role of ['anon', 'authenticated']) {
    await w.db.exec(`set role ${role}`)
    await assert.rejects(ask(PC, tenant, tag('key-pc')), /permission denied/)
    await w.db.exec('reset role')
  }
  await w.db.exec(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
  await assert.rejects(ask(PC, tenant, tag('key-pc')), /does not exist/)
})
