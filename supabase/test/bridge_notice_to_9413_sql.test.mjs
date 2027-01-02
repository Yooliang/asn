import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { compatWorlds, fnOf, lastBody } from './_dm_world.mjs'
import { one, all, W1, W2, PC, PHN, QW, T1, U1, U2 } from './_dm_fixture.mjs'

closeAtEnd()
const FILE = '20270101021500_bridge_notice_to.sql', FN = 'public.asn_relay_send_bridge_notice'
const PAL = 'pal'
const { open, skip, world: plain } = await compatWorlds()
const world = async opts => {
  const w = await plain(opts)
  await w.db.exec(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, platform, created_at, last_seen_at) values ('${PAL}', '乙帶來的電腦', 'k77', 'bell-pal', 'member', '${T1}', '${U2}', 'active', 'linux', now(), now())`)
  return w
}
const say = (w, x, node = W1) => w.e.call(node, null, 'bridge_notice', { body: '群組的回覆沒能貼進去', ...x })
const last = w => one(w.db, `select jsonb_build_object('from', from_node || '/' || from_agent, 'to', to_node || '/' || coalesce(to_agent, ''), 'body', body, 'kind', kind, 'reply_to', reply_to, 'asks', expects_reply) from relay.messages order by created_at desc limit 1`)
const count = w => one(w.db, 'select count(*)::int from relay.messages')
const old = async (w, { from = W2, agent = 'p02', to = W1, ago = '0 hours', kind = null }) =>
  one(w.db, `insert into relay.messages(from_node, from_agent, to_node, to_agent, body, kind, created_at, tenant_id) values ($1, $2, $3, 'p01', '原信', $4, now() - $5::interval, '${T1}') returning id`, [from, agent, to, kind, ago])

const HELD = {
  沒有原信編號: async w => {
    const r = await say(w, { to_node: W2, to_agent: 'p02' })
    assert.deepEqual([r.status, r.body.notify], [200, 'sent'], JSON.stringify(r))
    assert.deepEqual(await last(w), { from: `${W1}/ASN 通知`, to: `${W2}/p02`, body: '家用機：群組的回覆沒能貼進去', kind: 'notice:bridge', reply_to: null, asks: false })
  },
  原信太舊: async w => {
    const id = await old(w, { ago: '30 hours' })
    assert.equal((await say(w, { reply_to: id })).status, 422)
    const r = await say(w, { reply_to: id, to_node: W2, to_agent: '亂寫的' })
    assert.equal(r.body.notify, 'sent', JSON.stringify(r))
    const m = await last(w)
    assert.deepEqual([m.to, m.reply_to], [`${W2}/p02`, id], '收件人照原信，不照帶來的')
  },
  原信是通知: async w => {
    const id = await old(w, { ago: '30 hours', kind: 'notice:bridge' })
    const before = await count(w)
    const r = await say(w, { reply_to: id, to_node: W2, to_agent: 'p02' })
    assert.deepEqual([r.status, r.body.error, await count(w)], [422, 'is_notice', before])
    for (const [to_node, to_agent] of [[W2, 'ASN 通知'], [W2, `${W2}-收發室`], [PAL, `${PAL}-收發室`]])
      assert.equal((await say(w, { to_node, to_agent })).body.error, 'is_notice', '收發室不回收發室，免得兩台一直互相回')
  },
  別的帳號: async w => {
    const id = await old(w, { from: PAL, agent: 'q09' })
    assert.deepEqual([(await say(w, { reply_to: id })).status, await count(w)], [409, 1], '沒帶收件人的舊橋照舊自己寄')
    const r = await say(w, { reply_to: id, to_node: PAL, to_agent: 'q09' })
    assert.equal(r.body.notify, 'sent', JSON.stringify(r))
    assert.deepEqual(await last(w), { from: `${W1}/${W1}-收發室`, to: `${PAL}/q09`, body: '家用機：群組的回覆沒能貼進去', kind: null, reply_to: id, asks: false }, '不用系統的名字寄給別人')
  },
  同一位受邀者的兩台: async w => {
    await w.db.exec(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, platform, created_at, last_seen_at) values ('pal2', '乙的另一台', 'k78', 'bell-pal2', 'member', '${T1}', '${U2}', 'active', 'linux', now(), now())`)
    assert.equal((await one(w.db, `select ${FN}('${PAL}', null, '內文', 'pal2', 'x1')`)).notify, 'sent')
    assert.equal((await last(w)).from, `${PAL}/${PAL}-收發室`, '空間不是他的，不用系統的名字')
  },
  別台的信: async w => {
    const id = await old(w, { from: PHN, agent: '手機畫面', to: W2 })
    const r = await say(w, { reply_to: id, to_node: W2, to_agent: 'p02' })
    assert.equal(r.body.notify, 'sent', JSON.stringify(r))
    assert.equal((await last(w)).to, `${W2}/p02`, '不是寄給這台的信，不能拿它的寄件人來寄')
  },
  不收的: async w => {
    for (const body of ['', '  ', '\u0007', 'x'.repeat(19937)]) assert.equal((await say(w, { body, to_node: W2 })).status, 400, body.slice(0, 5))
    assert.deepEqual(await one(w.db, `select ${FN}('${W1}', null, '內文')`), { error: 'bad_request' })
    await w.db.exec(`update relay.nodes set status = 'left' where id = '${W1}'`)
    assert.deepEqual(await one(w.db, `select ${FN}('${W1}', null, '內文', '${W2}', 'p02')`), { error: 'forbidden' }, '移除掉的設備不能寄')
    assert.equal(await count(w), 0)
  },
  要不要推: async w => {
    await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"notice_adjust": {"bridge": 40}}'::jsonb`)
    const lost = crypto.randomUUID()
    for (const [node, pushed] of [[W2, true], [PAL, false]]) {
      assert.equal((await say(w, { reply_to: lost, to_node: node, to_agent: 'x1' })).body.notify, 'sent')
      const m = (await all(w.db, 'select push_due is not null as pushed, reply_to, reply_ref from relay.messages where to_node = $1', [node]))[0]
      assert.deepEqual(m, { pushed, reply_to: null, reply_ref: lost }, `${node}：寄給別人的不算系統通知，不推；找不到的原信記在 reply_ref`)
    }
  },
  次數上限: async w => {
    for (const [from, agent] of [[W2, 'p02'], [PAL, 'q09']]) {
      const id = await old(w, { from, agent }), got = []
      for (let i = 0; i < 4; i++) got.push((await say(w, { reply_to: id, to_node: from, to_agent: agent })).body.notify)
      assert.deepEqual(got, ['sent', 'sent', 'sent', 'per_mail_limit'], from)
    }
    const lost = crypto.randomUUID(), got = []
    for (let i = 0; i < 4; i++) got.push((await say(w, { reply_to: lost, to_node: W2, to_agent: 'p02' })).body.notify)
    assert.deepEqual(got, ['sent', 'sent', 'sent', 'per_mail_limit'], '找不到原信也一樣算')
    await w.db.exec(`insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id, created_at) select '${W1}', '${W1}-收發室', '${PAL}', 'q09', 'x', '${T1}', now() - interval '10 minutes' from generate_series(1, 111)`)
    assert.equal((await say(w, { to_node: W2, to_agent: 'p02' })).body.notify, 'rate_limited', '寄給別人的也算進每小時的次數')
    assert.equal((await say(w, { reply_to: await old(w, {}) })).body.notify, 'sent', '沒帶收件人的舊橋，次數照舊只算系統通知')
  },
}
for (const [name, held] of Object.entries(HELD)) test(`#9413 橋通知：${name}`, { skip }, async () => held(await world({ on: false })))

