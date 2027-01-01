import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const catalog = () => JSON.parse(fs.readFileSync(new URL('../../../shared/agent-tools.catalog.json', import.meta.url), 'utf8'))

test('共用清單與 issue23 偵測順序', () => {
  const { tools } = catalog()
  assert.deepEqual(tools.map(t => t.id), ['claude', 'codex', 'agy', 'grok', 'pi', 'mcode', 'muse'])
  assert.equal(tools.find(t => t.id === 'agy').binary, 'agy')
  assert.ok(!tools.some(t => t.id === 'gemini'))
})

test('#933、#1918：清單的 install 只剩 kind，沒有安裝腳本網址；verified 只有 Claude、Codex、agy，npm 有 Grok、pi、MiniMax', () => {
  const cat = catalog()
  for (const t of cat.tools) {
    assert.deepEqual(Object.keys(t.install), ['kind'], t.id)
    assert.ok(['verified', 'npm', 'manual'].includes(t.install.kind), t.id)
  }
  assert.deepEqual(cat.tools.filter(t => t.install.kind === 'verified').map(t => t.id), ['claude', 'codex', 'agy'])
  assert.deepEqual(cat.tools.filter(t => t.install.kind === 'npm').map(t => t.id), ['grok', 'pi', 'mcode'])
})

test('#933 守衛：JS（共用、畫面、腳本）也不能執行下載來的腳本或 npm 全域安裝', () => {
  const roots = ['../../../shared', '../../ui', '../smoke', '../../../release', '../../../build', '../../../ci', '../../../plugins'].map(r => new URL(r + '/', import.meta.url))
  const SHOWN_INSTALL_LINE = "export const INSTALL_COMMAND = 'curl -fsSL https://www.myasn.app/install.sh | sh'"
  const bad = [/\|\s*iex\b/i, /\birm\s+['"]?https?:/i, /Invoke-Expression/i, /DownloadString/i, /\bcurl\b[^\n]*\|\s*(ba)?sh\b/, /\bwget\b[^\n]*\|\s*(ba)?sh\b/, /npm(\.cmd)?['"]?\s*,\s*\[\s*['"](install|i)['"]\s*,\s*['"]-g['"]/]
  const hits = []
  let files = 0
  const walk = dir => {
    if (!fs.existsSync(dir)) return
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'vendor') continue
      const p = new URL(e.name + (e.isDirectory() ? '/' : ''), dir)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.(mjs|js|cjs|html)$/.test(e.name)) continue
      files++
      fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
        if (p.pathname.endsWith('/ui/lib/account/add-device.mjs') && line.trim() === SHOWN_INSTALL_LINE) return
        for (const b of bad) if (b.test(line)) hits.push(`${p.pathname}:${i + 1} ${b}`)
      })
    }
  }
  roots.forEach(walk)
  assert.ok(files > 50, `守衛沒讀到程式（${files} 個檔）`)
  assert.deepEqual(hits, [])
})
