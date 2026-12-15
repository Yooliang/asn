import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PAGES = fileURLToPath(new URL('../../ui/pages/', import.meta.url))
const NOTICE_CALLS = ['installBanner', 'installNoticeD', 'pageResult', 'setForeground']

test('#4364 頁面入口呼叫通知安裝函式前，一定有匯入（手機頁曾因此整頁空白）', () => {
  const bad = []
  for (const dir of readdirSync(PAGES)) {
    let files = []
    try { files = readdirSync(join(PAGES, dir)).filter(f => f.endsWith('.js')) } catch { continue }
    for (const f of files) {
      const src = readFileSync(join(PAGES, dir, f), 'utf8')
      for (const name of NOTICE_CALLS) {
        const called = new RegExp('(^|[^\\w.])' + name + '\\(', 'm').test(src.replace(/^import[^\n]*$/gm, ''))
        const imported = new RegExp('import[^;]*\\b' + name + '\\b[^;]*from', 's').test(src)
        if (called && !imported) bad.push(dir + '/' + f + '：' + name)
      }
    }
  }
  assert.deepEqual(bad, [])
})
