import { closeAtEnd } from './_pglite_close.mjs'
import { OTHER, P, PC, PC2, S, T1, T2, U1, U2, boot, one, read, rows, skip } from './_partner_sync_boot.mjs'
import { tipsText } from '../../app/test/helpers/mail-tips.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261228150000_mail_tips.sql'
const CATALOG = JSON.parse(fs.readFileSync(new URL('../../shared/mail-tips.json', import.meta.url), 'utf8'))
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const A = P(1), B = P(2), C = P(3), X = P(9)
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const HOUR = 3_600_000
const NUDGE = CATALOG.changing.acts.nudge

async function world() {
  const db = await boot(() => true)
  await db.exec(`
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
      ('${A}', '${T1}', '${PC}', '小甲', '${S(1)}', 'claude'), ('${B}', '${T1}', '${PC2}', '小乙', '${S(2)}', 'codex'),
      ('${C}', '${T1}', '${PC2}', '小丙', '${S(3)}', 'pi'), ('${X}', '${T2}', '${OTHER}', '外人', '${S(9)}', 'claude');
    insert into relay.roster(node, name, engine, status, seen_at) values ('${PC}', '小甲', 'claude', 'busy', now()), ('${PC2}', '小乙', 'codex', 'idle', now()), ('${OTHER}', '外人', 'claude', 'idle', now());
    insert into relay.asn_accounts(node, accounts) values ('${PC}', '[{"vendor":"claude","email":"a@x.tw","current":true}]'), ('${PC2}', '[{"vendor":"codex","email":"b@x.tw","current":true}]'), ('${OTHER}', '[{"vendor":"claude","email":"c@x.tw","current":true}]');`)
  await quota(db, 'claude', 'a@x.tw', 0)
  await quota(db, 'codex', 'b@x.tw', 60)
  await quota(db, 'claude', 'c@x.tw', 50, U2)
  return db
}
const quota = (db, vendor, account, left, user = U1) => db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, $2, $3, $4::jsonb)
  on conflict (user_id, vendor, account) do update set windows = excluded.windows`, [user, vendor, account, JSON.stringify([{ name: 'five_hour', left_pct: left, read_at: iso(Date.now()), resets_at: iso(Date.now() + 2 * HOUR) }])])
async function mail(db, { from = PC, fromAgent = '小甲', to = PC2, toAgent = '小乙', body = '早安', extra = {} } = {}) {
  const cols = { tenant_id: from === OTHER ? T2 : T1, from_node: from, from_agent: fromAgent, to_node: to, to_agent: toAgent, body, ...extra }
  const keys = Object.keys(cols)
  return (await rows(db, `insert into relay.messages(${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, keys.map(k => cols[k])))[0].id
}
const tips = async (db, id, node = PC2) => (await one(db, 'public.asn_relay_mail_tips($1, $2::uuid[])', [node, [id]]))[id]
const age = (db, minutes) => db.query(`update relay.mail_tips set at = now() - ($1 || ' minutes')::interval`, [minutes])

test('#1917 提示的字：後台存的就是正本那一份，只准新增', { skip }, async () => {
  const db = await world()
  assert.deepEqual(await one(db, 'public.asn_relay_tip_texts($1)', [[CATALOG.v]]), [CATALOG], '改了正本要另開一支資料庫檔加一版，不准改舊的那支')
  assert.deepEqual(await one(db, 'public.asn_relay_tip_texts($1)', [[999]]), [])
  await assert.rejects(db.exec('update relay.mail_tip_texts set at = now()'), /append-only/)
  await assert.rejects(db.exec('delete from relay.mail_tip_texts'), /append-only/)
})

test('#1917 收下的那一刻就記：寄件和收件兩邊的額度、狀態都有，之後數字變了也不動', { skip }, async () => {
  const db = await world()
  const id = await mail(db)
  const first = await tips(db, id)
  assert.deepEqual([first.v, first.vendor, first.acts], [CATALOG.v, 'auto', []])
  assert.deepEqual(first.status.map(s => [s.who, s.name, s.quota.state, s.state]), [['from', '小甲', 'exhausted', 'busy'], ['self', undefined, 'ok', 'idle']])
  await quota(db, 'claude', 'a@x.tw', 90)
  await quota(db, 'codex', 'b@x.tw', 0)
  await db.exec(`update relay.roster set status = 'busy'`)
  assert.deepEqual(await tips(db, id), first)
  const text = tipsText(first)
  assert.match(text, /寄件的「小甲」：額度用完了，.+ 恢復，正在忙/)
  assert.match(text, /你自己：額度還夠，閒著/)
})

test('#1917 超過 30 分鐘才交出去：多給一份現在的，原本那份還在，後台不存第二份', { skip }, async () => {
  const db = await world()
  const id = await mail(db)
  await age(db, 29)
  assert.equal((await tips(db, id)).now, undefined)
  await age(db, 31)
  await quota(db, 'claude', 'a@x.tw', 90)
  const late = await tips(db, id)
  assert.equal(late.status[0].quota.state, 'exhausted')
  assert.equal(late.now.status[0].quota.state, 'ok')
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips'))[0].c, 1)
})

