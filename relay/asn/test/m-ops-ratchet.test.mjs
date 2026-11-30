// 手機底部抽屜的棘輪（#1763 D1）：m.html 和 ui/parts/*.mjs 裡「自己手寫」的抽屜外殼（div.m-ops 遮罩、section.m-ops-panel 面板）只准減少。
// 新的底部抽屜一律用共用外殼 AsnDialog（layout="stack"，lib/dialog.mjs），它輸出同樣的 m-ops／m-ops-panel，不算在這裡。
// 數法：遮罩＝字面 class="m-ops" 或 class="m-ops 開頭（後面接空白或引號，m-ops-item／m-ops-h 之類的內部 class 不算）；面板＝「m-ops-panel」出現幾處。
// 基準檔 test/golden/m-ops-shells.json 只准往下改：實際變少了就要把數字改成現在的（ASN_GOLDEN_UPDATE=1 會代勞，而且只會往下改）。
// 搬一個抽屜到 AsnDialog 的那一張 PR 順手把基準調低（D2 之後會歸零或只剩特例）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const GOLDEN = path.join(root, 'test', 'golden', 'm-ops-shells.json')

export const scanFiles = () => ['ui/m.html', ...fs.readdirSync(path.join(root, 'ui', 'parts')).filter(f => f.endsWith('.mjs')).sort().map(f => 'ui/parts/' + f)]
/** 數一段文字裡的手寫抽屜外殼 */
export const countShells = text => ({ mask: (text.match(/class="m-ops[ "]/g) ?? []).length, panel: (text.match(/m-ops-panel/g) ?? []).length })
export const countAll = () => {
  const by = {}
  let mask = 0, panel = 0
  for (const f of scanFiles()) {
    const c = countShells(fs.readFileSync(path.join(root, f), 'utf8'))
    if (c.mask || c.panel) by[f] = c
    mask += c.mask; panel += c.panel
  }
  return { mask, panel, by }
}

const readGolden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const g = readGolden(), now = countAll()
  fs.writeFileSync(GOLDEN, JSON.stringify({ ...g, mask: Math.min(g.mask, now.mask), panel: Math.min(g.panel, now.panel), files: Object.fromEntries(Object.entries(now.by).map(([f, c]) => [f, [Math.min(c.mask, g.files[f]?.[0] ?? c.mask), Math.min(c.panel, g.files[f]?.[1] ?? c.panel)]])) }, null, 1) + '\n')
}

test('#1763 D1 手寫的手機抽屜外殼（div.m-ops、section.m-ops-panel）只准減少，不准增加', () => {
  const g = readGolden(), now = countAll()
  assert.ok(now.mask <= g.mask, `手寫的 m-ops 遮罩變多了（基準 ${g.mask}，現在 ${now.mask}）。新的底部抽屜請用 AsnDialog layout="stack"（lib/dialog.mjs）`)
  assert.ok(now.panel <= g.panel, `手寫的 m-ops-panel 面板變多了（基準 ${g.panel}，現在 ${now.panel}）。新的底部抽屜請用 AsnDialog layout="stack"（lib/dialog.mjs）`)
  for (const [f, c] of Object.entries(now.by)) {
    const b = g.files[f]
    assert.ok(b, `${f} 新出現手寫的抽屜外殼（遮罩 ${c.mask}、面板 ${c.panel}），請改用 AsnDialog layout="stack"`)
    assert.ok(c.mask <= b[0] && c.panel <= b[1], `${f} 的手寫抽屜外殼變多了（基準 遮罩 ${b[0]}／面板 ${b[1]}，現在 ${c.mask}／${c.panel}）`)
  }
})

test('#1763 D1 基準要跟現況一致：變少了就把基準調到現在的數字（棘輪往下拉）', () => {
  const g = readGolden(), now = countAll()
  assert.equal(g.mask, now.mask, '遮罩數變少了，請把 test/golden/m-ops-shells.json 的 mask 調成現在的數字（ASN_GOLDEN_UPDATE=1 node --test test/m-ops-ratchet.test.mjs）')
  assert.equal(g.panel, now.panel, '面板數變少了，請調 panel')
  assert.deepEqual(g.files, Object.fromEntries(Object.entries(now.by).map(([f, c]) => [f, [c.mask, c.panel]])), '各檔的數字要跟現況一致')
})

test('#1763 D1 數法是真的：裸的 class="m-ops" 抓得到，內部 class 不誤抓', () => {
  assert.deepEqual(countShells('<div class="m-ops" v-if="x"><section class="m-ops-panel">'), { mask: 1, panel: 1 })
  assert.deepEqual(countShells('<div class="m-ops m-rl-mask">'), { mask: 1, panel: 0 })
  assert.deepEqual(countShells('<h2 class="m-ops-h"></h2><button class="m-ops-item"></button><p class="m-ops-lead">'), { mask: 0, panel: 0 })
  assert.deepEqual(countShells(`<section :class="['m-ops-panel', 'm-fps']">`), { mask: 0, panel: 1 })
})
