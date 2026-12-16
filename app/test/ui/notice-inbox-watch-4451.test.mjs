import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkInboxWatchWhen, checkSentRegistered, scanInboxWatchSchedule } from '../helpers/inbox-watch-schedule.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DOC = 'docs/通知種類.md'
const MIGRATIONS = 'supabase/migrations'
const USED = '使用中', NOT_ENABLED = '尚未啟用'
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const fail = errs => `\n${errs.join('\n')}`
const coded = rows => rows
const check = (rows, inboxWatch) => checkSentRegistered(rows, new Map([['inbox_watch', ['測試.sql 第 1 行']]]), inboxWatch, { coded, doc: DOC, migrations: MIGRATIONS })
const entries = fs.readdirSync(path.join(REPO, MIGRATIONS)).filter(f => f.endsWith('.sql')).sort()
  .map(f => ({ rel: `${MIGRATIONS}/${f}`, src: read(`${MIGRATIONS}/${f}`) }))
const schedule = scanInboxWatchSchedule(entries)
const docLines = read(DOC).split('\n')
const rowLine = docLines.findIndex(l => l.startsWith('| `inbox_watch` |'))
const cells = rowLine < 0 ? [] : docLines[rowLine].trim().slice(1, -1).split('|').map(c => c.trim())
const row = { code: 'inbox_watch', when: cells[3], status: cells[4], level: cells[5], line: rowLine + 1 }

