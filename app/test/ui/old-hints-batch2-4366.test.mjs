import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnStatus, statusView } from '../../ui/lib/core/ui-kit.mjs'
import { createAgentInstall } from '../../ui/lib/launch/agent-install.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const OLD = ['acct-warn', 'gs-warn', 'm-guide-note', 'dv-lostnotes', 'm-dv-lostnotes', 'tm-why', 'ng-msg']
const UI_SOURCES = fs.readdirSync(new URL('../../ui/', import.meta.url), { recursive: true })
  .map(f => `ui/${f.replaceAll('\\', '/')}`).filter(f => /\.(?:m?js|html|css)$/.test(f) && !f.startsWith('ui/vendor/')).sort()

test('#4366 共用狀態行有「警告」種類，顏色走警告色', () => {
  assert.deepEqual(statusView({ kind: 'warn' }).classes, ['asn-status', 'k-warn'])
  const m = mountComponent(AsnStatus, { kind: 'warn', text: '要注意' })
  try { assert.ok(m.find('p.asn-status.k-warn')) } finally { m.unmount() }
  assert.match(read('ui/themes/base/kit.css'), /\.asn-status\.k-warn\{color:var\(--kit-warn\)\}/)
})

test('#4366 這七個舊提示 class 不再出現在 app/ui 任何畫面程式與樣式裡', () => {
  assert.ok(UI_SOURCES.length >= 450, `只掃到 ${UI_SOURCES.length} 支，app/ui 可能沒掃全`)
  const hits = UI_SOURCES.flatMap(f => {
    const src = read(f)
    return OLD.filter(c => new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(src)).map(c => `${f}：${c} 還在`)
  })
  assert.deepEqual(hits, [])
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
