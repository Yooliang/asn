import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BACKEND_CONFIG, DEFAULT_SITE, SITE_CONFIG_REL, predeploy, syncBackendConfig } from '../../../release/site_predeploy.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const SOURCE = path.join(root, 'shared', 'backend-config.mjs')
const COPY = path.join(root, 'site_official', 'public', ...SITE_CONFIG_REL.split('/'))
const EXPORTS = ['SITE_ORIGIN', 'SITE_ORIGINS', 'RELAY_URL', 'AUTH_BASE', 'ANON_KEY']
const tmpSite = () => fs.mkdtempSync(path.join(os.tmpdir(), 'asn-4380-'))
const offline = async () => ({ ok: false, status: 404, headers: { get: () => null }, body: { cancel: async () => {} } })

const OLD_SOURCE = /public\\?\/link\\?\/config\\?\.mjs|['"]link['"]\s*,\s*['"]config\.mjs['"]/
const CODE_EXT = /\.(mjs|cjs|js|ts|json|ya?ml|py|sh|toml|rs)$/
const oldSourceReaders = files => files.filter(({ text }) => OLD_SOURCE.test(text)).map(({ file }) => file)

test('原始檔在 shared/backend-config.mjs，匯出照舊五個；官網目錄的公開檔與原始檔逐位元組相同', async () => {
  assert.equal(BACKEND_CONFIG, SOURCE)
  assert.equal(SITE_CONFIG_REL, 'link/config.mjs', '公開網址 /link/config.mjs 是對外契約，雲端代理與 Muse 外掛在執行時抓，不能改')
  assert.equal(path.dirname(COPY), path.join(DEFAULT_SITE, 'public', 'link'))
  const mod = await import(new URL('../../../shared/backend-config.mjs', import.meta.url).href)
  assert.deepEqual(Object.keys(mod).sort(), [...EXPORTS].sort())
  assert.ok(fs.readFileSync(COPY).equals(fs.readFileSync(SOURCE)), `${path.relative(root, COPY)} 是 shared/backend-config.mjs 的副本，兩份要一樣。要換內容就改 shared/backend-config.mjs，再把它複製成這份副本（或跑 node release/site_predeploy.mjs，它也會上網核對安裝檔），兩份一起提交`)
})

test('公開設定與 Rust 內建值相同；登入與讀資料走收發室自家網域（#5118）', async () => {
  const c = await import(new URL('../../../shared/backend-config.mjs', import.meta.url).href)
  const rs = fs.readFileSync(path.join(root, 'app/src-tauri/src/device/identity.rs'), 'utf8')
  assert.ok(rs.includes(`"${c.RELAY_URL}"`), '後台網址要和 identity.rs 的 DEFAULT_URL 相同')
  assert.ok(rs.includes(`"${c.ANON_KEY}"`), '公開金鑰要和 identity.rs 的 BUILTIN_ANON 相同')
  assert.equal(c.AUTH_BASE, c.RELAY_URL)
  assert.equal(c.RELAY_URL, 'https://relay.myasn.app')
})

test('官網部署前步驟會產生公開檔：沒有就寫、壞了就蓋回、已經一樣就不動', async () => {
  const site = tmpSite()
  try {
    const file = path.join(site, 'public', ...SITE_CONFIG_REL.split('/'))
    const r = await predeploy({ siteDir: site, history: [], legacy: [], fetchFn: offline })
    assert.equal(r.configWritten, true)
    assert.ok(fs.readFileSync(file).equals(fs.readFileSync(SOURCE)))
    assert.equal(syncBackendConfig(site), false)
    fs.writeFileSync(file, fs.readFileSync(SOURCE, 'utf8').replace(/"/, "'"))
    const logs = []
    assert.equal((await predeploy({ siteDir: site, history: [], legacy: [], fetchFn: offline, log: m => logs.push(m) })).configWritten, true)
    assert.ok(fs.readFileSync(file).equals(fs.readFileSync(SOURCE)))
    assert.match(logs.join('\n'), /已從 shared\/backend-config\.mjs 產生 link\/config\.mjs/)
  } finally { fs.rmSync(site, { recursive: true, force: true }) }
})

test('部署前步驟產的是傳進來的原始檔，不是官網目錄裡原本那份', async () => {
  const site = tmpSite()
  try {
    const src = path.join(site, 'src.mjs')
    fs.writeFileSync(src, 'export const RELAY_URL = "https://relay.test"\n')
    await predeploy({ siteDir: site, history: [], legacy: [], fetchFn: offline, backendConfig: src })
    assert.equal(fs.readFileSync(path.join(site, 'public', ...SITE_CONFIG_REL.split('/')), 'utf8'), 'export const RELAY_URL = "https://relay.test"\n')
  } finally { fs.rmSync(site, { recursive: true, force: true }) }
})

test('守門自測：讀舊原始路徑的寫法都抓得到，公開網址與官網頁面自己的相對匯入不算', () => {
  const dir = 'link'
  const name = 'config.mjs'
  const old = `site_official/public/${dir}/${name}`
  const bad = [
    `import { RELAY_URL } from '../${old}'`,
    `path.join(here, '../../${old}')`,
    `grep -Eq '^(${old.replace(/[./]/g, c => (c === '.' ? '\\.' : c))}$)'`,
    `/^site_official\\/public\\/link\\/config\\.mjs$/`,
  ]
  bad.push(`path.join(root, 'site_official', 'public', '${dir}', '${name}')`)
  const good = [`fetch('https://relay.myasn.app/link/config.mjs')`, `import { ANON_KEY } from '../link/config.mjs'`, `import { RELAY_URL } from './config.mjs'`, `const SITE_CONFIG_REL = 'link/config.mjs'`]
  assert.deepEqual(oldSourceReaders(bad.map((text, i) => ({ file: `b${i}`, text }))), bad.map((_, i) => `b${i}`))
  assert.deepEqual(oldSourceReaders(good.map((text, i) => ({ file: `g${i}`, text }))), [])
})

test('Node 端的程式、測試、工作流程檔不再讀舊原始路徑（官網目錄裡那份 link/config.mjs）', () => {
  const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(f => CODE_EXT.test(f))
  assert.ok(tracked.length > 500, '讀不到 repo 的檔案清單')
  const files = tracked.filter(f => fs.existsSync(path.join(root, f))).map(file => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }))
  assert.deepEqual(oldSourceReaders(files), [], '改讀 shared/backend-config.mjs；官網目錄那份是部署時產生的')
})

test('原始檔讀不到：部署前步驟用白話擋下，不寫出空的公開檔', async () => {
  const site = tmpSite()
  try {
    await assert.rejects(predeploy({ siteDir: site, history: [], legacy: [], fetchFn: offline, backendConfig: path.join(site, 'missing.mjs') }), /部署前檢查失敗：讀不到後端網址設定檔的原始檔/)
    assert.equal(fs.existsSync(path.join(site, 'public', ...SITE_CONFIG_REL.split('/'))), false)
  } finally { fs.rmSync(site, { recursive: true, force: true }) }
})
