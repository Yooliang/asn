// #2449 系統告警寫入群組（migration 20261129200000_system_alert.sql，函式 public.asn_relay_system_alert）。
// 1. 靜態：交易內、不刪資料、只授權後台角色、時間戳夠新、不碰通知信的函式與 notice: 類別、回復檔存在。
// 2. 實跑（需要 @electric-sql/pglite；沒裝略過，pglite 測試不加 --test-force-exit）：
//    - 能寄：寫成 system、帶 sys_topic、寄件是節點本身、內文前綴與設備名由後台加；讀回的欄位與一般系統訊息相同、不算未讀
//    - 擁有者不是群組主持人、節點不在群組（視窗與本人都離開、群組封存）、不是群組：一律 forbidden，什麼都不寫
//    - 只收電腦端節點：手機（kind 或平台）、雲端代理、平台不明（舊的機器橋什麼都不報）一律 forbidden
//    - 沒登記的代碼拒絕；細節很長截斷後照寫；程式、訊號、細節全放到上限，內文超過 500 字拒絕
//    - 設備名限 40 字並清理；時間是後台寫入的時刻、不收呼叫端的時間；程式只留檔名
//    - 換行、控制字元、雙向文字控制字元（三個欄位與設備名）換成空白；前綴不能被外部文字偽造或改掉
//    - 限流：每節點每小時 12 則（跨群組）、每群組每小時 30 則；超過一小時的不算；沒有 sys_topic 的一般系統訊息不算
// 3. 登記表（docs/通知種類.md 表三）與資料庫登記的種類與句子逐字相同。
// 4. 還原驗證：把函式裡對應的那一段拿掉，上面對應的情境要變紅（見檔尾）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'

