import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OLD_REF = 'hwtahctsgjcemtwzlvnq'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const OLD_RELAY_URL = /(?:https?:\/\/)?etccgmkrosbzpltudlgt\.supabase\.co(?::\d+)?\/functions\/v1\/relay\b/i
const SKILL_BASE_URL = /BASE\s*=\s*"?https:\/\/relay\.myasn\.app(?![\w.-])"?/
const normalizeRel = (rel, sep = path.sep) => rel.split(sep).join('/')
const OLD_RELAY_ALLOWED = new Map([
  ['app/src-tauri/src/device/identity.rs', '舊預設遷移判讀與其測試，認出存著的舊預設才換新網域'],
  ['app/src-tauri/src/media/attach/host_tests.rs', '附件簽名網址主機互認的測試資料'],
  ['app/test/tools/aegis-shadow.test.mjs', '舊預設遷移判讀的測試資料'],
  ['archive/relay-channel/README.md', '已封存的早期外掛，歷史紀錄不改寫'],
  ['archive/relay-channel/channel.mjs', '已封存的早期外掛，歷史紀錄不改寫'],
  ['docs/BACKEND.md', '上游函式網址說明，同段已寫明預設連線走新網域'],
  ['docs/MIGRATION.md', '2026-10 搬家當時的歷史紀錄，已標明預設後來改走新網域'],
  ['plugins/aegis/compare-shadow.mjs', '舊預設遷移判讀，認出存著的舊預設才換新網域'],
  ['plugins/muse/asn.py', '舊預設遷移判讀，認出存著的舊預設才換新網域'],
  ['plugins/muse/test/test_muse_plugin.py', '舊預設遷移判讀的測試資料'],
  ['plugins/cloud-agent/test/claim.test.mjs', '舊預設遷移判讀的測試資料'],
  ['supabase/test/_uplink_call.mjs', '核對常駐層確實把上行請求轉給上游函式，不是拿來當預設'],
])

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'target', 'test', '.git', 'dist'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js|ps1|rs|md|txt|sh|json|service|cmd)$/.test(e.name) && e.name !== 'package-lock.json') out.push(p)
  }
  return out
}

function walkAll(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'target', '.git', 'dist', 'vendor'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkAll(p, out)
    else if (/\.(mjs|js|cjs|ts|tsx|mts|py|rs|kt|md|txt|sh|ps1|json|yml|yaml|toml|service|cmd|html|css|sql|xml)$/.test(e.name) && e.name !== 'package-lock.json') out.push(p)
  }
  return out
}

test('relay/ 與 docs/skill/ 沒有殘留舊後台網址或舊函式路徑', () => {
  const files = [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'plugins', 'claude-mod')), ...walk(path.join(ROOT, 'plugins', 'pi')), ...walk(path.join(ROOT, 'shared')), ...walk(path.join(ROOT, 'docs', 'skill'))]
  assert.ok(files.length > 200, `守門沒讀到程式（${files.length} 個檔）`)
  const bad = []
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8')
    if (t.includes(OLD_REF) || /functions\/v1\/irori-relay/.test(t)) bad.push(normalizeRel(path.relative(ROOT, f)))
  }
  assert.deepEqual(bad, [])
})

test('#4528 現行文件與程式不得再拿舊 Supabase relay 網址當預設', () => {
  const files = walkAll(ROOT)
  assert.ok(files.length > 1000, `守門沒讀到程式（${files.length} 個檔）`)
  const self = normalizeRel(path.relative(ROOT, fileURLToPath(import.meta.url)))
  const found = new Map()
  for (const f of files) {
    const rel = normalizeRel(path.relative(ROOT, f))
    if (rel === self) continue
    const t = fs.readFileSync(f, 'utf8')
    const hits = t.match(new RegExp(OLD_RELAY_URL.source, 'gi'))
    if (hits) found.set(rel, hits.length)
  }
  const unexpected = [...found.keys()].filter(rel => !OLD_RELAY_ALLOWED.has(rel)).sort()
  assert.deepEqual(unexpected, [], `這些檔出現舊預設網址，要改新網域或在放行清單寫明理由：${unexpected.join('、')}`)
  const stale = [...OLD_RELAY_ALLOWED.entries()]
    .filter(([rel, reason]) => !reason || !found.has(rel))
    .map(([rel]) => rel)
  assert.deepEqual(stale, [], `放行清單過期（檔案已沒有舊網址或沒寫理由），要拿掉：${stale.join('、')}`)
  const skill = fs.readFileSync(path.join(ROOT, 'docs', 'skill', 'SKILL.md'), 'utf8')
  assert.equal((skill.match(new RegExp(SKILL_BASE_URL.source, 'g')) || []).length, 2, 'docs/skill/SKILL.md 兩處 BASE 都要寫新網域')
  assert.match(skill, /自帶 User-Agent/, 'docs/skill/SKILL.md 要寫明客戶端須自帶 User-Agent')
  assert.match(skill, /403[^\n]*error code: 1010/, 'docs/skill/SKILL.md 錯誤速查要寫明 403 error code: 1010 是沒自帶 User-Agent')
})

test('#4528 守門認得 Windows 反斜線路徑、舊網址埠號變體、放行理由與 BASE 網域邊界', () => {
  const windowsRel = normalizeRel('app\\src-tauri\\src\\device\\identity.rs', '\\')
  assert.equal(windowsRel, 'app/src-tauri/src/device/identity.rs')
  assert.ok(OLD_RELAY_ALLOWED.has(windowsRel), 'Windows 反斜線路徑正規化後要對得上放行清單')
  assert.equal(normalizeRel('app\\test\\logic\\default-url.test.mjs', '\\'), 'app/test/logic/default-url.test.mjs')
  assert.match('https://etccgmkrosbzpltudlgt.supabase.co:443/functions/v1/relay', OLD_RELAY_URL)
  assert.match('etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay', OLD_RELAY_URL)
  for (const [rel, reason] of OLD_RELAY_ALLOWED) assert.ok(reason.length > 0, `${rel} 放行要寫理由`)
  const baseHits = text => (text.match(new RegExp(SKILL_BASE_URL.source, 'g')) || []).length
  assert.equal(baseHits('BASE=https://relay.myasn.app\nBASE = "https://relay.myasn.app"'), 2)
  assert.equal(baseHits('BASE=https://relay.myasn.app.evil.com'), 0)
})
