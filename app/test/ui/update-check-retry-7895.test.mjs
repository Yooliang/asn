import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHECK_MS, CHECK_RETRY_MS, createCheckRetry } from '../../ui/lib/update/update.mjs'

const clock = () => {
  const jobs = new Map()
  let id = 0
  return {
    schedule: (fn, ms) => { jobs.set(++id, { fn, ms }); return id },
    clear: k => jobs.delete(k),
    waits: () => [...jobs.values()].map(j => j.ms),
    fire: () => { const [k, j] = [...jobs][0]; jobs.delete(k); j.fn() },
  }
}

test('自動檢查更新失敗：1 分鐘、5 分鐘、之後每 30 分鐘再試，成功就停並重新算（#7895）', () => {
  const t = clock(), seen = []
  let left = 4
  const retry = createCheckRetry({ schedule: t.schedule, clear: t.clear, run: () => { if (left-- > 0) retry.failed(); else retry.ok() } })
  retry.failed()
  while (t.waits().length) { assert.equal(t.waits().length, 1, '同時只排一次'); seen.push(t.waits()[0]); t.fire() }
  assert.deepEqual(seen, [60_000, 300_000, 1_800_000, 1_800_000, 1_800_000])
  retry.failed()
  assert.deepEqual(t.waits(), [60_000], '成功過就從頭算')
  retry.ok()
  assert.deepEqual(t.waits(), [], '手動檢查成功，排著的也取消')
  assert.ok(CHECK_RETRY_MS.every(ms => ms < CHECK_MS))
})

test('名單頁接上重試：自動的那次失敗才排，自動檢查關著就不查（#7895）', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /createCheckRetry\(\{ run: \(\) => \{ if \(autoCheck\.value\) void checkUpdate\(\) \} \}\)/)
  const body = /export const checkUpdate = [\s\S]*?\n\}/.exec(src)[0]
  assert.match(body, /upd\.checkErr = ''\n\s*checkRetry\.ok\(\)/)
  assert.match(body, /if \(manual\) upd\.manual = upd\.checkErr\n\s*else checkRetry\.failed\(\)/)
})
