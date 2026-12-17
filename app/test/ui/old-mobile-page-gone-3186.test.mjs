import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

const OLD_MOBILE_PAGE = 'ui/pages/m'

function oldMobilePageLeft(appRoot) {
  const dir = path.join(appRoot, OLD_MOBILE_PAGE)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true }).map(f => `${OLD_MOBILE_PAGE}/${String(f).replace(/\\/g, '/')}`).sort()
}

test('#3186 舊手機頁 app/ui/pages/m 已經刪掉，這個資料夾不能再出現', () => {
  assert.deepEqual(oldMobilePageLeft(root), [], '手機的根畫面是清單頁窄版（app/ui/pages/list/）。舊手機頁不再出貨，不要把它放回來；要改手機畫面請改清單頁窄版')
})

test('#3186 自證：假的 app 資料夾裡放回舊頁就找得到，沒放就是空的', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'old-mobile-page-'))
  try {
    assert.deepEqual(oldMobilePageLeft(tmp), [])
    fs.mkdirSync(path.join(tmp, OLD_MOBILE_PAGE), { recursive: true })
    fs.writeFileSync(path.join(tmp, OLD_MOBILE_PAGE, 'm.html'), '<!doctype html>')
    fs.writeFileSync(path.join(tmp, OLD_MOBILE_PAGE, 'm.js'), 'export {}')
    assert.deepEqual(oldMobilePageLeft(tmp), ['ui/pages/m/m.html', 'ui/pages/m/m.js'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