test('#1917 寄件的是人、不同主人、系統通知：不放寄件那一筆；收件的是人就整份不記', { skip }, async () => {
  const db = await world()
  const who = async over => (await tips(db, await mail(db, over)))?.status.map(s => s.who)
  assert.deepEqual(await who({ extra: { person_user: U1 } }), ['self'])
  assert.deepEqual(await who({ extra: { owner_signed: true } }), ['self'])
  assert.deepEqual(await who({ extra: { kind: 'notice:mail_undone' } }), ['self'])
  assert.deepEqual(await who({ fromAgent: null }), ['self'])
  await db.exec(`update relay.nodes set owner_user = '${U2}' where id = '${PC}'`)
  assert.deepEqual(await who({}), ['self'])
  const toPerson = await mail(db, { toAgent: await one(db, `public.asn_person_alias('${U1}')`) })
  assert.equal(await tips(db, toPerson), undefined)
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips where mail_id = $1', [toPerson]))[0].c, 0)
})

test('#1917 動作：震動要有第二行那句才算；語音、通話各自認', { skip }, async () => {
  const db = await world()
  const acts = async (body, extra) => (await tips(db, await mail(db, { body, extra }))).acts
  assert.deepEqual(await acts(`（小甲 傳送了一個震動）\n${NUDGE}`), ['nudge'])
  assert.deepEqual(await acts('（小甲 傳送了一個震動）'), [])
  assert.deepEqual(await acts(`（小甲 傳送了一個震動）\n別的話`), [])
  assert.deepEqual(await acts(`（${CATALOG.changing.acts.call}）\n你好嗎`, { voice: true }), ['voice', 'call'])
  assert.deepEqual(await acts('你好', { voice: true }), ['voice'])
})

test('#1917 語音是寄出後才標上去的：標了就補進動作，數字不動', { skip }, async () => {
  const db = await world()
  const id = await mail(db), before = await tips(db, id)
  await db.query('update relay.messages set voice = true where id = $1', [id])
  assert.deepEqual(await tips(db, id), { ...before, acts: ['voice'] })
})

test('#1917 廠牌代號：Claude、pi、會自動寄回的、雲端、Muse', { skip }, async () => {
  const db = await world()
  const vendor = async id => (await one(db, 'relay.mail_tip_person($1)', [id])).vendor
  assert.deepEqual([await vendor(A), await vendor(B), await vendor(C)], ['claude', 'auto', 'pi'])
  await db.exec(`update relay.nodes set kind = 'cloud' where id = '${PC2}'; update relay.partners set engine = 'muse' where partner_id = '${C}'`)
  assert.deepEqual([await vendor(B), await vendor(C)], ['cloud', 'muse'])
})

test('#1917 狀態：名單上沒有或很久沒回報是不在線，看不懂的字不帶', { skip }, async () => {
  const db = await world()
  const state = async () => (await one(db, 'relay.mail_tip_person($1)', [B])).side.state
  for (const [status, want] of [['idle', 'idle'], ['background', 'busy'], ['away', 'waiting'], ['unknown', undefined], ['login-required', undefined]]) {
    await db.query(`update relay.roster set status = $1 where name = '小乙'`, [status])
    assert.equal(await state(), want, status)
  }
  await db.exec(`update relay.roster set seen_at = now() - interval '1 day' where name = '小乙'`)
  assert.equal(await state(), 'offline')
})

test('#1917 組提示壞掉：信照寄，只是沒有提示；別台問不到這封', { skip }, async () => {
  const db = await world()
  const mine = await mail(db)
  assert.equal(await tips(db, mine, PC), undefined)
  await db.exec(`create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}') returns jsonb language plpgsql as $$ begin raise exception 'boom'; end $$`)
  const id = await mail(db)
  assert.equal((await rows(db, 'select count(*)::int c from relay.messages where id = $1', [id]))[0].c, 1)
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips where mail_id = $1', [id]))[0].c, 0)
  assert.equal((await one(db, 'public.asn_relay_mail_tips($1, $2::uuid[])', [PC2, [id]]))[id], undefined, '補記失敗也不能讓整批都拿不到')
})

async function room(db) {
  await db.exec(`insert into relay.rooms(id, name, tenant_id, created_by, last_seq) values ('r1', '群', '${T1}', '${PC}', 0);
    insert into relay.room_members(room_id, member, visible_from_seq) values ('r1', '${PC}~小甲', 0), ('r1', '${PC2}~小乙', 0), ('r1', '${PC2}~小丙', 0)`)
}
const say = (db, { from = `${PC}~小甲`, mentions = [], sup = [], kind = 'ai' } = {}) => one(db, `relay.room_append('r1', $1, 'owner', '大家好', $2::text[], $3, false, null, now(), $4::text[])`, [from, mentions, kind, sup])
const roomTips = (db, window, seqs, node = PC2) => one(db, `public.asn_relay_room_tips($1, $2, 'r1', $3::bigint[])`, [node, [node, window].join('~'), seqs])

