import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnStatus, statusView } from '../../ui/lib/core/ui-kit.mjs'
import { createAgentInstall } from '../../ui/lib/launch/agent-install.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const OLD = ['acct-warn', 'gs-warn', 'm-guide-note', 'dv-lostnotes', 'm-dv-lostnotes', 'tm-why', 'ng-msg']

test('#4366 共用狀態行有「警告」種類，顏色走警告色', () => {
  assert.deepEqual(statusView({ kind: 'warn' }).classes, ['asn-status', 'k-warn'])
  const m = mountComponent(AsnStatus, { kind: 'warn', text: '要注意' })
  try { assert.ok(m.find('p.asn-status.k-warn')) } finally { m.unmount() }
  assert.match(read('ui/themes/base/kit.css'), /\.asn-status\.k-warn\{color:var\(--kit-warn\)\}/)
})

test('#4366 這七個舊提示 class 不再出現在畫面程式與樣式裡', () => {
  const all = ['ui/parts/account-dialogs.mjs', 'ui/parts/style-chat-media.css', 'ui/lib/rooms/group-sheet.mjs', 'ui/themes/base/group.css', 'ui/parts/guide-page.mjs',
    'ui/themes/base/mobile.css', 'ui/themes/base/style.css', 'ui/parts/account-list.mjs', 'ui/parts/style-settings.css', 'ui/lib/tasks/task-tree-view.mjs', 'ui/pages/list/list.html'].map(read).join('\n')
  for (const c of OLD) assert.ok(!new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(all), `${c} 還在`)
})

test('#4366 引導卡下面的錯誤只放這一次開終端機失敗的原因，不沿用安裝面板留下的舊訊息', async () => {
  let fail = false
  const ui = createAgentInstall({ invoke: async () => { if (fail) throw new Error('壞了') }, reactive: o => o })
  ui.state.msg = '上一次安裝留下的話'
  assert.equal(await ui.openTerminal(), '')
  fail = true
  const why = await ui.openTerminal()
  assert.ok(why && why !== '上一次安裝留下的話')
  assert.equal(why, ui.state.msg)
  assert.match(read('ui/pages/list/use-devices-voice.mjs'), /guideMsg\.value = await agentInstall\.openTerminal\(\)/)
})
