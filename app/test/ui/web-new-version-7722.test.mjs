import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'

const uiText = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
const host = (latest, reload) => createWebHost({ storage, version: '0.4.15', latest, reload })

test('#7722 網頁版查新版：伺服器上的比較新才回報，一樣、比較舊、讀到別的東西都不回報', async () => {
  assert.deepEqual(await host(async () => '0.4.16').invoke('update_check'), { version: '0.4.16', notes: '' })
  for (const v of ['0.4.15', '0.4.14', '', undefined, 'dev']) assert.equal(await host(async () => v).invoke('update_check'), null, String(v))
  assert.equal(await createWebHost({ storage, version: '0.4.15' }).invoke('update_check'), null)
})

test('#7722 讀不到就丟出去，由查更新那一層收下，不當成有新版', async () => {
  await assert.rejects(host(async () => { throw new Error('off') }).invoke('update_check'), /off/)
})

test('#7722 按「更新」就是重新整理一次', async () => {
  let n = 0
  await host(async () => '0.4.16', () => { n++ }).invoke('update_install')
  assert.equal(n, 1)
})

test('#7722 兩個指令網頁版有接，不再列在不支援那一份', () => {
  for (const c of ['update_check', 'update_install']) {
    assert.ok(WEB_SUPPORTED_COMMANDS.includes(c), c)
    assert.ok(!WEB_UNSUPPORTED_COMMANDS.includes(c), c)
  }
})

test('#7722 接線：網頁版每次都重讀伺服器上的版本檔，查更新與按更新都認得網頁版', () => {
  const boot = uiText('lib/web/web-boot.mjs')
  assert.match(boot, /import\(`\/vendor\/web-config\.mjs\?at=\$\{Date\.now\(\)\}`\)/)
  assert.match(boot, /latest: latestWebVersion, reload: \(\) => globalThis\.location\.reload\(\)/)
  const prefs = uiText('pages/list/startup-prefs.mjs')
  assert.match(prefs, /if \(!caps\.shellSelfUpdate && !reloadOnly\(caps\)\) return/)
  assert.match(prefs, /if \(reloadOnly\(caps\)\) return void await updateApi\.install\(\)/)
})
