// 舊後台網址守門：程式與 skill 裡不得殘留舊後台（舊 Irori 專案、irori-relay 函式）的網址。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const OLD_REF = 'hwtahctsgjcemtwzlvnq'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'target', 'test', '.git', 'dist'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(mjs|js|ps1|rs|md|txt|sh|json|service|cmd)$/.test(e.name) && e.name !== 'package-lock.json') out.push(p)
  }
  return out
}

test('relay/ 與 docs/skill/ 沒有殘留舊後台網址或舊函式路徑', () => {
  const files = [...walk(path.join(ROOT, 'relay')), ...walk(path.join(ROOT, 'plugins', 'claude-mod')), ...walk(path.join(ROOT, 'plugins', 'pi')), ...walk(path.join(ROOT, 'shared')), ...walk(path.join(ROOT, 'docs', 'skill'))]
  assert.ok(files.length > 200, `守門沒讀到程式（${files.length} 個檔）`)
  const bad = []
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8')
    if (t.includes(OLD_REF) || /functions\/v1\/irori-relay/.test(t)) bad.push(path.relative(ROOT, f))
  }
  assert.deepEqual(bad, [])
})
