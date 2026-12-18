import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const headOf = text => text.split('\n').slice(0, 12).join('\n')

const plan = read('docs/design/PLUGIN-PLAN.md')
const arch = read('docs/design/PLUGIN-ARCH-DISCUSSION.md')

test('#935 PLUGIN-PLAN 開頭有現況註記：舊版表作廢、六步子單逐號、進度以子單為準', () => {
  const head = headOf(plan)
  for (const s of ['現況註記（2026-12-19，#935）', '舊版表（0.2.19～0.2.28）已作廢', '不要照版號排工', '#935 已改成總覽（不佔版本）', '進度以子單狀態為準', '1 拆前端收發信傳輸層 #1916', '2 廠商適配介面（先 agy）#1917', '3 其餘廠商搬入 #1918', '4 插件自帶設定欄位 #1919', '5 通知管道介面 #1920', '6 平台介面 #1921', '截至 2026-12-19 六步都還沒開工', '本文其餘內容是歷史計畫', '開工前先照該子單重對當時的主線']) {
    assert.ok(head.includes(s), `PLUGIN-PLAN.md 開頭要有「${s}」`)
  }
  assert.ok(!head.includes('新版本表見 §10'), 'PLUGIN-PLAN.md 開頭不要再叫人照 §10 版表')
})

test('#935 PLUGIN-ARCH-DISCUSSION 開頭指總覽與子單，不再說版號以 PLUGIN-PLAN 為準', () => {
  const head = headOf(arch)
  for (const s of ['插件化現況以總覽 #935 與六步子單 #1916～#1921 為準', '舊版表已作廢、不要照版號排工', '實作步驟見總覽 **#935** 與六步子單 **#1916～#1921**', '插件化進度以 #935 與子單 #1916～#1921 為準']) {
    assert.ok(head.includes(s), `PLUGIN-ARCH-DISCUSSION.md 開頭要有「${s}」`)
  }
  assert.ok(!head.includes('版號以該檔為準'), 'PLUGIN-ARCH-DISCUSSION.md 開頭不要再說版號以 PLUGIN-PLAN 為準')
  assert.ok(!head.includes('發版進度以 §7 與 PLUGIN-PLAN 為準'), 'PLUGIN-ARCH-DISCUSSION.md 開頭不要再說發版進度以舊版表為準')
})
