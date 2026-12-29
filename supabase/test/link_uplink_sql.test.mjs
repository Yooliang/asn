import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { sha, tokenOf, withEnv } from './_relay_entry.mjs'
import { browser, get, GUEST, guest, id, PC, pc, PHN, phone, post, skip, U1, world } from './_retry_world.mjs'
import { both, linkedWorld } from './_uplink_world.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const MIG = '20261224340000_link_uplink_auth.sql'

const off = (table, where) => w => w.db.exec(`update relay.${table} set status = 'suspended' where ${where}`)
const REFUSED = {
  '沒簽章就做要本人簽章的事': [401, 'read_sync', () => ({ as: phone.as, body: { marks: [] } })],
  '沒簽章讀終端請求': [403, 'term_req_list', () => ({ as: pc.as, body: {} })],
  '別人的簽章決定終端請求': [403, 'term_req_decide', () => ({ as: phone.as, user: guest.user, body: { id: id(5), decision: 'approve', hash: 'a'.repeat(64) } })],
  '節點金鑰不准做的群組動作': [403, 'room_create', () => post(pc, { name: '群' })],
  '不是成員讀群組': [403, 'room_read', w => post({ as: 'key-new' }, { room: w.room })],
  '網頁做 D 級動作': [403, 'roster', () => post(browser, { agents: [] })],
  '網頁換節點金鑰以外的禁止動作': [403, 'secret_pending', () => post(browser)],
  '網頁寫唯讀欄位': [403, 'account_settings', () => post(browser, { ai_wake_limit: 9 })],
  '節點已撤銷': [401, 'whoami', () => get(pc), off('nodes', `id = '${PC}'`)],
  '設備已移除': [401, 'whoami', () => get(pc), w => w.db.exec(`select public.asn_relay_leave(p_node => '${PC}')`)],
  '帳號停用': [401, 'whoami', () => get(pc), off('tenants', `owner_user = '${U1}'`)],
  '換過金鑰，舊的沒有寬限': [401, 'whoami', () => get(pc), w => w.db.exec(`update relay.nodes set key_hash = '${sha('key-pc-2')}', prev_key_hash = null where id = '${PC}'`)],
  '換過金鑰，寬限已過': [401, 'whoami', () => get(pc), w => w.db.exec(`update relay.nodes set prev_key_hash = key_hash, prev_key_until = now() - interval '1 second', key_hash = '${sha('key-pc-2')}' where id = '${PC}'`)],
  '網頁已登出': [401, 'whoami', () => get(browser), w => w.db.exec('update relay.web_sessions set signed_out_at = now()')],
  '這一分鐘寄信太多': [429, 'send', () => post(phone, { to_node: PC, to_agent: 'p01', body: '超過上限的那一封' }),
    w => w.db.exec(`insert into relay.messages(tenant_id, from_node, to_node, body) select tenant_id, id, '${PC}', '洗版' from relay.nodes, generate_series(1, 30) where id = '${PHN}'`)],
  '問別的帳號的設備目前的登入狀態（#6956）': [404, 'acct_list', () => post(phone, { node: GUEST, ask: true })],
  '別的帳號來問這台的登入狀態（#6956）': [404, 'acct_list', () => post(guest, { node: PC, ask: true })],
  '拿別人的簽章問自己帳號的設備（#6956）': [403, 'acct_list', () => ({ as: phone.as, user: guest.user, body: { node: PC, ask: true } })],
  '沒有這個動作': [404, 'no_such_action', () => post(pc)],
}

const REASON = { '設備已移除': 'revoked', '節點已撤銷': 'unknown', '帳號停用': 'unknown', '換過金鑰，舊的沒有寬限': 'unknown', '換過金鑰，寬限已過': 'unknown' }
const CODE = { '帳號停用': 'tenant_inactive' }
for (const [name, [status, action, req, before]] of Object.entries(REFUSED)) {
  test(`#6205 兩個入口都擋：${name}`, { skip }, async t => {
    const [https, link] = await both(t, action, req, before)
    assert.equal(https.status, status, JSON.stringify(https.body))
    const { reason, code, ...said } = https.body
    assert.equal(code, CODE[name])
    assert.equal(reason, REASON[name], '金鑰被拒才說原因；連線被拒的改走 HTTPS 再問一次就拿得到')
    assert.deepEqual(link, { ...https, body: said })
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

test('#6215 補漏認身分跟收信同一套：網頁登入不能配設備金鑰、連線只認自己的登入、已撤銷的設備一律 401', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(browser)
  const other = { user: U1, web: { device: 'browser-device-0002', session: id(901) } }
  await w.ok('web_sessions_list', post(other))
  const same = async (what, send, status) => {
    const [inbox, resume] = [await send('inbox', get), await send('resume', post)]
    assert.deepEqual([resume.status, inbox.status], [status, status], what)
  }
  await same('網頁自己的連線', (a, req) => link.send(conn, a, req(browser)), 200)
  await same('別的瀏覽器的登入', (a, req) => link.send(conn, a, req(other)), 401)
  const headers = { 'x-relay-key': phone.as, 'x-asn-user': `Bearer ${tokenOf(U1, browser.web.session)}` }
  await same('網頁登入配設備金鑰', (a, req) => w.handle(new Request(`http://relay.test/relay?action=${a}`, { method: req({}).method ?? 'POST', headers })), 403)
  await same('設備還在', (a, req) => w.call(a, req(pc)), 200)
  await off('nodes', `id = '${PC}'`)(w)
  await same('設備已撤銷', (a, req) => w.call(a, req(pc)), 401)
})

test('#6205 電腦的連線冒不了別的節點：內文裡寫別人的節點、查詢字串夾帶動作名，都照連線的節點與框上的動作', { skip }, async t => {
  const w = await world()
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push":true}'::jsonb where owner_user = '${U1}'`)
  const link = linkedWorld(t, w)
  withEnv(t, { ASN_LINK_INTERNAL_SECRET: 'i'.repeat(40), ASN_LINK_INTERNAL_URL: 'https://relay.myasn.app/link/internal' })
  const { body: { token } } = await w.call('link_token', { as: pc.as })
  const { asn_tenant, asn_node, asn_key } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'))
  const conn = { tenant: asn_tenant, node: asn_node, key: asn_key }
  const r = await link.send(conn, 'whoami', { method: 'GET', query: { action: 'inbox', node: PHN } })
  assert.equal(r.body.node, PC)
  await link.send(conn, 'send', post(pc, { from_node: PHN, to_node: PHN, body: '我是誰' }))
  assert.equal((await w.db.query("select from_node from relay.messages where body = '我是誰'")).rows[0].from_node, PC)
})

test('#6205 逾時重送不重複：第一次後台寫進去了、回應沒送到；同一個 client_id 從連線再送、改走 HTTPS 再送，都回第一次那封，只有一封、不再敲門鈴', { skip }, async t => {
  const w = await world()
  const link = linkedWorld(t, w)
  const conn = await link.connect(phone)
  const req = post(phone, { to_node: PC, to_agent: 'p01', body: '只寄一封', client_id: id(77) })
  assert.equal((await link.send(conn, 'send', req)).status, 200)
  const rows = async () => (await w.db.query("select id from relay.messages where body = '只寄一封'")).rows.map(r => r.id)
  const [first] = await rows()
  for (const again of [await link.send(conn, 'send', req), await w.call('send', req)]) assert.deepEqual([again.status, again.body.id, again.sent], [200, first, []])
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
