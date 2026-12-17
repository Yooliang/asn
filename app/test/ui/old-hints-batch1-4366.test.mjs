import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { treeView } from '../../ui/lib/tasks/task-tree.mjs'
import { mergeRows, viewRow } from '../../ui/lib/tasks/task-manager.mjs'
import { TaskTree } from '../../ui/lib/tasks/task-tree-view.mjs'
import { taskmgrSnapshot } from '../smoke/smoke-lib.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const OLD = ['tm-restart-err', 'partner-err', 'gs-err', 'gs-note', 'fps-err', 'ng-checking', 'm-fps-sub', 'onboard-note']
const SOURCES = ['ui/lib/tasks/task-tree-view.mjs', 'ui/pages/list/list.html', 'ui/lib/rooms/group-sheet.mjs', 'ui/pages/panel/panel.html', 'ui/lib/device/new-computer-guide-view.mjs', 'ui/parts/known-peers.mjs', 'ui/lib/onboard/onboard-card.mjs']

test('#4366 這八個舊提示 class 不再出現在畫面程式與樣式裡', () => {
  const all = [...SOURCES, 'ui/parts/style-settings.css', 'ui/themes/base/group.css', 'ui/themes/base/style.css', 'ui/parts/known-peers.css'].map(read).join('\n')
  for (const c of OLD) assert.ok(!new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(all), `${c} 還在`)
})

test('#4366 失敗字走共用狀態行（失敗種類）、說明字走共用說明', () => {
  assert.match(read('ui/lib/tasks/task-tree-view.mjs'), /<asn-status class="tm-restart-line"[^>]*kind="fail" :text="restart\.error"/)
  assert.match(read('ui/pages/list/list.html'), /<asn-status v-if="partnerDlg\.error" kind="fail" :text="partnerDlg\.error"/)
  assert.match(read('ui/lib/rooms/group-sheet.mjs'), /<asn-status class="gs-status" v-if="s\.error" kind="fail" :text="s\.error"/)
  assert.match(read('ui/pages/panel/panel.html'), /<asn-status v-if="fps\.err" kind="fail" :text="fps\.err"/)
  assert.match(read('ui/lib/device/new-computer-guide-view.mjs'), /<asn-status v-if="r\.checking" kind="busy" :text="T\.checking"/)
  assert.match(read('ui/lib/onboard/onboard-card.mjs'), /<asn-note v-if="note">/)
  assert.match(read('ui/parts/known-peers.mjs'), /<asn-note v-if="fs\.note">/)
})

test('#4366 面板頁有登記共用狀態行元件（指紋 QR 失敗字才畫得出來）', () => {
  assert.match(read('ui/pages/panel/panel.js'), /app\.component\('asn-status', AsnStatus\)/)
})

test('#4366 工作管理員：重啟失敗的原因畫成失敗狀態行（真的掛載樹）', async () => {
  const NOW = 1_800_000_000_000
  const full = taskmgrSnapshot(NOW)
  const tree = treeView(mergeRows(full, [], 'P'), r => viewRow(r, NOW, { friends: [], selfNode: 'P', ops: {}, asn: {} }))
  tree.root = { ...tree.root, restart: { ...tree.root.restart, error: '重啟沒有成功，請稍後再試。' } }
  const m = mountComponent(TaskTree, { tree })
  try {
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    const line = m.find('.tm-restart-line')
    assert.ok(line, '看得到重啟失敗的字')
    assert.ok(line.classList.contains('asn-status') && line.classList.contains('k-fail'))
    assert.equal(line.textContent.trim(), '重啟沒有成功，請稍後再試。')
  } finally { m.unmount() }
})
