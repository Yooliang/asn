import { closeAtEnd } from './_pglite_close.mjs'
import { assertOnlyCodeAdded, bootNotices, codesUsed, readBack, readMigration, sendNotice, skip } from './_notice_code_kit.mjs'
import { assertNotice, en, zh } from './_notice_render.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const F = '20261225160000_compact_notice_code.sql'
const FN = 'asn_relay_compact_notice'
const EXTRA = `create function relay.partner_name_on(n text, p text) returns text language sql as $$ select case when p = 'p_0123456789abcdef0123' then '現在的名字' end $$;`

test('#6501 靜態：原本的每一行都還在、順序沒變，只多了代碼與參數；回復檔換回上一版', () => {
  assertOnlyCodeAdded(F, `public.${FN}`, '20261208233000_chat_note.sql')
})

const KINDS = ['auto', 'auto_noshow', 'remind_unknown', 'remind_off', 'remind_failed', 'remind_failed_retry']
const CASES = [
  ...KINDS.flatMap(k => [null, 0, 37].map(pct => ['H', '小文', 3, k, null, pct, null, 5])),
  ...['5 小時', '每週'].flatMap(r => [null, 4].map(pct => ['H', '小文', 3, 'remind_quota', r, pct, null, 5])),
  ['X', '小文', 1, 'auto', null, 80, null, null],
  ['X', '小文', 1, 'remind_off', null, null, null, 99],
  ['H', '舊名字', 2, 'auto', null, 50, 'p_0123456789abcdef0123', 2],
]

test('#6501 每一種情形：繁中查表後跟內文逐字相同，英文也查得完整，參數不多不少', { skip }, async () => {
  const db = await bootNotices(readMigration(F), EXTRA), hit = new Set()
  for (const args of CASES) {
    const row = await sendNotice(db, FN, args)
    try { assertNotice(row) } catch (e) { e.message = `${args.join('、')}：${e.message}`; throw e }
    assert.equal(row.code, `notice.compact.${args[3]}`)
    for (const c of codesUsed(row)) hit.add(c)
  }
  const keys = t => Object.keys(t).filter(k => k.startsWith('notice.compact.')).sort()
  assert.deepEqual([...hit].sort(), keys(zh), '字串表的每一句都有情形用到')
  assert.deepEqual(keys(en), keys(zh))
})

test('#6501 中文內文跟改之前逐字相同', { skip }, async () => {
  const now = await bootNotices(readMigration(F), EXTRA), before = await bootNotices(readBack(F), EXTRA)
  for (const args of CASES) {
    const [a, b] = [await sendNotice(now, FN, args), await sendNotice(before, FN, args)]
    assert.deepEqual([a.topic, a.body, null, null], [b.topic, b.body, b.code, b.params], args.join('、'))
  }
})

closeAtEnd()
