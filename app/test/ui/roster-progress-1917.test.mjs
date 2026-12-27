import test from 'node:test'
import assert from 'node:assert/strict'
import { MAYBE_STUCK_AFTER_MS, STATE_SOURCES, partnerStateOf, rosterEntryReport } from '../../ui/lib/partner/partner-state.mjs'

const NOW = 1798300000000
const OLD = NOW - MAYBE_STUCK_AFTER_MS - 1
const entry = over => ({ partner_id: 'p_33333333333333333333', status: 'busy', progress_at: OLD, ...over })
const stateOf = over => partnerStateOf(rosterEntryReport(entry(over), true), NOW)

test('#1917 忙太久：哪一家帶了最近進度時間就認哪一家，不另列名單', () => {
  const busy = Object.keys(STATE_SOURCES).filter(s => STATE_SOURCES[s].tells.includes('busy'))
  assert.ok(busy.includes('pi-registry') && busy.includes('acp-worker') && busy.includes('claude-plugin'))
  for (const state_source of busy) assert.equal(stateOf({ state_source }).state, 'maybe_stuck', state_source)
  for (const progress_at of [undefined, null, String(OLD), Number.NaN, NOW + 1]) assert.equal(stateOf({ state_source: 'pi-registry', progress_at }).state, 'busy', String(progress_at))
})

test('#1917 忙太久只從忙碌來：等你回答、閒著、擋住的照原本的狀態', () => {
  const at = status => stateOf({ state_source: 'pi-registry', status }).state
  assert.deepEqual(['waiting', 'idle', 'login-required'].map(at), ['waiting_user', 'idle', 'held'])
})