test('#4451 收信卡住監控表一狀態與什麼時候寄照排程狀態推導，寫反會紅', () => {
  assert.ok(rowLine >= 0, '表一找不到 inbox_watch')
  assert.deepEqual(schedule.unknown, [])
  assert.ok(schedule.state, '找不到收信卡住監控的排程設定')
  const want = schedule.state.enabled ? USED : NOT_ENABLED
  const other = schedule.state.enabled ? NOT_ENABLED : USED
  assert.equal(row.status, want, `排程最後設定在 ${schedule.state.where}（${schedule.state.mode}），表一狀態要寫「${want}」`)
  assert.deepEqual(checkInboxWatchWhen([row], schedule.state, DOC), [])
  assert.deepEqual(check([row], schedule.state), [])
  assert.match(fail(check([{ ...row, status: other }], schedule.state)), new RegExp(`inbox_watch 狀態是「${other}」，要改成「${want}」`))
  const shadow = { mode: 'shadow', enabled: false, where: '測試.sql 第 1 行' }
  const unscheduled = { mode: 'unscheduled', enabled: false, where: '測試.sql 第 1 行' }
  const enabled = { mode: 'enabled', enabled: true, where: '測試.sql 第 1 行' }
  const shadowRow = { ...row, status: NOT_ENABLED, when: '設備在線但信一直沒送到（目前影子跑，只記狀態、不寄）' }
  assert.deepEqual(check([shadowRow], shadow), [])
  assert.deepEqual(checkInboxWatchWhen([shadowRow], shadow, DOC), [])
  assert.match(fail(check([shadowRow], enabled)), /排程已開寄信.*inbox_watch 狀態是「尚未啟用」，要改成「使用中」/)
  assert.match(fail(checkInboxWatchWhen([shadowRow], enabled, DOC)), /排程已開寄信.*不能再寫影子跑/)
  assert.match(fail(checkInboxWatchWhen([shadowRow], unscheduled, DOC)), /排程已取消.*不能宣稱影子跑/)
  const unscheduledRow = { ...row, status: NOT_ENABLED, when: '設備在線但信一直沒送到（已取消排程，不寄）' }
  assert.deepEqual(check([unscheduledRow], unscheduled), [])
  assert.deepEqual(checkInboxWatchWhen([unscheduledRow], unscheduled, DOC), [])
  assert.match(fail(check([{ ...row, status: USED, when: '設備在線但信一直沒送到' }], unscheduled)), /排程已取消、還沒開寄信.*inbox_watch 狀態是「使用中」，要改成「尚未啟用」/)
  assert.match(fail(checkInboxWatchWhen([{ ...row, status: NOT_ENABLED, when: '設備在線但信一直沒送到' }], shadow, DOC)), /排程是影子跑.*要寫明目前影子跑/)
  assert.match(fail(check([row], null)), /找不到收信卡住監控的排程設定/)
  assert.notEqual(row.level, '關', '尚未啟用的預設層級不能寫關')
})
test('#4451 收信卡住監控排程取法：最後一次設定為準，影子跑與已取消排程分開，看不懂的寫法報錯不靜默', () => {
  const entry = (rel, src) => ({ rel, src })
  const shadow = "select cron.unschedule('asn-inbox-watch') where exists (select 1 from cron.job where jobname = 'asn-inbox-watch');\nselect cron.schedule('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(false); $$);"
  const enabled = "select cron.schedule('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(true); $$);"
  assert.deepEqual(scanInboxWatchSchedule([entry('a.sql', shadow)]), { state: { mode: 'shadow', enabled: false, where: 'a.sql 第 2 行' }, unknown: [] })
  assert.equal(scanInboxWatchSchedule([entry('a.sql', shadow), entry('b.sql', enabled)]).state.mode, 'enabled')
  assert.equal(scanInboxWatchSchedule([entry('a.sql', enabled), entry('b.sql', "select cron.unschedule('asn-inbox-watch');")]).state.mode, 'unscheduled')
  const inDatabase = "select cron.schedule_in_database('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(true); $$, 'postgres');"
  assert.equal(scanInboxWatchSchedule([entry('a.sql', inDatabase)]).state.mode, 'enabled')
  const inactive = "select cron.schedule_in_database('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(true); $$, 'postgres', 'postgres', false);"
  assert.equal(scanInboxWatchSchedule([entry('a.sql', inactive)]).state.mode, 'unscheduled')
  const inactiveNamed = "select cron.schedule_in_database(job_name := 'asn-inbox-watch', schedule := '*/5 * * * *', command := $$ select public.asn_relay_inbox_watch(true); $$, database := 'postgres', active := false);"
  assert.equal(scanInboxWatchSchedule([entry('a.sql', inactiveNamed)]).state.mode, 'unscheduled')
  for (const variant of [
    "select cron . schedule('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(true); $$);",
    'select "cron"."schedule"(\'asn-inbox-watch\', \'*/5 * * * *\', $$ select public.asn_relay_inbox_watch(true); $$);',
    'select "cron" . "schedule_in_database"(\'asn-inbox-watch\', \'*/5 * * * *\', $job$ select "public"."asn_relay_inbox_watch"(true); $job$, \'postgres\');',
    "select CRON.SCHEDULE('asn-inbox-watch', '*/5 * * * *', $$ select public . asn_relay_inbox_watch(true); $$);",
  ]) {
    const got = scanInboxWatchSchedule([entry('a.sql', variant)])
    assert.equal(got.state?.mode, 'enabled', variant)
    assert.deepEqual(got.unknown, [], variant)
  }
  const noArg = scanInboxWatchSchedule([entry('a.sql', "select cron.schedule('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(); $$);")])
  assert.equal(noArg.state, null)
  assert.equal(noArg.unknown.length, 1)
  assert.match(noArg.unknown[0], /沒有明寫/)
  for (const alteredSql of [
    "select cron.alter_job(job_id := 1, command := 'select public.asn_relay_inbox_watch(true)');",
    "select cron.alter_job(job_id := 1, command := 'select 1');",
    'select "cron" . "alter_job"(job_id := 2, active := false);',
  ]) {
    const altered = scanInboxWatchSchedule([entry('a.sql', alteredSql)])
    assert.equal(altered.unknown.length, 1, alteredSql)
    assert.match(altered.unknown[0], /cron\.alter_job/)
  }
  const variable = scanInboxWatchSchedule([entry('a.sql', "select cron.schedule(v_job, '*/5 * * * *', v_command);")])
  assert.equal(variable.unknown.length, 1)
  assert.match(variable.unknown[0], /不是明寫的字面值/)
  const activeVariable = scanInboxWatchSchedule([entry('a.sql', "select cron.schedule_in_database('asn-inbox-watch', '*/5 * * * *', $$ select public.asn_relay_inbox_watch(true); $$, 'postgres', 'postgres', v_active);")])
  assert.equal(activeVariable.unknown.length, 1)
  assert.match(activeVariable.unknown[0], /active 不是明寫/)
  const unscheduleById = scanInboxWatchSchedule([entry('a.sql', 'select cron.unschedule(1);')])
  assert.equal(unscheduleById.unknown.length, 1)
  assert.match(unscheduleById.unknown[0], /取消排程的名稱不是明寫/)
  for (const directSql of [
    "update cron.job set command = 'select public.asn_relay_inbox_watch(true)' where jobname = 'asn-inbox-watch';",
    "update cron.job set active = false where jobid = 1;",
    'update "cron" . "job" set command = \'select 1\' where jobid = 2;',
    'delete from cron.job where jobid = 3;',
    "insert into cron.job (jobname, command) values ('x', 'select 1');",
  ]) {
    const direct = scanInboxWatchSchedule([entry('a.sql', directSql)])
    assert.equal(direct.unknown.length, 1, directSql)
    assert.match(direct.unknown[0], /直接改 cron\.job/)
  }
  const rename = "update cron.job set command = replace(command, 'irori_relay_', 'asn_relay_') where command like '%irori\\_relay\\_%';"
  assert.equal(scanInboxWatchSchedule([entry('a.sql', rename)]).unknown.length, 1)
  assert.deepEqual(scanInboxWatchSchedule([entry('supabase/migrations/20261023040000_asn_relay_rename.sql', rename)]).unknown, [])
})
