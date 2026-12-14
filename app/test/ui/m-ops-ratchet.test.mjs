import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanUi } from '../helpers/hint-classes-scan.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const GOLDEN = path.join(APP, 'test/golden/m-ops-shells.json')
const SHELL = 'ui/lib/core/dialog.mjs'
const SHARED_DRAWERS = { 'ui/parts/cloud-claim.mjs': 'partners', 'ui/parts/relogin-drawer.mjs': 'relogin', 'ui/parts/urls-drawer.mjs': 'linkpick', 'ui/parts/secret-sheet.mjs': 'secret-ask', 'ui/parts/term-req-sheet.mjs': 'term-ask', 'ui/parts/leave-ask.mjs': 'narrow-leave' }
const UPDATE = 'ASN_GOLDEN_UPDATE=1 node --test test/ui/m-ops-ratchet.test.mjs'

const walk = dir => fs.readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : walk(`${dir}/${e.name}`)) : /\.(mjs|js|html)$/.test(e.name) ? [`${dir}/${e.name}`] : [])
const sources = new Map(walk('ui').map(f => [f, fs.readFileSync(path.join(APP, f), 'utf8')]))
const sorted = entries => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)))

const shellCounts = () => {
  const { byFile } = scanUi(APP, { re: /^m-ops(-panel)?$/, roleAny: false })
  const rows = [...byFile].flatMap(([cls, files]) => [...files].map(([file, n]) => ({ file, cls, n })))
    .filter(r => !r.file.endsWith('.css') && r.file !== SHELL)
  return sorted([...new Set(rows.map(r => r.file))].map(f => [f, sorted(rows.filter(r => r.file === f).map(r => [r.cls, r.n]))]))
}

const TAG = /<asn-dialog\b(?:"[^"]*"|'[^']*'|[^<>"'])*>|\bh\(\s*AsnDialog\b/g
const dialogs = [...sources].filter(([f]) => f !== SHELL).flatMap(([file, text]) => [...text.matchAll(TAG)].map(m => ({ file, tag: m[0] })))
const hasLayout = tag => /\s(?::|v-bind:)?layout=/.test(tag)
const isDrawer = tag => tag.startsWith('h(') || /\sv-bind="/.test(tag) || (hasLayout(tag) && !/\slayout="split"/.test(tag))
const onPhoneSide = file => file.startsWith('ui/pages/m/') || file.startsWith('ui/parts/')
const noLayoutCounts = () => {
  const files = dialogs.filter(d => onPhoneSide(d.file) && !hasLayout(d.tag)).map(d => d.file)
  return sorted([...new Set(files)].map(f => [f, files.filter(x => x === f).length]))
}

const pushed = new Set([...sources.values()].flatMap(t => [...t.matchAll(/\bsheet: '([a-z-]+)'/g)].map(m => m[1])))
const factories = Object.fromEntries([...sources.get('ui/lib/mobile/mobile.mjs').matchAll(/export const (\w+Nav) = \(\) => \(\{[^}]*sheet: '([a-z-]+)'/g)].map(m => [m[2], m[1]]))
const opens = name => [...sources.values()].some(t => new RegExp(`\\bgo\\(\\{[^}]*\\bsheet: '${name}'`).test(t) || (name in factories && t.includes(`go(${factories[name]}())`)))

const lowered = golden => {
  const now = shellCounts(), bare = noLayoutCounts()
  const min = (base, actual) => Object.fromEntries(Object.entries(base).map(([k, n]) => [k, Math.min(n, actual?.[k] ?? 0)]).filter(([, n]) => n > 0))
  return {
    shells: Object.fromEntries(Object.entries(golden.shells).map(([f, row]) => [f, min(row, now[f])]).filter(([, row]) => Object.keys(row).length)),
    noLayout: min(golden.noLayout, bare),
    handBack: golden.handBack.filter(name => pushed.has(name)),
  }
}
if (process.env.ASN_GOLDEN_UPDATE === '1') fs.writeFileSync(GOLDEN, `${JSON.stringify(lowered(JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))), null, 2)}\n`)
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

test('#1763 R3 手寫的底部抽屜外殼只准減少（新抽屜用 <asn-dialog layout="stack">）', () => {
  assert.deepEqual(shellCounts(), golden.shells, `多了＝新抽屜請用共用外殼；少了＝跑 ${UPDATE} 把基準往下調（只會往下改）`)
})

test('#1763 R3 手機頁與共用元件裡沒講版面的 <asn-dialog> 只准減少', () => {
  assert.deepEqual(noLayoutCounts(), golden.noLayout, `新的 <asn-dialog> 要寫 layout="split" 或 layout="stack"；少了＝跑 ${UPDATE}`)
})

test('#1763 R3 用共用外殼的抽屜都登記了記錄名稱，返回鍵接了 bindSheetBack', () => {
  assert.deepEqual([...new Set(dialogs.filter(d => isDrawer(d.tag)).map(d => d.file))].sort(), Object.keys(SHARED_DRAWERS).sort(), '新的抽屜版對話框：在 SHARED_DRAWERS 登記它的記錄名稱，返回鍵用 bindSheetBack 接')
  for (const name of Object.values(SHARED_DRAWERS)) {
    assert.ok([...sources].some(([f, t]) => f.startsWith('ui/pages/') && t.includes(`bindSheetBack({ record: '${name}'`)), `「${name}」抽屜沒有接 bindSheetBack，系統返回鍵不會收它`)
    assert.ok(!pushed.has(name), `「${name}」已走 bindSheetBack，不要另外自己推記錄`)
  }
})

test('#1763 R3 手寫返回、還沒換成 bindSheetBack 的抽屜只准減少', () => {
  assert.deepEqual([...pushed].sort(), golden.handBack, `多了＝新抽屜的返回鍵用 bindSheetBack；少了＝跑 ${UPDATE}`)
})

test('#1763 R3 手機頁手寫抽屜的顯示條件：先認記錄名稱、後面只能再收窄，開它的地方真的推那一筆', () => {
  const conditions = [...sources.get('ui/pages/m/m.html').matchAll(/<div class="m-ops" v-if="([^"]*)"/g)].map(m => m[1])
  assert.equal(conditions.length, golden.shells['ui/pages/m/m.html']?.['m-ops'] ?? 0, '有手寫抽屜的寫法這支守門認不得（class="m-ops" 後面要緊接 v-if）')
  for (const c of conditions) {
    const name = c.match(/^nav\.sheet === '([a-z-]+)'(?: && [^|]+)?$/)?.[1]
    assert.ok(name, `顯示條件要是 nav.sheet === '名稱'，後面只能接 &&：${c}`)
    assert.ok(opens(name), `「${name}」沒有對應的 go(...) 推記錄`)
  }
})
