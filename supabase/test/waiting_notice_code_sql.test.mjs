import { closeAtEnd } from './_pglite_close.mjs'
import { assertOnlyCodeAdded, bootNotices, codesUsed, readBack, readMigration, sendNotice, skip } from './_notice_code_kit.mjs'
import { assertNotice, en, renderNotice, zh } from './_notice_render.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const F = '20261225180000_waiting_notice_code.sql'
const FN = 'asn_relay_waiting_notice'
const PARTNER = 'p_0123456789abcdef0123'
const EXTRA = `create table relay.messages(id uuid, fanout_id uuid, from_node text, about_partner_id text);
  create function relay.partner_name_on(n text, p text) returns text language sql as $$ select case when p = '${PARTNER}' then '現在的名字' end $$;`

test('#6496 靜態：原本的每一行都還在、順序沒變，只多了代碼與參數；回復檔換回上一版', () => {
  assertOnlyCodeAdded(F, `public.${FN}`, '20261219040000_waiting_notice_external_imports_title.sql')
})

const REASONS = ['frame', 'no_id', 'missing_fields', 'recipient_conflict', 'wrong_to', 'head_mismatch', 'not_in_flight', 'record_unreadable', 'other', null]
const CASES = [
  ...['Bash', 'mcp__asn.send', '有 空格', null].map(t => ['permission', null, t]),
  ...[null, '  ', '要用哪個\n資料夾？', 'x'.repeat(700), '@notice.waiting.other'].map(d => ['input', d, null]),
  ['other', '不會出現', null], ['login', null, null], ['account_continued', null, null], ['account_stuck', null, null],
  ...['trust', 'external_imports', 'question', 'question_view', 'plan_approval', 'attention', 'whatever', null].flatMap(t => [null, '第一行\n第二行', ' \n '].map(d => ['stuck_prompt', d, t])),
  ...REASONS.flatMap(d => ['forward_stuck', 'forward_stuck_manual'].map(k => [k, d, '3'])), ['forward_stuck', 'frame', null], ['forward_stuck_manual', 'frame', '123'],
  ...[null, '0', '007', '12', 'x'].flatMap(t => [null, '0015', 'abc'].map(d => ['handoff_wait', d, t])),
].flatMap(([kind, detail, tool]) => [['H', '小文', kind, detail, tool, null], ['X', '舊名字', kind, detail, tool, PARTNER]])

test('#6496 每一種情形：繁中查表後跟內文逐字相同，英文也查得完整，參數不多不少', { skip }, async () => {
  const db = await bootNotices(readMigration(F), EXTRA), hit = new Set()
  for (const args of CASES) {
    const row = await sendNotice(db, FN, args)
    if (args[3] === '@notice.waiting.other') { assert.equal(renderNotice(zh, row.code, row.params), row.body, '夥伴寫的字原樣顯示'); continue }
    try { assertNotice(row) } catch (e) { e.message = `${args.join('｜').slice(0, 80)}：${e.message}`; throw e }
    assert.ok(row.code.startsWith(`notice.${row.topic}.`), args.join('｜'))
    for (const c of codesUsed(row)) hit.add(c)
  }
  const keys = t => Object.keys(t).filter(k => /^notice\.(waiting|waiting_login|forward_stuck|handoff_wait|account_continued|account_stuck)\./.test(k)).sort()
  assert.deepEqual([...hit].sort(), keys(zh), '字串表的每一句都有情形用到')
  assert.deepEqual(keys(en), keys(zh))
})

test('#6496 中文內文跟改之前逐字相同', { skip }, async () => {
  const now = await bootNotices(readMigration(F), EXTRA), before = await bootNotices(readBack(F), EXTRA)
  for (const args of CASES) {
    const [a, b] = [await sendNotice(now, FN, args), await sendNotice(before, FN, args)]
    assert.deepEqual([a.topic, a.body, null, null], [b.topic, b.body, b.code, b.params], args.join('｜').slice(0, 80))
  }
})

closeAtEnd()