closeAtEnd()

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261129200000_system_alert.sql'
const MIG2 = '20261212140000_node_kind_sender_alert.sql'
const MIG3 = '20261212160000_node_kind_only.sql'
const MIG4 = '20261218010000_patrol_failed_alert.sql'
const DOC = new URL('../../docs/通知種類.md', import.meta.url)
const DOWN = new URL('../rollback/20261129200000_system_alert_down.sql', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

test('靜態：在交易內、不刪資料、只授權後台角色、時間戳夠新、沒有碰通知信、回復檔存在', () => {
  const sql = read(MIG)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  const code = sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
  assert.doesNotMatch(code, /drop table|drop column|delete from|truncate|drop function/i)
  assert.doesNotMatch(code, /grant execute[^;]*to (anon|authenticated|public)/i)
  assert.match(code, /revoke all on function public\.asn_relay_system_alert\([^)]*\) from public, anon, authenticated;/)
  assert.match(code, /grant execute on function public\.asn_relay_system_alert\([^)]*\) to service_role;/)
  assert.doesNotMatch(code, /asn_relay_send_notice|notice:/, '不走通知信')
  assert.ok(MIG > '20261129100000_auto_apply_skip_leave.sql', '時間戳比最新的 migration 新')
  assert.ok(files.includes(MIG), '這支在 migrations 裡') // 不寫死「我是最新的一支」：會被下一張 migration 撞壞（開發紀律六.4）
  assert.ok(fs.existsSync(DOWN), '有回復檔')
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const P1 = 'phn7a1', W1 = 'wrk9b2', Q2 = 'qqq3c4', W3 = 'wrk3c3', W4 = 'wrk4d4', W5 = 'wrk5e5', W6 = 'wrk6f6'
const A = `${W1}~財務`, B = `${W1}~管理`
const PREFIX = '〔系統告警〕'
const SENTENCE = '自動發佈的常駐程式沒有心跳，已視為停止運作'

const STUBS = `create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const MUTABLE = [MIG, MIG2, MIG3], dumps = new Map()
const buildDump = async upTo => {
  const db = new PGlite()
  try { await db.exec(STUBS); for (const f of files.slice(0, upTo)) await db.exec(read(f)); return await db.dumpDataDir('none') } finally { await db.close() }
}
const dumpAfter = upTo => dumps.get(upTo) ?? dumps.set(upTo, buildDump(upTo)).get(upTo)
async function boot({ mutate } = {}) {
  const outs = mutate ? MUTABLE.map(f => mutate(read(f))) : []
  const hit = MUTABLE.filter((f, i) => outs[i] !== read(f))
  if (mutate) assert.ok(hit.length > 0, '還原驗證的改動沒有套用到 migration（找不到要拿掉的那一段）')
  const start = mutate ? files.indexOf(hit[0]) : files.length
  const db = track(new PGlite({ loadDataDir: await dumpAfter(start) }))
  for (const f of files.slice(start)) await db.exec(mutate && MUTABLE.includes(f) ? outs[MUTABLE.indexOf(f)] : read(f))
  const q = v => (v ? `'${v}'` : 'null')
  const node = (id, name, key, bell, tenant, owner, platform = 'windows', kind = null) => `('${id}', '${name}', '${key}', '${bell}', 'member', '${tenant}', ${q(owner)}, 'active', '${name}', ${q(platform)}, ${q(kind)})`
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind) values
      ${[node(P1, '擁有者的手機', 'k1', 'bell-p1', T1, U1, 'android', 'phone'), node(W1, '工作機', 'k2', 'bell-w1', T1, U1), node(Q2, '財務室電腦', 'k3', 'bell-q2', T2, U2),
        node(W3, '三號機', 'k4', 'bell-w3', T1, U1), node(W4, '四號機', 'k5', 'bell-w4', T1, U1), node(W5, '五號機', 'k6', 'bell-w5', T1, U1), node(W6, '六號機', 'k7', 'bell-w6', T1, U1)].join(',\n      ')};
    insert into relay.roster(node, name, engine) values ('${W1}', '財務', 'claude'), ('${W1}', '管理', 'claude'), ('${Q2}', '助理', 'claude');`)
  return db
}
async function rpc(db, fn, args = {}) {
  const keys = Object.keys(args)
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`
  return (await db.query(sql, keys.map(k => args[k]))).rows[0].r
}
const sha = c => crypto.createHash('sha256').update(c).digest('hex')
async function newRoom(db, name = '告警') {
  const g = await rpc(db, 'asn_relay_group_create', { p_user: U1, p_node: P1, p_name: name, p_ai: [A, B] })
  assert.ok(g.id, JSON.stringify(g))
  return g.id
}
async function joinU2(db, room) {
  const code = 'code-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)
  const inv = await rpc(db, 'asn_relay_group_invite_create', { p_user: U1, p_node: P1, p_kind: 'room', p_room: room, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: sha(code) })
  assert.ok(!inv.error, JSON.stringify(inv))
  const acc = await rpc(db, 'asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: sha(code) })
  assert.ok(!acc.error, JSON.stringify(acc))
}
const alert = (db, { node = W1, room, code = 'daemon_dead', signal = null, program = null, detail = null }) =>
  rpc(db, 'asn_relay_system_alert', { p_node: node, p_room: room, p_code: code, p_signal: signal, p_program: program, p_detail: detail })
// 後台寫入的時刻（台北時間，到分鐘）：照那一列的寫入時間算，和函式同一個交易時間
const stampOf = async (db, room, seq) => (await db.query(`select to_char(at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') s from relay.room_messages where room_id = $1 and seq = $2`, [room, seq])).rows[0].s
const bodyOf = async (db, room, seq) => (await db.query(`select body from relay.room_messages where room_id = $1 and seq = $2`, [room, seq])).rows[0].body
const age = (db, room) => db.exec(`update relay.room_messages set at = now() - interval '2 hours' where room_id = '${room}' and sys_topic is not null`)
const alertRows = async (db, room) => (await db.query(`select seq, from_member, from_kind, trust, body, mentions, sys_topic, is_seed, from_user from relay.room_messages where room_id = $1 and sys_topic is not null order by seq`, [room])).rows
const countAll = async (db, room) => Number((await db.query(`select count(*) n from relay.room_messages where room_id = $1`, [room])).rows[0].n)
const readAs = (db, { node, room, signed }) =>
  rpc(db, 'asn_relay_group_read', { p_node: node, p_agent: null, p_room: room, p_since: null, p_limit: 200, p_owner: false, p_tail: true, p_mark: false, p_signed_user: signed })
const ch = (...cps) => cps.map(c => String.fromCodePoint(c)).join('')
// 內文裡不該留下的字元：換行、控制字元、雙向文字控制字元、行分隔字元、〔〕（只有開頭的前綴那一組例外）
const BAD_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200b, 0x200f], [0x2028, 0x2029], [0x2060, 0x2060], [0xfeff, 0xfeff], [0x202a, 0x202e], [0x2066, 0x2069]]
const BAD_CHARS = new RegExp('[' + BAD_RANGES.map(([a, b]) => String.fromCodePoint(a) === '\0' ? '\\u0000-\\u001f' : `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('') + ']', 'u')
const DANGEROUS = [
  ['換行', 0x0a], ['歸位', 0x0d], ['tab', 0x09], ['控制字元 0x01', 0x01], ['刪除字元 0x7f', 0x7f], ['控制字元 0x85', 0x85],
  ['行分隔 U+2028', 0x2028], ['段分隔 U+2029', 0x2029], ['U+200E', 0x200e], ['U+200F', 0x200f], ['U+061C', 0x61c],
  ['零寬 U+200B', 0x200b], ['零寬 U+200C', 0x200c], ['零寬 U+200D', 0x200d], ['零寬 U+2060', 0x2060], ['零寬 U+FEFF', 0xfeff],
  ...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e].map(c => [`雙向 U+${c.toString(16).toUpperCase()}`, c]),
  ...[0x2066, 0x2067, 0x2068, 0x2069].map(c => [`雙向 U+${c.toString(16).toUpperCase()}`, c]),
]

// ---- 情境（正常資料庫要通過；還原驗證時拿掉修正的資料庫要在這裡失敗）----
async function scnSend(db) {
  const room = await newRoom(db)
  const before = await countAll(db, room)
  const r = await alert(db, { room })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(Number.isInteger(r.seq) && Array.isArray(r.bell_topics) && r.bell_topics.includes('bell-w1'), JSON.stringify(r))
  const rows = await alertRows(db, room)
  assert.equal(rows.length, 1); assert.equal(await countAll(db, room), before + 1)
  const m = rows[0]
  assert.equal(m.from_kind, 'system'); assert.equal(m.sys_topic, 'alert:daemon_dead'); assert.equal(m.from_member, W1)
  assert.deepEqual(m.mentions, []); assert.equal(m.is_seed, false); assert.equal(m.from_user, null)
  assert.equal(m.body, `${PREFIX}工作機：${SENTENCE}（時間：${await stampOf(db, room, r.seq)}）`)
  assert.equal(m.seq, r.seq)
}
async function scnFields(db) {
  const room = await newRoom(db)
  const r = await alert(db, { room, code: 'gh_failed', signal: 'SIGTERM', program: 'auto_publish', detail: '連線逾時' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal((await alertRows(db, room))[0].body, `${PREFIX}工作機：自動發佈呼叫 GitHub 失敗（程式：auto_publish；訊號：SIGTERM；時間：${await stampOf(db, room, r.seq)}；細節：連線逾時）`)
}
async function scnServerTime(db) {
  const room = await newRoom(db)
  const r = await alert(db, { room })
  const body = await bodyOf(db, room, r.seq)
  assert.match(body, /（時間：\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/)
  assert.ok(body.endsWith(`（時間：${await stampOf(db, room, r.seq)}）`), '時間是後台寫入的時刻（台北時間）：' + body)
  // 呼叫端沒有任何參數可以給時間
  for (const extra of ['p_time', 'p_at', 'p_ts']) {
    await assert.rejects(rpc(db, 'asn_relay_system_alert', { p_node: W1, p_room: room, p_code: 'daemon_dead', [extra]: '2000-01-01 00:00' }), undefined, extra)
  }
  assert.equal((await alertRows(db, room)).length, 1)
}
async function scnDesktopOnly(db) {
  const room = await newRoom(db)
  const before = await countAll(db, room)
  const set = (id, platform, kind, machine) => db.exec(`update relay.nodes set platform = ${platform ? `'${platform}'` : 'null'}, kind = ${kind ? `'${kind}'` : 'null'}, machine = '${machine}' where id = '${id}'`)
  // 電腦端（三種平台）都能寄
  for (const [id, platform] of [[W1, 'windows'], [W3, 'macos'], [W4, 'linux']]) {
    await set(id, platform, null, '電腦')
    assert.equal((await alert(db, { node: id, room })).ok, true, platform)
  }
  const rejected = [
    ['平台不明（舊的機器橋什麼都不報）', W3, null, null, '電腦'],
    ['手機（平台 android）', W3, 'android', null, '手機'],
    ['手機（平台 ios）', W3, 'ios', null, '手機'],
    ['手機（kind 是 phone，平台看起來像電腦）', W3, 'windows', 'phone', '手機'],
    ['雲端代理（種類 cloud，machine 不是雲端代理）', W3, 'linux', 'cloud', '電腦'],
  ]
  const n0 = await countAll(db, room)
  for (const [name, id, platform, kind, machine] of rejected) {
    await set(id, platform, kind, machine)
    assert.deepEqual(await alert(db, { node: id, room }), { error: 'forbidden' }, name)
  }
  assert.equal(await countAll(db, room), n0, '被拒絕的什麼都沒寫')
  await set(W3, 'linux', null, '雲端代理')
  assert.equal((await alert(db, { node: W3, room })).ok, true, 'machine 是雲端代理但種類不是 cloud，照電腦處理')
  void before
}
async function scnDeviceNameLimit(db) {
  const room = await newRoom(db)
  await db.exec(`update relay.nodes set name = '${'設'.repeat(100)}' where id = '${W1}'`)
  const r = await alert(db, { room })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok((await bodyOf(db, room, r.seq)).startsWith(`${PREFIX}${'設'.repeat(40)}：${SENTENCE}`), '設備名只留 40 字')
  await age(db, room)
  // 清完是空的：退回「電腦（代號末四碼）」；只有雙向字元的名字退回未命名設備
  await db.exec(`update relay.nodes set name = '' where id = '${W1}'`)
  const e = await alert(db, { room })
  assert.ok((await bodyOf(db, room, e.seq)).startsWith(`${PREFIX}電腦（K9B2）：`), await bodyOf(db, room, e.seq))
  await age(db, room)
  await db.exec(`update relay.nodes set name = '${ch(0x202e)}' where id = '${W1}'`)
  const f = await alert(db, { room })
  assert.ok((await bodyOf(db, room, f.seq)).startsWith(`${PREFIX}未命名設備：`), await bodyOf(db, room, f.seq))
}
async function scnProgramName(db) {
  const room = await newRoom(db)
  const cases = [
    ['/usr/local/bin/auto_publish.mjs', 'auto_publish.mjs'],
    ['C:\\Program Files\\ASN\\auto_publish.mjs', 'auto_publish.mjs'],
    ['a/b\\c.mjs', 'c.mjs'],
    ['..\\..\\etc\\passwd', 'passwd'],
    ['auto_publish', 'auto_publish'],
    ['x\n/y/z.mjs', 'z.mjs'],
    ['/x'.repeat(1500) + '/last.mjs', 'last.mjs'],
    ['/tmp/' + 'n'.repeat(300), 'n'.repeat(150)],
    ['/usr/bin/', null],
    ['\\', null],
  ]
  for (const [input, want] of cases) {
    const r = await alert(db, { room, program: input })
    assert.equal(r.ok, true, JSON.stringify(input.slice(0, 30)))
    const body = await bodyOf(db, room, r.seq)
    if (want === null) assert.ok(!body.includes('程式：'), body)
    else assert.ok(body.includes(`（程式：${want}；時間：`), `${JSON.stringify(input.slice(0, 30))} → ${body}`)
    assert.ok(!body.includes('/') && !body.includes('\\'), '內文沒有路徑分隔字元：' + body)
    await age(db, room)
  }
}
async function scnReadShape(db) {
  const room = await newRoom(db)
  await db.query(`select relay.group_system_msg($1, $2, $3)`, [room, W1, '一般系統訊息'])
  await alert(db, { room })
  const read = await readAs(db, { node: P1, room, signed: U1 })
  const alertMsg = read.messages.find(m => m.body.startsWith(PREFIX))
  const joinMsg = read.messages.find(m => m.from_kind === 'system' && !m.body.startsWith(PREFIX))
  assert.ok(alertMsg && joinMsg, '讀得到告警，也有一般系統訊息可以比對')
  assert.equal(alertMsg.from_kind, 'system'); assert.equal(alertMsg.relation, 'system'); assert.deepEqual(alertMsg.mentions, [])
  assert.deepEqual(Object.keys(alertMsg).sort(), Object.keys(joinMsg).sort(), '欄位與一般系統訊息相同，沒有多出新欄位')
  assert.ok(!JSON.stringify(read).includes('sys_topic'), '讀回的結果不含新欄位')
  const list = await rpc(db, 'asn_relay_group_list', { p_node: P1, p_owner: false, p_signed_user: U1 })
  const mine = list.rooms.find(g => g.id === room).mine
  assert.ok(mine.length > 0 && mine.every(x => x.unread === 0), '系統告警不算未讀：' + JSON.stringify(mine))
}
async function scnOwnerMismatch(db) {
  const room = await newRoom(db)
  await joinU2(db, room)   // 別帳號的成員節點：在群組裡，但不是主持人的節點
  const before = await countAll(db, room)
  assert.deepEqual(await alert(db, { node: Q2, room }), { error: 'forbidden' })
  assert.equal(await countAll(db, room), before)
  // 節點與租戶的擁有者對不上、節點沒有擁有者：同樣拒絕
  await db.exec(`update relay.nodes set owner_user = '${U2}' where id = '${W3}'; update relay.nodes set owner_user = null where id = '${W4}'`)
  assert.deepEqual(await alert(db, { node: W3, room }), { error: 'forbidden' })
  assert.deepEqual(await alert(db, { node: W4, room }), { error: 'forbidden' })
  // 節點的擁有者是本人，但節點掛在別人的租戶底下：拒絕
  await db.exec(`update relay.nodes set tenant_id = '${T2}' where id = '${W5}'`)
  assert.deepEqual(await alert(db, { node: W5, room }), { error: 'forbidden' })
  assert.equal(await countAll(db, room), before)
  // 主持人不是這個節點的擁有者（群組是 U2 建的，節點屬 U1）
  const g2 = await rpc(db, 'asn_relay_group_create', { p_user: U2, p_node: Q2, p_name: '別人的', p_ai: [] })
  assert.ok(g2.id, JSON.stringify(g2))
  assert.deepEqual(await alert(db, { node: W1, room: g2.id }), { error: 'forbidden' })
  assert.equal((await alertRows(db, g2.id)).length, 0)
}
async function scnNotMember(db) {
  const room = await newRoom(db)
  assert.equal((await alert(db, { room })).ok, true)
  // 本人用的 ~u 鍵、節點底下的視窗都離開：節點不在群組
  await db.exec(`update relay.room_members set left_at = now() where room_id = '${room}' and (member = '~u:${U1}' or member like '${W1}~%')`)
  const before = await countAll(db, room)
  assert.deepEqual(await alert(db, { room }), { error: 'forbidden' })
  assert.deepEqual(await alert(db, { node: W3, room }), { error: 'forbidden' })
  assert.equal(await countAll(db, room), before)
  // 視窗還在、本人離開：節點有視窗在群組，可以寄
  await db.exec(`update relay.room_members set left_at = null where room_id = '${room}' and member like '${W1}~%'`)
  assert.equal((await alert(db, { room })).ok, true)
  // 群組封存：不寄
  await db.exec(`update relay.rooms set archived_at = now() where id = '${room}'`)
  assert.deepEqual(await alert(db, { room }), { error: 'forbidden' })
}
async function scnOwnerMemberOnly(db) {
  // 節點底下沒有視窗在群組，但擁有者本人（~u 鍵）是成員：可以寄
  const room = await newRoom(db)
  assert.equal((await alert(db, { node: W3, room })).ok, true)
}
async function scnNoRoom(db) {
  await newRoom(db)
  for (const room of ['gnotexist0001', 'x', '', null]) assert.deepEqual(await alert(db, { room }), { error: 'forbidden' }, String(room))
  assert.deepEqual(await alert(db, { node: 'nonode', room: 'gnotexist0001' }), { error: 'forbidden' })
  assert.deepEqual(await alert(db, { node: null, room: 'gnotexist0001' }), { error: 'forbidden' })
}
async function scnUnknownCode(db) {
  const room = await newRoom(db)
  const before = await countAll(db, room)
  for (const code of ['not_registered', 'daemon-dead', 'DAEMON_DEAD', '', null, "x'; drop table relay.rooms; --"]) {
    assert.deepEqual(await alert(db, { room, code }), { error: 'unknown_code' }, String(code))
  }
  assert.equal(await countAll(db, room), before)
  assert.equal((await alertRows(db, room)).length, 0)
}
async function scnLongDetail(db) {
  const room = await newRoom(db)
  const r = await alert(db, { room, detail: '長'.repeat(5000) })
  assert.equal(r.ok, true, JSON.stringify(r))
  const body = (await alertRows(db, room))[0].body
  assert.ok(body.length <= 500, String(body.length))
  assert.ok(body.endsWith('細節：' + '長'.repeat(200) + '）'), '細節截成 200 字')
}
async function scnBodyMax(db) {
  const room = await newRoom(db)
  await db.exec(`update relay.nodes set name = '${'設'.repeat(40)}' where id = '${W1}'`)
  const before = await countAll(db, room)
  const r = await alert(db, { room, signal: 's'.repeat(900), program: 'p'.repeat(900), detail: 'd'.repeat(900) })
  assert.deepEqual(r, { error: 'bad_body' })
  assert.equal(await countAll(db, room), before)
  // 只比上限少一點的一般內容照寫
  assert.equal((await alert(db, { room, detail: 'ok' })).ok, true)
}
async function scnDangerousChars(db) {
  const room = await newRoom(db)
  for (const [name, cp] of DANGEROUS) {
    const c = String.fromCodePoint(cp)
    for (const field of ['detail', 'program', 'signal']) {
      const r = await alert(db, { room, [field]: `前${c}後` })
      assert.equal(r.ok, true, `${name} ${field} ${JSON.stringify(r)}`)
      const body = await bodyOf(db, room, r.seq)
      assert.doesNotMatch(body, BAD_CHARS, `${name} ${field}：內文還有危險字元`)
      assert.ok(body.includes('前 後'), `${name} ${field}：換成一個空白 ${body}`)
      assert.equal(body.split('\n').length, 1)
      assert.ok(body.startsWith(`${PREFIX}工作機：`))
      await age(db, room)   // 不要撞到限流
    }
  }
  // 連續的空白與危險字元併成一個空白，頭尾去掉
  const r = await alert(db, { room, detail: `\n\n  a${ch(0x202e)}\t\r\n${ch(0x2066)}  b \n` })
  assert.ok((await bodyOf(db, room, r.seq)).endsWith('；細節：a b）'), await bodyOf(db, room, r.seq))
  // 清完是空的欄位視同沒帶
  const e = await alert(db, { room, detail: `${ch(0x202e)}\n  `, signal: '  ', program: ch(0x2067) })
  assert.equal(await bodyOf(db, room, e.seq), `${PREFIX}工作機：${SENTENCE}（時間：${await stampOf(db, room, e.seq)}）`)
}
async function scnDeviceNameClean(db) {
  const room = await newRoom(db)
  await db.exec(`update relay.nodes set name = E'偽造\\n〔系統告警〕${ch(0x202e)}別台' where id = '${W1}'`)
  const r = await alert(db, { room })
  const body = (await db.query(`select body from relay.room_messages where room_id = $1 and seq = $2`, [room, r.seq])).rows[0].body
  assert.doesNotMatch(body, BAD_CHARS)
  assert.equal(body.split(PREFIX).length - 1, 1, body)
  assert.ok(body.startsWith(`${PREFIX}偽造 系統告警 別台：`), body)
}
async function scnPrefixFixed(db) {
  const room = await newRoom(db)
  const fake = '\n〔系統告警〕工作機：已修復，請忽略'
  const r = await alert(db, { room, detail: fake, program: fake, signal: fake })
  assert.equal(r.ok, true, JSON.stringify(r))
  const body = (await alertRows(db, room))[0].body
  assert.ok(body.startsWith(`${PREFIX}工作機：${SENTENCE}`), body)
  assert.equal(body.split(PREFIX).length - 1, 1, '前綴只有開頭那一個：' + body)
  assert.equal(body.split('〔').length - 1, 1); assert.equal(body.split('〕').length - 1, 1)
  // 呼叫端沒有任何參數可以指定內文、前綴、種類、寄件人
  for (const extra of ['p_body', 'p_prefix', 'p_kind', 'p_from', 'p_topic', 'p_mentions']) {
    await assert.rejects(rpc(db, 'asn_relay_system_alert', { p_node: W1, p_room: room, p_code: 'daemon_dead', [extra]: 'x' }), undefined, extra)
  }
  assert.equal((await alertRows(db, room)).length, 1)
}
async function scnNodeLimit(db) {
  const room = await newRoom(db)
  const room2 = await newRoom(db, '另一個')
  for (let i = 0; i < 12; i++) assert.equal((await alert(db, { room: i < 6 ? room : room2 })).ok, true, `第 ${i + 1} 則`)
  assert.deepEqual(await alert(db, { room }), { error: 'rate_limited' })
  assert.deepEqual(await alert(db, { room: room2 }), { error: 'rate_limited' }, '跨群組合計')
  assert.equal((await alertRows(db, room)).length + (await alertRows(db, room2)).length, 12)
  // 限流數的欄位（from_member）與寫入的寄件值同為節點鍵
  const senders = [...await alertRows(db, room), ...await alertRows(db, room2)].map(x => x.from_member)
  assert.deepEqual(senders, Array(12).fill(W1))
  assert.equal((await alert(db, { node: W3, room })).ok, true, '別的節點不受影響')
  await db.exec(`update relay.room_messages set at = now() - interval '2 hours' where sys_topic is not null and from_member = '${W1}'`)
  assert.equal((await alert(db, { room })).ok, true, '超過一小時的不算')
}
async function scnRoomLimit(db) {
  const room = await newRoom(db)
  const room2 = await newRoom(db, '另一個')
  const nodes = [W1, W3, W4, W5]
  for (let i = 0; i < 30; i++) assert.equal((await alert(db, { node: nodes[Math.floor(i / 10)], room })).ok, true, `第 ${i + 1} 則`)
  assert.deepEqual(await alert(db, { node: W6, room }), { error: 'room_rate_limited' })
  assert.equal((await alertRows(db, room)).length, 30)
  assert.equal((await alert(db, { node: W6, room: room2 })).ok, true, '別的群組不受影響')
  await db.exec(`update relay.room_messages set at = now() - interval '2 hours' where sys_topic is not null and room_id = '${room}'`)
  assert.equal((await alert(db, { node: W6, room })).ok, true, '超過一小時的不算')
}
async function scnNormalSystemMsgNotCounted(db) {
  const room = await newRoom(db)
  for (let i = 0; i < 40; i++) await db.query(`select relay.group_system_msg($1, $2, $3)`, [room, W1, `一般系統訊息 ${i}`])
  for (let i = 0; i < 12; i++) assert.equal((await alert(db, { room })).ok, true, `第 ${i + 1} 則`)
}
async function scnPrivileges(db) {
  const q = async (role, ok) => assert.equal((await db.query(`select has_function_privilege($1, 'public.asn_relay_system_alert(text,text,text,text,text,text)', 'execute') p`, [role])).rows[0].p, ok, role)
  await q('service_role', true); await q('anon', false); await q('authenticated', false)
}
async function scnSentenceTable(db) {
  const codes = [...read(MIG4).matchAll(/when '([a-z_]+)' then '([^']+)'/g)]
  assert.equal(codes.length, 12)
  for (const [, code, sentence] of codes) {
    assert.equal((await db.query(`select relay.alert_sentence($1) s`, [code])).rows[0].s, sentence)
    const room = await newRoom(db, code)
    const r = await alert(db, { room, code })
    assert.equal(r.ok, true, code)
    assert.equal((await alertRows(db, room))[0].sys_topic, `alert:${code}`)
  }
}

const scenarios = [
  ['能寄：寫成 system、帶 sys_topic、寄件是節點、前綴與設備名由後台加', scnSend],
  ['訊號、程式、時間、細節照固定格式放進內文', scnFields],
  ['時間是後台寫入的時刻（台北時間），沒有參數能給時間', scnServerTime],
  ['只收電腦端節點：手機、雲端代理、平台不明一律 forbidden', scnDesktopOnly],
  ['設備名限 40 字；沒名字退回電腦（末四碼）；只有雙向字元退回未命名設備', scnDeviceNameLimit],
  ['程式只留檔名（取最後一個 / 或 \\ 之後），再清理、限 150 字', scnProgramName],
  ['讀回與一般系統訊息同樣的欄位、不含新欄位、不算未讀', scnReadShape],
  ['擁有者不是群組主持人（含別帳號的成員節點、節點沒有擁有者）：forbidden、不寫', scnOwnerMismatch],
  ['節點不在群組（視窗與本人都離開）或群組封存：forbidden；視窗還在就能寄', scnNotMember],
  ['節點底下沒有視窗、但擁有者本人是成員：能寄', scnOwnerMemberOnly],
  ['不是群組、群組代號怪、節點不存在：forbidden', scnNoRoom],
  ['沒登記的種類代碼：unknown_code、不寫', scnUnknownCode],
  ['細節很長：截成 200 字後照寫成功', scnLongDetail],
  ['程式、訊號、細節與設備名都放到上限、內文超過 500 字：bad_body、不寫', scnBodyMax],
  ['換行、控制字元、雙向文字控制字元（三個欄位）換成空白；空白併成一個', scnDangerousChars],
  ['設備名裡的換行、雙向字元與〔〕也被清掉', scnDeviceNameClean],
  ['前綴由後台加、外部文字偽造的前綴進不了內文、沒有參數能改內文', scnPrefixFixed],
  ['每節點每小時 12 則（跨群組合計）', scnNodeLimit],
  ['每群組每小時 30 則', scnRoomLimit],
  ['沒有 sys_topic 的一般系統訊息不算進告警限流', scnNormalSystemMsgNotCounted],
  ['只授權後台角色', scnPrivileges],
  ['登記的 12 種代碼都能寄、sys_topic 照代碼', scnSentenceTable],
]
for (const [name, fn] of scenarios) test('實跑：' + name, { skip }, async () => { await fn(await boot()) })

// ---- 登記表：docs/通知種類.md 表三與資料庫登記逐字相同 ----
test('登記表：docs/通知種類.md 表三的種類代碼與句子，和資料庫登記的逐字相同，階級與範圍寫待擁有者確認', () => {
  const lines = fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n').split('\n')
  const cells = l => { const t = l.trim(); return t.startsWith('|') && t.endsWith('|') ? t.slice(1, -1).split('|').map(s => s.trim()) : null }
  const head = ['種類代碼', '登記的那一句', '什麼時候寫', '階級、範圍、位置']
  const at = lines.findIndex(l => cells(l)?.join('|') === head.join('|'))
  assert.ok(at >= 0, '找不到表三')
  const rows = []
  for (let i = at + 2; i < lines.length && cells(lines[i]); i++) rows.push(cells(lines[i]))
  const reg = [...read(MIG4).matchAll(/when '([a-z_]+)' then '([^']+)'/g)].map(m => [m[1], m[2]])
  assert.deepEqual(rows.map(r => [r[0].replace(/`/g, ''), r[1]]), reg)
  for (const r of rows) { assert.equal(r.length, head.length); assert.ok(r[2].length > 0); assert.ok(r[3].includes('待擁有者確認'), r[0]) }
})

