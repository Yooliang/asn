import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261224495000_person_mail_cloud.sql'
const DOWN = new URL('../rollback/20261224495000_person_mail_cloud_down.sql', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const defOf = sql => sql.match(/create or replace function public\.asn_relay_send_core\([\s\S]*?\n\$function\$;/i)[0]

test('只改「這封寄給 ASN 視窗嗎」那一個條件，其餘逐字相同；回復檔是上一版定義', () => {
  const before = files.filter(f => f < MIG && /function public\.asn_relay_send_core\(/i.test(read(f))).at(-1)
  const [now, prev] = [defOf(read(MIG)), defOf(read(before))]
  assert.equal(now.replace(/ and ap\.window_name = p_to_agent\n\s+and coalesce\(ap\.kind, ''\) not in \('cloud-agent-node', 'cloud-agent-python', 'muse'\)\)/, ' and ap.window_name = p_to_agent)'), prev)
  assert.notEqual(now, prev)
  assert.equal(defOf(norm(fs.readFileSync(DOWN, 'utf8'))), prev)
})

closeAtEnd()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const boot = fs.readFileSync(new URL('./owner_mail_fallback_headless_sql.test.mjs', import.meta.url), 'utf8').match(/const SETUP = `([\s\S]*?)`\n/)[1].replaceAll('\\$', '$')
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'

async function world(upTo = null, pairs = false) {
  const db = track(await PGlite.after([boot, ...files.filter(f => !upTo || f < upTo).map(f => read(f))]))
  const one = async (sql, args) => (await db.query(sql, args)).rows[0]?.r
  await db.exec(`insert into auth.users(id, email) values ('${U1}', 'a@x.y'); insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '擁有者', '{"dm_rooms": ${pairs}}')`)
  const node = (id, kind, platform) => db.query(
    `insert into relay.nodes(id, name, key_hash, bell_topic, kind, role, platform, tenant_id, owner_user, status, machine) values ($1, $1, 'k-' || $1, 'bell-' || $1, $2, 'member', $3, '${T1}', '${U1}', 'active', 'm')`, [id, kind, platform])
  await node('PC', 'host', 'windows')
  await node('CLOUD', 'cloud', null)
  const report = (n, w, kind) => one(`select public.asn_relay_asn_presence_set($1, $2, '0.4.14', 'online', null, null, $3, null) r`, [n, w, kind])
  await report('PC', 'PC-ASN', null)
  const alias = await one(`select public.asn_person_alias($1) r`, [U1])
  const send = (from, agent, to, toAgent, body, person) => one(`select public.asn_relay_send($1, $2, $3, $4, $5, null, null, $6, $7) r`, [from, agent, to, toAgent, body, person ? U1 : null, person])
  const history = async node_ => (await one(`select public.asn_chat_history($1, $2, 'CLOUD', '小雲', 50) r`, [U1, node_])).messages.map(m => `${m.dir}:${m.body}`)
  const mails = async () => (await db.query(`select from_agent, to_node, to_agent, body from relay.messages order by created_at, to_node`)).rows
  return { db, node, report, alias, send, history, mails }
}

for (const kind of ['cloud-agent-node', 'cloud-agent-python', 'muse']) {
  test(`${kind}（兩人聊天室）：本人寄給雲端代理算本人寄的，回信回到本人、換一台也看得到往來`, { skip }, async () => {
    const w = await world(null, true)
    await w.node('PC2', 'host', 'windows')
    await w.report('CLOUD', '小雲', kind)
    await w.send('PC', 'PC-ASN', 'CLOUD', '小雲', '你好', true)
    await w.send('CLOUD', '小雲', w.alias, null, '收到', false)
    const { rows } = await w.db.query('select from_identity, body from relay.room_messages order by seq')
    assert.deepEqual(rows, [{ from_identity: `u:${U1}`, body: '你好' }, { from_identity: 'n:CLOUD/小雲', body: '收到' }])
    assert.deepEqual([await w.mails(), await w.history('PC2'), await w.history('PC')], [[], ['me:你好', 'them:收到'], ['me:你好', 'them:收到']])
  })

  test(`${kind}：本人寄給雲端代理算本人寄的，回信回到本人、換一台也看得到往來`, { skip }, async () => {
    const w = await world()
    await w.node('PC2', 'host', 'windows')
    await w.report('CLOUD', '小雲', kind)
    await w.send('PC', 'PC-ASN', 'CLOUD', '小雲', '你好', true)
    const [mail] = await w.mails()
    assert.equal(mail.from_agent, w.alias)
    await w.send('CLOUD', '小雲', w.alias, null, '收到', false)
    assert.deepEqual(await w.history('PC2'), ['me:你好', 'them:收到'])
  })
}

test('寄給自己另一台 ASN 視窗照舊不算本人寄的', { skip }, async () => {
  const w = await world()
  await w.node('PC2', 'host', 'windows')
  await w.report('PC2', 'PC2-ASN', null)
  await w.send('PC', 'PC-ASN', 'PC2', 'PC2-ASN', '傳個檔', true)
  assert.equal((await w.mails())[0].from_agent, 'PC-ASN')
})

test('沒套這支時雲端代理收到的寄件人是那台電腦，換一台就看不到往來', { skip }, async () => {
  const w = await world(MIG)
  await w.node('PC2', 'host', 'windows')
  await w.report('CLOUD', '小雲', 'cloud-agent-node')
  await w.send('PC', 'PC-ASN', 'CLOUD', '小雲', '你好', true)
  assert.equal((await w.mails())[0].from_agent, 'PC-ASN')
  assert.deepEqual(await w.history('PC2'), [])
})

test('夥伴不知道主人的帳號位址，寄給 XISU、不寫收件視窗，跟寄給主人的位址收在同一個地方；寫了視窗就不算', { skip }, async () => {
  const w = await world()
  for (const to of [w.alias, 'XISU']) assert.equal((await w.send('PC', '小格', to, null, '要不要放行', false)).error, undefined)
  const got = (await w.mails()).map((m) => [m.from_agent, m.to_node, m.to_agent])
  assert.deepEqual(got, [['小格', 'PC', 'PC-ASN'], ['小格', 'PC', 'PC-ASN']])
  assert.equal((await w.send('PC', '小格', 'XISU', '別的視窗', '要不要放行', false)).error, 'unknown_to_node')
})
