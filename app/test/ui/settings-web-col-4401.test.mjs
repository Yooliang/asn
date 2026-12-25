import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'

const DOC = fs.readFileSync(fileURLToPath(new URL('../../../docs/設定值清單.md', import.meta.url)), 'utf8')
const cells = line => line.replace(/^\|\s*/, '').replace(/\s*\|\s*$/, '').split(' | ')

const webCells = () => {
  const out = []
  let table = ''
  for (const line of DOC.split('\n')) {
    if (!line.startsWith('|')) { table = ''; continue }
    if (line.startsWith('| 指令／鍵 | 標題')) { table = 'cat'; continue }
    if (line.startsWith('| 指令／鍵 | 畫面文字')) { table = 'item'; continue }
    if (line.startsWith('|---') || !table || !line.startsWith('| `')) continue
    const c = cells(line)
    const web = table === 'cat' ? c[4] : c[7]
    if (web !== undefined) out.push({ token: c[0], web })
  }
  return out
}

test('#4401 設定值清單的網頁欄：每一格都有內容，不再寫「尚無網頁版」（網頁版已經有畫面）', () => {
  const all = webCells()
  assert.ok(all.length >= 100, `只讀到 ${all.length} 格`)
  for (const { token, web } of all) {
    assert.ok(/^(有|無（平台）：|無（未做）：)/.test(web), `${token} 網頁欄寫法不對：${web}`)
    assert.ok(!web.includes('尚無網頁版'), `${token} 還寫著尚無網頁版`)
  }
})

test('#4401 設定值清單的網頁欄：「無（未做）」要寫真正的原因（指令網頁回不支援、待定或單號），不能只寫空話', () => {
  for (const { token, web } of webCells().filter(x => x.web.startsWith('無（未做）：'))) {
    const reason = web.slice('無（未做）：'.length)
    assert.ok(reason.length >= 8, `${token} 原因太短：${web}`)
    assert.ok(/網頁|手機|電腦|安卓/.test(reason), `${token} 原因沒說清楚是哪個平台的事：${web}`)
  }
})

test('#4401 網頁欄寫「回不支援」的指令，確實在網頁指令表的「不支援」那一張', () => {
  const named = new Set()
  for (const { web } of webCells()) for (const m of web.matchAll(/`([a-z][a-z0-9_]*\*?)`[^`]*?網頁回不支援/g)) named.add(m[1])
  for (const m of DOC.matchAll(/`([a-z][a-z0-9_]*\*?)`(?:、`([a-z][a-z0-9_]*\*?)`)?[^|\n]{0,12}網頁回不支援/g)) { named.add(m[1]); if (m[2]) named.add(m[2]) }
  assert.ok(named.size >= 8, `只找到 ${named.size} 個`)
  const wild = [...named].filter(cmd => cmd.endsWith('*'))
  assert.ok(wild.length > 0, '一個萬用字元寫法都沒讀到')
  const known = [...WEB_SUPPORTED_COMMANDS, ...WEB_UNSUPPORTED_COMMANDS]
  const expand = cmd => {
    if (!wild.includes(cmd)) return [cmd]
    const hits = known.filter(c => c.startsWith(cmd.slice(0, -1)))
    assert.ok(hits.length > 0, `${cmd} 在網頁指令表對不到任何指令`)
    return hits
  }
  for (const cmd of [...named].flatMap(expand)) {
    assert.ok(!WEB_SUPPORTED_COMMANDS.includes(cmd), `${cmd} 網頁其實支援，網頁欄寫錯了`)
    assert.ok(WEB_UNSUPPORTED_COMMANDS.includes(cmd), `${cmd} 不在網頁指令表的不支援那一張`)
  }
})
