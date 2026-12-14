// 別台連到這台的終端：通知信「怎麼結束」改寫（頂端紅條與「結束」鈕拿掉了，改成在被連的那台打開那位夥伴的「終端」）：20261206120000_term_view_notice_end_by_term.sql
// 靜態（不需要 pglite，本機就能跑）：
//   ・回復檔的函式逐字等於上一版，而且上一版就是本張之前最後一次定義它的檔；
//   ・本張的函式跟上一版只差信裡最後那一句（看畫面、打字各一句）：把新句子換回舊句子，整支函式逐字相同——其餘一個字都沒動；
//   ・只有 create or replace（簽章不變、可重複套用），不刪不改表與資料；security definer、空 search_path、權限只給 service_role。
// 實跑：term_views_sql、term_view_scope_sql 兩支測試會套整條 migration 鏈（含本張）、真的呼叫通知函式並檢查信的內文（CI 的 pglite 步驟）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261206120000_term_view_notice_end_by_term.sql'
const PREVIOUS = '20261124100000_unnamed_device_label.sql'
const DIR = new URL('../migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const FN = 'public.asn_relay_term_view_notice'
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const COMPUTER = `coalesce(nullif(v_computer, ''), relay.device_label(p_node))`
// 上一版與本張在信裡不同的兩句（只有這兩處）
const OLD_INPUT = `請馬上到「' || ${COMPUTER} || '」按結束，並到設定頁「認得的電腦」檢查。`
const NEW_INPUT = `請馬上到「' || ${COMPUTER} || '」打開那位夥伴的「終端」結束連線，或到設定頁關掉遠端。`
const OLD_VIEW = `請到「' || ${COMPUTER} || '」按結束，並到設定頁「認得的電腦」檢查。`
const NEW_VIEW = `請到「' || ${COMPUTER} || '」打開那位夥伴的「終端」結束連線，或到設定頁關掉遠端。`

test('靜態：回復檔的函式逐字等於上一版，而且上一版就是本張之前最後一次定義它的檔', () => {
  assert.equal(files.filter(f => f.startsWith('20261206120000_')).length, 1, '版本號沒撞')
  assert.deepEqual(files.filter(f => f > PREVIOUS && f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`)), [], '本張之前最後一次定義就是 ' + PREVIOUS)
  assert.equal(body(down, FN), body(read(PREVIOUS), FN))
  assert.notEqual(body(mig, FN), body(down, FN))
})

test('靜態：本張的函式跟上一版只差信裡最後那一句——新句子換回舊句子就逐字相同', () => {
  const now = body(mig, FN)
  assert.equal(now.split(NEW_INPUT).length - 1, 1, '打字那句只出現一次')
  assert.equal(now.split(NEW_VIEW).length - 1, 1, '看畫面那句只出現一次')
  assert.equal(now.replace(NEW_INPUT, OLD_INPUT).replace(NEW_VIEW, OLD_VIEW), body(read(PREVIOUS), FN))
  // 新句子是一句白話：不再叫人按「結束」（那顆鈕已經拿掉），也不提紅條
  const text = code(now)
  assert.doesNotMatch(text, /按結束|紅條/)
  assert.match(text, /打開那位夥伴的「終端」結束連線，或到設定頁關掉遠端。/)
})

test('靜態：簽章不變、只用 create or replace（可重複套用）、在交易內；不改表不動資料；security definer、空 search_path、權限只給 service_role', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.match(code(sql), /security definer set search_path to ''/i)
    const outside = code(sql).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
    assert.doesNotMatch(outside, /alter table|drop |truncate|delete from|update relay|insert into/i)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
    assert.equal((outside.match(/create or replace function/gi) ?? []).length, 1, '只換這一支函式')
    assert.ok(sql.includes(`create or replace function ${FN}(p_node text, p_id uuid)`), '簽章不變')
    assert.ok(sql.includes(`revoke all on function ${FN}(text, uuid) from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${FN}(text, uuid) to service_role;`))
  }
  assert.match(mig, /^-- 回復：supabase\/rollback\/20261206120000_term_view_notice_end_by_term_down\.sql/m)
})
