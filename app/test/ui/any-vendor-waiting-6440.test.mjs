import test from 'node:test'
import assert from 'node:assert/strict'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { liveScreenOf, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'
import { waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { psmOf } from '../../ui/lib/roster/roster.mjs'

const NOW = Date.parse('2026-12-30T10:00:00Z')
const label = code => STUCK_SCREENS.find(s => s.code === code).label
const row = (state_source, status, detail) => ({ partner_id: `p_${'1'.repeat(20)}`, state_source, status, detail, cwd_label: 'demo' })
const state = e => { const s = partnerStateOf(rosterEntryReport(e, true), NOW); return [s.state, s.source] }

test('#6440 Codex、pi 忙到一半停在選項框：名單是等你回應，來源是讀畫面', () => {
  assert.deepEqual(state(row('codex-app-server', 'busy', label('permission'))), ['waiting_user', 'codex-screen'])
  assert.deepEqual(state(row('pi-registry', 'busy', label('permission'))), ['waiting_user', 'pi-screen'])
  assert.equal(liveScreenOf(row('codex-app-server', 'busy', label('permission')), NOW).needsInput, true)
})

test('#6440 沒有停在框、這一輪做完了、要重新登入、額度用完：照舊', () => {
  assert.deepEqual(state(row('codex-app-server', 'busy', '')), ['busy', 'codex-app-server'])
  assert.deepEqual(state(row('codex-app-server', 'idle', label('permission'))), ['idle', 'codex-app-server'])
  for (const status of ['login-required', 'limit']) assert.equal(state(row('codex-app-server', status, label('permission')))[0], 'held', status)
  assert.deepEqual(state(row('codex-app-server', 'busy', label('usage_limit'))), ['busy', 'codex-app-server'])
})

test('#6440 名單的說明帶著那句話，對話裡的詢問框就會出來', () => {
  for (const code of ['permission', 'attention']) {
    const e = row('codex-app-server', 'busy', label(code))
    assert.equal(waitsChoice({ status: 'busy', psm: psmOf(e, 'busy') }), true, code)
  }
  assert.equal(waitsChoice({ status: 'busy', psm: psmOf(row('codex-app-server', 'busy', ''), 'busy') }), false)
})