test('#9413 橋通知：對話帳本開著時，新對話裡的信也找得到寄件人', { skip }, async () => {
  const w = await world()
  const id = (await w.ok(w.ai2.send(W1, 'p01', '請看一下'))).id
  const r = await say(w, { reply_to: id, to_node: PHN, to_agent: '亂寫的' })
  assert.equal(r.body.notify, 'sent', JSON.stringify(r))
  assert.equal((await last(w)).to, `${W2}/p02`)
})

test('#9413 橋通知：寄太快被擋要讓橋知道，之後才會再寄；沒帶收件人的舊橋回的跟以前一樣', { skip }, async () => {
  const w = await world({ on: false }), id = await old(w, {})
  await w.db.exec(`insert into relay.messages(from_node, from_agent, to_node, to_agent, body, tenant_id) select '${W1}', 'p01', '${W2}', 'p02', 'x', '${T1}' from generate_series(1, 30)`)
  const r = await say(w, { reply_to: id, to_node: W2, to_agent: 'p02' })
  assert.deepEqual([r.status, r.body.error], [429, 'rate_limited'])
  const o = await say(w, { reply_to: id })
  assert.deepEqual([o.status, o.body.notify], [200, 'failed'])
})

test('#9413 橋通知：關掉這類通知後，自己的不寄；寄給別人的照寄，本人的手機會響', { skip }, async () => {
  const w = await world({ on: false })
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"notice_adjust": {"bridge": -100}}'::jsonb`)
  assert.equal((await say(w, { to_node: W2, to_agent: 'p02' })).body.notify, 'skipped')
  assert.equal((await say(w, { to_node: PAL, to_agent: '乙的' })).body.notify, 'sent')
  const mine = await one(w.db, `select public.asn_person_alias('${U1}')`)
  const guest = await one(w.db, `select ${FN}('${PAL}', null, 'x', '${W1}', $1)`, [mine])
  assert.deepEqual([guest.notify, guest.owner_mail], ['sent', true], JSON.stringify(guest))
  await w.db.exec(`update relay.tenants set features = '{}'::jsonb`)
  assert.equal((await one(w.db, `select ${FN}('${PC}', null, 'x', '${W1}', 'p01')`)).owner_mail, false)
})