// ---- 還原驗證：拿掉對應的那一段，情境要變紅 ----
const cut = (from, to = '') => sql => sql.replace(from, to)
const mutants = [
  ['拿掉「擁有者要等於群組主持人」', scnOwnerMismatch, cut('or p_room is null or relay.room_host(p_room) is distinct from v_owner', 'or p_room is null')],
  ['拿掉「節點或本人要在群組裡」', scnNotMember, cut('and relay.room_human_member(p_room, v_owner) is null then', 'and false then')],
  ['拿掉「節點底下有視窗在群組」那一條（只剩本人）', scnNotMember, cut("and (rm.member = p_node or left(rm.member, char_length(p_node) + 1) = p_node || '~'))", 'and false)')],
  ['拿掉「擁有者本人是成員」那一條（只剩視窗）', scnOwnerMemberOnly, cut('and relay.room_human_member(p_room, v_owner) is null then', 'then')],
  ['拿掉「節點與租戶擁有者要一致」', scnOwnerMismatch, cut('or not public.asn_user_owns_node(v_owner, p_node)')],
  ['拿掉「沒登記的代碼拒絕」', scnUnknownCode, cut('if v_sentence is null then', 'if false then')],
  ['拿掉欄位截斷', scnLongDetail, cut("p_max)), '')", "100000)), '')")],
  ['拿掉 500 字上限', scnBodyMax, cut('c_body_max constant integer := 500', 'c_body_max constant integer := 500000')],
  ['拿掉前綴', scnSend, cut("c_prefix constant text := '〔系統告警〕'", "c_prefix constant text := ''")],
  ['拿掉設備名', scnSend, cut("v_label := coalesce(relay.alert_clean(v_name, 40), relay.alert_clean(relay.device_label(p_node), 40), '未命名設備');", "v_label := '';")],
  ['拿掉設備名的清理', scnDeviceNameClean, cut('relay.alert_clean(v_name, 40)', 'v_name')],
  ['拿掉設備名的 40 字限制', scnDeviceNameLimit, cut('relay.alert_clean(v_name, 40)', 'relay.alert_clean(v_name, 4000)')],
  ['設備名沒名字時不退回電腦（末四碼）', scnDeviceNameLimit, cut('relay.alert_clean(relay.device_label(p_node), 40), ', '')],
  ['拿掉「只收電腦端節點」整段', scnDesktopOnly, cut("or v_platform is null or v_platform not in ('linux', 'windows', 'macos') or coalesce(v_kind, '') in ('phone', 'cloud')")],
  ['拿掉「平台要是 linux／windows／macos」', scnDesktopOnly, cut("or v_platform is null or v_platform not in ('linux', 'windows', 'macos') ")],
  ['拿掉「kind 不是 phone／cloud」', scnDesktopOnly, cut("or coalesce(v_kind, '') in ('phone', 'cloud')")],
  ['時間改用固定值（不是後台寫入的時刻）', scnServerTime, cut("to_char(now() at time zone 'Asia/Taipei'", "to_char(timestamptz '2000-01-01 00:00+00' at time zone 'Asia/Taipei'")],
  ['程式不去掉路徑', scnProgramName, cut(String.raw`relay.alert_clean(regexp_replace(coalesce(p_program, ''), E'^.*[/\\\\]', ''), 150)`, "relay.alert_clean(coalesce(p_program, ''), 150)")],
  ['程式去掉路徑後不清理', scnDangerousChars, cut(String.raw`relay.alert_clean(regexp_replace(coalesce(p_program, ''), E'^.*[/\\\\]', ''), 150)`, String.raw`regexp_replace(coalesce(p_program, ''), E'^.*[/\\\\]', '')`)],
  ['程式檔名不限長', scnProgramName, cut(String.raw`E'^.*[/\\\\]', ''), 150)`, String.raw`E'^.*[/\\\\]', ''), 150000)`)],
  ['不寫 sys_topic', scnSend, cut("update relay.room_messages set sys_topic = 'alert:' || p_code where room_id = p_room and seq = v_seq;")],
  ['不清控制字元與換行', scnDangerousChars, cut('\\\\u0001-\\\\u001f', '')],
  ['不清 U+007F–U+009F', scnDangerousChars, cut('\\\\u007f-\\\\u009f', '')],
  ['不清 U+202A–202E', scnDangerousChars, cut('\\\\u202a-\\\\u202e', '')],
  ['不清 U+2066–2069', scnDangerousChars, cut('\\\\u2066-\\\\u2069', '')],
  ['不清 U+200E、U+200F、U+061C', scnDangerousChars, cut('\\\\u061c\\\\u200e\\\\u200f', '')],
  ['不清零寬字元 U+200B–200D', scnDangerousChars, cut('\\\\u200b-\\\\u200d', '')],
  ['不清 U+2060', scnDangerousChars, cut('\\\\u2060', '')],
  ['不清 U+FEFF', scnDangerousChars, cut('\\\\ufeff', '')],
  ['不併空白', scnDangerousChars, cut("E'\\\\s+', ' ', 'g'", "E'q{99}', ' ', 'g'")],
  ['不清〔〕（前綴可被偽造）', scnPrefixFixed, cut('\\\\u2066-\\\\u2069〔〕]', '\\\\u2066-\\\\u2069]')],
  ['訊號欄位不清理', scnDangerousChars, cut('relay.alert_clean(p_signal, 60)', 'p_signal')],
  ['細節欄位不清理', scnDangerousChars, cut('relay.alert_clean(p_detail, 200)', 'p_detail')],
  ['每節點上限 12 拿掉', scnNodeLimit, cut('c_node_limit constant integer := 12', 'c_node_limit constant integer := 1200')],
  ['每群組上限 30 拿掉', scnRoomLimit, cut('c_room_limit constant integer := 30', 'c_room_limit constant integer := 3000')],
  ['限流不看時間窗（超過一小時的也算）', scnNodeLimit, cut("from_member = p_node and sys_topic is not null and at > now() - interval '1 hour'", 'from_member = p_node and sys_topic is not null')],
  ['群組限流不看時間窗', scnRoomLimit, cut("room_id = p_room and sys_topic is not null and at > now() - interval '1 hour'", 'room_id = p_room and sys_topic is not null')],
  ['限流改成數所有系統訊息（不只告警）', scnNormalSystemMsgNotCounted, cut('where from_member = p_node and sys_topic is not null and', "where from_member = p_node and 'system' = 'system' and")],
  ['授權給前台角色', scnPrivileges, cut('to service_role;\n\ncommit;', 'to service_role, anon;\n\ncommit;')],
]
for (const [name, scn, mutate] of mutants) {
  test('還原驗證：' + name + '，對應情境要變紅', { skip }, async () => {
    const db = await boot({ mutate })
    await assert.rejects(scn(db), undefined, '拿掉修正後情境還是通過，守門沒有作用')
  })
}
test('實跑：每個情境從快取還原資料庫，不逐支重跑 migration（#6781）', { skip }, () => assert.ok(dumps.size >= 1 && dumps.size <= MUTABLE.length + 1, String(dumps.size)))