test('#1917 群組：只替點到又真的叫醒的記，各人看到的是自己那份', { skip }, async () => {
  const db = await world()
  await room(db)
  const seq = Number(await say(db, { mentions: [`${PC2}~小乙`, `${PC2}~小丙`], sup: [`${PC2}~小丙`] }))
  assert.deepEqual((await rows(db, 'select partner_id from relay.mail_tips')).map(r => r.partner_id), [B])
  const got = (await roomTips(db, '小乙', [seq]))[seq]
  assert.deepEqual([got.vendor, got.acts, got.status.map(s => [s.who, s.name, s.quota.state])], ['auto', ['group'], [['from', '小甲', 'exhausted'], ['self', undefined, 'ok']]])
  assert.deepEqual(await roomTips(db, '不在群裡', [seq]), {})
  assert.deepEqual(await one(db, `public.asn_relay_room_tips($1, $2, 'r1', $3::bigint[])`, [PC, `${PC2}~小乙`, [seq]]), {}, '只問得到自己那台的')
  const open = Number(await say(db, { kind: 'human' }))
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips where room_seq = $1', [open]))[0].c, 0)
  const first = (await roomTips(db, '小丙', [open]))[open]
  assert.equal(first.vendor, 'pi')
  assert.deepEqual((await roomTips(db, '小丙', [open]))[open], first)
})

test('#1917 信和群組訊息清掉，提示跟著清掉；退回檔拿得乾淨，再套一次也行', { skip }, async () => {
  const db = await world()
  await room(db)
  await mail(db)
  await say(db, { mentions: [`${PC2}~小乙`] })
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips'))[0].c, 2)
  await db.exec('delete from relay.messages; delete from relay.room_messages')
  assert.equal((await rows(db, 'select count(*)::int c from relay.mail_tips'))[0].c, 0)
  await db.exec(read(F))
  await db.exec(down)
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname like '%mail_tip%' or proname like '%keep_tips' or proname in ('room_tip_keep', 'room_tip_sender', 'asn_relay_room_tips', 'asn_relay_tip_texts')`))[0].c, 0)
  await mail(db)
  await db.exec(read(F))
  assert.equal(typeof (await tips(db, await mail(db))).v, 'number')
})

const rollback = file => fs.readFileSync(new URL(`../rollback/${file}`, import.meta.url), 'utf8')

test('#1917 第 2 版的字：新信用新的，舊信查得回第 1 版；退回後新信用第 1 版，記過第 2 版的也讀得到', { skip }, async () => {
  const db = await world()
  const old = (await one(db, 'public.asn_relay_tip_texts($1)', [[1]]))[0]
  assert.deepEqual([old.v, JSON.stringify(old).includes('asn_status')], [1, false])
  await db.exec(rollback('20270101010000_mail_tips_inbox_down.sql'))
  await db.exec(rollback('20261230180000_mail_tips_decide_down.sql'))
  const id = await mail(db)
  assert.equal((await tips(db, id)).v, 2)
  await db.exec(rollback('20261229143000_mail_tips_status_line_down.sql'))
  assert.deepEqual([(await tips(db, id)).v, (await tips(db, await mail(db))).v], [1, 1])
  await assert.rejects(db.exec('delete from relay.mail_tip_texts'), /append-only/)
  await db.exec(read('20261229143000_mail_tips_status_line.sql'))
  assert.equal((await tips(db, await mail(db))).v, 2)
})

test('#9005 第 3 版的字：新信用第 3 版；退回後連舊信都用第 2 版，再套一次又回到第 3 版', { skip }, async () => {
  const db = await world()
  await db.exec(rollback('20270101010000_mail_tips_inbox_down.sql'))
  const id = await mail(db)
  assert.equal((await tips(db, id)).v, 3)
  await db.exec(rollback('20261230180000_mail_tips_decide_down.sql'))
  assert.deepEqual([(await tips(db, id)).v, (await tips(db, await mail(db))).v], [2, 2])
  await db.exec(read('20261230180000_mail_tips_decide.sql'))
  assert.equal((await tips(db, await mail(db))).v, 3)
})

test('#9499 第 4 版的字跟正本一樣，新信用第 4 版，第 3 版還查得回；退回後連舊信都用第 3 版，再套一次又回到第 4 版', { skip }, async () => {
  const db = await world()
  const [third, kept] = await one(db, 'public.asn_relay_tip_texts($1)', [[3, 4]])
  assert.deepEqual(kept, CATALOG)
  assert.deepEqual([third.v, third.fixed.vendors.inbox], [3, undefined])
  const id = await mail(db)
  assert.equal((await tips(db, id)).v, 4)
  await db.exec(rollback('20270101010000_mail_tips_inbox_down.sql'))
  assert.deepEqual([(await tips(db, id)).v, (await tips(db, await mail(db))).v], [3, 3])
  await db.exec(read('20270101010000_mail_tips_inbox.sql'))
  assert.equal((await tips(db, await mail(db))).v, 4)
})