test('#9413 橋通知：收件人寫得不對就不收；寄不到照實說', { skip }, async () => {
  const w = await world({ on: false })
  for (const x of [{}, { to_agent: 'p02' }, { to_node: '有 空格' }, { to_node: W2, to_agent: '換\n行' }, { to_node: W2, to_agent: 5 }, { to_node: 5 }, { reply_to: 'x', to_node: W2 }])
    assert.equal((await say(w, x)).status, 400, JSON.stringify(x))
  const r = await say(w, { to_node: 'nope', to_agent: 'x' }), far = await say(w, { to_node: QW, to_agent: 'q09' })
  assert.deepEqual([r.status, r.body.error, far.status, far.body.error, await count(w)], [422, 'not_sent', 422, 'not_sent', 0], '別的空間寄不到')
})

for (const [why, from, to, red] of [
  ['沒原信就用帶來的收件人', '    r.from_node := p_to_node;', '    r.from_node := null;', '沒有原信編號'],
  ['帶收件人時原信不限一天', '(p_to_node is not null or created_at', '(created_at', '原信太舊'],
  ['有原信就照原信的寄件人', '  if r.from_node is not null then\n    v_reply', '  if p_to_node is null then\n    v_reply', '原信太舊'],
  ['找不到原信也記住是哪一封', '    v_reply := p_reply_to;\n    r.from_node := p_to_node;', '    r.from_node := p_to_node;', '次數上限'],
  ['收發室不回收發室', " or r.from_agent = r.from_node || '-收發室'", '', '原信是通知'],
  ['空間的主人才用系統的名字', ' and public.asn_user_owns_node(v_owner, p_node) and public.asn_user_owns_node(v_owner, r.from_node)', '', '同一位受邀者的兩台'],
  ['原信要是寄給這台的', 'where id = p_reply_to and to_node = p_node and (', 'where id = p_reply_to and (', '別台的信'],
  ['移除掉的設備不能寄', "where id = p_node and status = 'active'", 'where id = p_node', '不收的'],
  ['空白的不寄', 'char_length(btrim(v_text)) < 1 or ', '', '不收的'],
  ['太長的不寄', ' or char_length(v_text) > 19936', '', '不收的'],
  ['寄給別人的不推', 'case when v_same and v_score >= v_push_at', 'case when v_score >= v_push_at', '要不要推'],
  ['分數夠高的要推', 'case when v_same and v_score >= v_push_at then now() end', 'null', '要不要推'],
  ['別的帳號不用系統的名字', 'case when v_same then v_agent else v_box end', 'v_agent', '別的帳號'],
  ['別的帳號不標成系統通知', 'set kind = case when v_same then v_kind end', 'set kind = v_kind', '別的帳號'],
  ['沒帶收件人的舊橋照舊回 409', 'if not v_same and p_to_node is null then', 'if false then', '別的帳號'],
  ['寄給別人的也算次數', "(kind = v_kind or (p_to_node is not null and kind is null and from_agent = v_box)) and created_at", 'kind = v_kind and created_at', '次數上限'],
  ['寄給別人的也算每封三次', "(kind = v_kind or (p_to_node is not null and kind is null and from_agent = v_box)) and (reply_to", 'kind = v_kind and (reply_to', '次數上限'],
]) {
  test(`#9413 還原驗證：拿掉「${why}」就會紅`, { skip }, async () => {
    const w = await world({ on: false, mutate: { [FILE]: s => {
      assert.equal(s.split(from).length, 2, why)
      return s.replace(from, () => to)
    } } })
    await assert.rejects(HELD[red](w), { code: 'ERR_ASSERTION' })
  })
}

test('#9413 靜態：只授權 service_role；舊的後台入口（只帶三個參數）照樣能用；回復檔換回上一版', { skip }, async () => {
  const down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
  assert.equal(fnOf(down, FN), lastBody(FN, FILE))
  const { db } = await open({ upto: FILE })
  const sigs = async () => (await all(db, `select oid::regprocedure::text f from pg_proc where proname = 'asn_relay_send_bridge_notice'`)).map(r => r.f)
  const old = await sigs()
  await db.exec(runnable(readMigration(FILE)))
  assert.deepEqual(await sigs(), ['asn_relay_send_bridge_notice(text,uuid,text,text,text)'])
  for (const [role, may] of [['service_role', true], ['anon', false], ['authenticated', false]]) assert.equal(await one(db, `select has_function_privilege($1, '${FN}(text,uuid,text,text,text)', 'execute')`, [role]), may, role)
  assert.deepEqual(await one(db, `select ${FN}(p_node => '${W1}', p_reply_to => '${crypto.randomUUID()}', p_body => 'x')`), { error: 'no_origin' })
  await db.exec(down)
  assert.deepEqual(await sigs(), old)
  await db.exec(runnable(readMigration(FILE)))
})
